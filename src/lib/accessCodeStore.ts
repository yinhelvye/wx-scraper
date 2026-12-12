import { randomBytes, randomUUID } from "node:crypto";
import { z } from "zod";
import { db, Failure } from "./security";

export const codeSchema = z.string().trim().toUpperCase().regex(/^[A-Z0-9_-]{1,96}$/);
export const recipient = z.string().regex(/^[1-9]\d{0,19}$/);
const createSchema = z.object({
  code: codeSchema.optional(),
  maxUses: z.number().int().positive().max(1_000_000).default(2),
  disabled: z.boolean().default(false),
  isPermanent: z.boolean().default(false),
  grant: z.object({ channel: z.enum(["135", "96"]), receiverId: recipient }).strict().optional(),
}).strict();
const metaSchema = createSchema.extend({
  code: codeSchema, createdAt: z.number().int(), generation: z.string().optional(),
});
const index = "wx_access_code:index";
export function codeKeys(code: string) {
  return ["meta", "remaining", "used"].map(field => `wx_access_code:${field}:${code}`);
}

export async function lookup(code: string) {
  return status(code, await db().mget<(string | null)[]>(...codeKeys(code)));
}

function status(code: string, [raw, balance, count]: (string | null)[]) {
  if (!raw) throw new Failure(403, "访问码不可用");
  const meta = metaSchema.parse(JSON.parse(raw));
  const remainingUses = Math.max(0, Number(balance));
  const usedCount = count === null ? (meta.isPermanent ? 0 : meta.maxUses - remainingUses) : Number(count);
  if (meta.code !== code || !Number.isSafeInteger(remainingUses) || remainingUses > meta.maxUses ||
      !Number.isSafeInteger(usedCount) || usedCount < 0) throw new Failure(503, "额度异常");
  return { raw, meta, generation: meta.generation ?? String(meta.createdAt),
    quota: { maxUses: meta.maxUses, isPermanent: meta.isPermanent, usedCount,
      remainingUses: meta.isPermanent ? -1 : remainingUses } };
}

export async function createAccessCode(input: unknown) {
  const data = createSchema.parse(input);
  const code = data.code ?? randomBytes(16).toString("hex").toUpperCase();
  const meta = { ...data, code, generation: randomUUID(), createdAt: Date.now() };
  const ok = await db().eval(`
    if redis.call('EXISTS', KEYS[1]) == 1 then return 0 end
    redis.call('SADD', KEYS[4], ARGV[1])
    redis.call('MSET', KEYS[1], ARGV[2], KEYS[2], ARGV[3], KEYS[3], '0')
    return 1
  `, [...codeKeys(code), index], [code, JSON.stringify(meta), meta.maxUses]);
  if (ok !== 1) throw new Failure(409, "访问码已存在");
  return meta;
}

export async function changeCode(input: unknown, remove: boolean) {
  const { code, generation, isPermanent, disabled } = z.object({
    code: codeSchema, generation: z.string().min(1), isPermanent: z.boolean().optional(), disabled: z.boolean().optional(),
  }).strict().parse(input);
  const current = await lookup(code);
  if (current.generation !== generation) throw new Failure(409, "访问码已更换");
  const meta = { ...current.meta, isPermanent: isPermanent ?? current.meta.isPermanent,
    disabled: disabled ?? current.meta.disabled };
  // 仅修改模式，永久期间保留有限额度。旧版负余额按零处理。
  const ok = await db().eval(`
    if redis.call('GET', KEYS[1]) ~= ARGV[1] then return 0 end
    if ARGV[2] == '' then
      redis.call('SREM', KEYS[4], ARGV[3])
      redis.call('DEL', KEYS[1], KEYS[2], KEYS[3])
    else
      redis.call('SET', KEYS[1], ARGV[2])
    end
    return 1
  `, [...codeKeys(code), index], [current.raw, remove ? "" : JSON.stringify(meta), code]);
  if (ok !== 1) throw new Failure(409, "访问码已变更");
}

export async function listAccessCodes(cursor: string) {
  const [next, entries] = await db().sscan(index, cursor, { count: 25 });
  const codes = entries.map(String);
  const items = [];
  for (let start = 0; start < codes.length; start += 50) {
    const batch = codes.slice(start, start + 50);
    const values = await db().mget<(string | null)[]>(...batch.flatMap(codeKeys));
    for (const [i, code] of batch.entries()) {
      if (!values[i * 3]) continue;
      const { meta, quota, generation } = status(code, values.slice(i * 3, i * 3 + 3));
      items.push({ ...meta, ...quota, generation });
    }
  }
  return { next: String(next), items: items.sort((a, b) => b.createdAt - a.createdAt) };
}
