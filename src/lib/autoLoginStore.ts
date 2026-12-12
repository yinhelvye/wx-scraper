import { z } from "zod";
import { db, Failure } from "./security";
import type { Channel } from "./upstream";

const configKey = "wx_auto_login:config";
const historyKey = "wx:history:v2";
const schema = z.object({
  enabled: z.boolean(), hour: z.number().int().min(0).max(23), minute: z.number().int().min(0).max(59),
  channels: z.array(z.enum(["135", "96"])).max(2).refine(x => new Set(x).size === x.length),
  updatedAt: z.number().int().nonnegative(),
}).refine(x => !x.enabled || x.channels.length > 0);
type Config = z.infer<typeof schema>;

export async function getAutoLoginConfig(): Promise<Config> {
  const value = await db().get<string>(configKey);
  return value === null ? { enabled: false, hour: 9, minute: 0, channels: ["135", "96"], updatedAt: 0 }
    : schema.parse(JSON.parse(value));
}

export async function saveAutoLoginConfig(input: unknown) {
  const raw = await db().get<string>(configKey);
  const next = schema.parse(input);
  if (next.updatedAt !== (raw === null ? 0 : JSON.parse(raw).updatedAt)) throw new Failure(409, "请刷新配置");
  next.updatedAt = Math.max(Date.now(), next.updatedAt + 1);
  const ok = await db().eval(`
    if (redis.call('GET', KEYS[1]) or '') ~= ARGV[1] then return 0 end
    redis.call('SET', KEYS[1], ARGV[2])
    return 1
  `, [configKey], [raw ?? "", JSON.stringify(next)]);
  if (ok !== 1) throw new Failure(409, "配置已变更");
  return next;
}

export function schedule(config: Config, now: number) {
  const day = 86400000;
  const offset = ((config.hour - 8) * 60 + config.minute) * 60000;
  const due = Math.floor((now - offset) / day) * day + offset;
  return config.enabled && due >= config.updatedAt ? due : null;
}

type History = {
  id: string; trigger: "manual" | "scheduled"; startedAt: number; finishedAt: number; success: boolean;
  results: { channel: Channel; success: boolean; message: string }[];
};

export async function appendHistory(item: History) {
  await db().eval(`
    redis.call('LPUSH', KEYS[1], ARGV[1])
    return redis.call('LTRIM', KEYS[1], 0, 999)
  `, [historyKey], [JSON.stringify(item)]);
}

export async function listAutoLoginHistory(page: number, pageSize: number) {
  const start = (page - 1) * pageSize;
  const rows = await db().lrange<string>(historyKey, start, start + pageSize - 1);
  return { page, pageSize, total: await db().llen(historyKey), items: rows.map(row => JSON.parse(row)) };
}
