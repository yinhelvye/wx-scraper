import { db, digest, Failure, type Lease } from "./security";
import { codeKeys } from "./accessCodeStore";
import type { Site } from "./upstream";

type Stage = "created" | "extracted" | "saving" | "saved" | "sending" | "done";
type RecordData = {
  id: string; owner: string; binding: string; site: Site; channel: "135" | "96" | "html";
  createdAt: number; updatedAt: number; stage: Stage; version: number;
  contentHash?: string; templateId?: string;
};

export type Task = RecordData & { seal: string };

function seal(data: RecordData): Task {
  return { ...data, seal: digest("task", data) };
}

function checked(raw: string): Task {
  const { seal: signature, ...data } = JSON.parse(raw);
  const task = seal(data);
  if (signature !== task.seal) throw new Failure(409, "任务授权或版本已变化");
  return task;
}

const index = "wx:tasks:index";
const taskKey = (id: string) => "wx:task:" + id;
const contentKey = (id: string) => "wx:content:" + id;
const retention = 30 * 86400;

// Redis 脚本出错不会回滚。先完成类型、余额检查与索引操作，随后才更新计数和任务。
export async function begin(data: RecordData, code: string, raw: string, permanent: boolean, maxUses: number, resumeOnly: boolean) {
  const task = seal(data);
  const result = await db().eval(`
    if redis.call('GET', KEYS[1]) ~= ARGV[1] then return -1 end
    local previous = redis.call('GET', KEYS[4])
    if previous then return previous end
    if ARGV[7] == '1' then return -2 end
    local balance = tonumber(redis.call('GET', KEYS[2]) or '0')
    local used = tonumber(redis.call('GET', KEYS[3]) or (tonumber(ARGV[5]) - math.max(balance, 0)))
    if ARGV[2] == '0' and balance <= 0 then return -1 end
    if not used or used < 0 or used >= 9007199254740991 then return -1 end
    redis.call('LPUSH', KEYS[5], ARGV[4])
    redis.call('LTRIM', KEYS[5], 0, 9999)
    redis.call('SET', KEYS[4], ARGV[3], 'EX', ARGV[6])
    if ARGV[2] == '0' then redis.call('SET', KEYS[2], balance-1) end
    redis.call('SET', KEYS[3], used+1)
    return ARGV[3]
  `, [...codeKeys(code), taskKey(task.id), index],
  [raw, permanent ? "1" : "0", JSON.stringify(task), task.id, maxUses, retention, resumeOnly ? "1" : "0"]);
  if (result === -2) throw new Failure(404, "未找到原任务，未扣次。请核对编号或明确新建任务");
  if (typeof result !== "string") throw new Failure(403, "访问码不可用或次数已用完");
  const record = checked(result);
  if (record.owner !== task.owner || record.binding !== task.binding || record.id !== task.id) {
    throw new Failure(409, "原任务与本次参数不符");
  }
  return record;
}

export type Guard = { code: string; raw: string; lease: Lease };
export async function verify(task: Task, guard: Guard) {
  const [lock, raw, current] = await db().mget(guard.lease.key, codeKeys(guard.code)[0], taskKey(task.id));
  if (lock !== guard.lease.owner || raw !== guard.raw || current !== JSON.stringify(task)) {
    throw new Failure(409, "任务授权或版本已变化");
  }
}

export async function advance(task: Task, guard: Guard, stage: Stage,
  patch: { contentHash?: string; templateId?: string } = {}, content = "") {
  const allowed: Record<Stage, Stage[]> = {
    created: ["extracted"], extracted: [task.channel === "html" ? "done" : "saving"],
    saving: [task.channel === "135" ? "saved" : "done"], saved: ["sending"], sending: ["done"], done: [],
  };
  if (!allowed[task.stage].includes(stage)) throw new Failure(409, "步骤冲突");
  const { seal: signature, ...data } = task;
  if (signature !== seal(data).seal) throw new Failure(409, "任务校验失败");
  const next = seal({ ...data, ...patch, stage, version: task.version + 1, updatedAt: Date.now() });
  const claim = task.stage === "saving";
  const template = next.templateId;
  if (claim && !template) throw new Failure(409, "缺少模板编号");
  const ok = await db().eval(`
    if redis.call('GET', KEYS[1]) ~= ARGV[1] or redis.call('GET', KEYS[2]) ~= ARGV[2]
      or redis.call('GET', KEYS[3]) ~= ARGV[3] then return 0 end
    if ARGV[6] == 'claim' then
      if redis.call('GET', KEYS[5]) then return 0 end
      redis.call('SET', KEYS[5], ARGV[7], 'EX', ARGV[8])
    elseif ARGV[6] == 'check' and redis.call('GET', KEYS[5]) ~= ARGV[7] then
      return 0
    end
    if ARGV[5] ~= '' then redis.call('SET', KEYS[4], ARGV[5], 'EX', 86400) end
    redis.call('SET', KEYS[3], ARGV[4], 'KEEPTTL')
    return 1
  `, [guard.lease.key, codeKeys(guard.code)[0], taskKey(task.id), contentKey(task.id),
    `wx:template:${task.channel}:${template ?? "-"}`],
  [guard.lease.owner, guard.raw, JSON.stringify(task), JSON.stringify(next), content,
    claim ? "claim" : template ? "check" : "", task.binding, retention]);
  if (ok !== 1) throw new Failure(409, "任务授权或版本已变化");
  return next;
}

export function readContent(task: Task) {
  return db().get<string>(contentKey(task.id));
}

export async function listExtractRecords(page: number, pageSize: number) {
  const start = (page - 1) * pageSize;
  const ids = await db().lrange<string>(index, start, start + pageSize - 1);
  const total = await db().llen(index);
  const records = ids.length ? await db().mget<(string | null)[]>(...ids.map(taskKey)) : [];
  const items = records.flatMap(raw => {
    if (!raw) return [];
    const { id, owner, site, channel, stage, createdAt, updatedAt, templateId, version } = checked(raw);
    return [{ id, owner: owner.slice(0, 16), site, channel, stage, createdAt, updatedAt, templateId, version }];
  });
  return { items, total, page, pageSize };
}
