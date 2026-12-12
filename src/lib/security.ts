import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import { Redis } from "@upstash/redis";
import { z } from "zod";

export class Failure extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

export function required(name: string) {
  const value = process.env[name];
  if (!value?.trim() || /[\r\n]/.test(value)) throw new Failure(503, `服务配置缺失或无效（${name}）`);
  return value;
}

export function digest(kind: string, value: unknown) {
  const key = required("TASK_HMAC_SECRET");
  if (Buffer.byteLength(key) < 32) throw new Failure(503, "任务密钥配置无效");
  return createHmac("sha256", key).update(kind).update("\0").update(JSON.stringify(value)).digest("hex");
}

export function matches(input: string | null, secret: string) {
  if (!input || !secret.trim()) return false;
  const a = Buffer.from(input);
  const b = Buffer.from(secret);
  return a.length === b.length && timingSafeEqual(a, b);
}

// 每次命令独立设置截止时间。保留原始字符串，供 Lua 精确比较快照。
export function db() {
  const url = required("UPSTASH_REDIS_REST_URL");
  const token = required("UPSTASH_REDIS_REST_TOKEN");
  if (!/^https:\/\/[\w.-]+\/?$/.test(url) || /\s/.test(token)) throw new Failure(503, "存储配置无效");
  return new Redis({ url, token, retry: { retries: 0 }, automaticDeserialization: false, responseEncoding: false,
    enableAutoPipelining: false, signal: AbortSignal.timeout(4000) });
}

export async function limit(key: string, max: number, seconds = 60) {
  const count = await db().eval(`
    local n = redis.call('INCR', KEYS[1])
    if n == 1 then redis.call('EXPIRE', KEYS[1], ARGV[1]) end
    return n
  `, ["wx:rate:" + key], [seconds]);
  if (typeof count !== "number" || count > max) throw new Failure(429, "请求频繁，请稍后再试");
}

export type Lease = { key: string; owner: string };

export async function withLease<T>(key: string, seconds: number, work: (lock: Lease) => Promise<T>) {
  const owner = randomUUID();
  if (await db().set(key, owner, { nx: true, ex: seconds }) !== "OK") {
    throw new Failure(409, "任务执行中，请稍后继续");
  }
  try {
    return await work({ key, owner });
  } finally {
    await db().eval(`
      if redis.call('GET', KEYS[1]) == ARGV[1] then return redis.call('DEL', KEYS[1]) end
      return 0
    `, [key], [owner]);
  }
}

export async function body(request: Request) {
  if (request.headers.get("content-type")?.split(";")[0].trim() !== "application/json" || !request.body) {
    throw new Failure(400, "需要 JSON 请求");
  }
  const reader = request.body.getReader();
  const chunks = [];
  let length = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    length += value.length;
    if (length > 8192) {
      await reader.cancel();
      throw new Failure(413, "请求过大");
    }
    chunks.push(value);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString()) as unknown;
  } catch {
    throw new Failure(400, "请求格式错误");
  }
}

export async function api(work: () => Promise<unknown>) {
  const headers = { "Cache-Control": "private, no-store" };
  try {
    const data = await work();
    if (data instanceof Response) {
      data.headers.set("Cache-Control", headers["Cache-Control"]);
      return data;
    }
    return Response.json({ success: true, data }, { headers });
  } catch (error) {
    const failure = error instanceof Failure ? error : error instanceof z.ZodError
      ? new Failure(400, "参数无效") : new Failure(503, "服务暂不可用，请稍后继续原任务");
    return Response.json({ success: false, error: failure.message }, { status: failure.status, headers });
  }
}
