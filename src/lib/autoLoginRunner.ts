import { randomUUID } from "node:crypto";
import { getAutoLoginConfig, appendHistory, schedule } from "./autoLoginStore";
import { account, login } from "./cookieStore";
import { db, Failure, limit } from "./security";
import type { Transport } from "./upstream";

export async function run(trigger: "manual" | "scheduled", http?: Transport) {
  const config = await getAutoLoginConfig();
  const startedAt = Date.now();
  const manual = trigger === "manual";
  const due = manual ? startedAt : schedule(config, startedAt);
  if (!due || !config.channels.length) return { skipped: true, success: !manual };
  const all = await Promise.all(config.channels.map(async channel => {
    try {
      const user = account(channel);
      const key = `wx:scheduled:${user.id}:${due}`;
      // 已发出过登录意图的周期禁止自动重放，未发请求的暂时性错误可有限补偿。
      const progress = manual ? null : await db().get(key);
      if (progress === "ok") return null;
      if (progress !== null) return { channel, success: false, message: "该周期登录待核验", skipped: true };
      if (!manual) await limit(key, 3, 86400);
      await login(user, async () => {
        const current = await getAutoLoginConfig();
        if (current.updatedAt !== config.updatedAt || !current.channels.includes(channel) ||
          (!manual && !current.enabled)) throw new Failure(409, "配置已更新");
      }, http, manual ? startedAt : Number.POSITIVE_INFINITY, manual ? undefined : key);
      return { channel, success: true, message: "会话已确认" };
    } catch {
      return { channel, success: false, message: "未确认，请检查渠道配置或暂停状态" };
    }
  }));
  const results = all.filter(x => x !== null);
  if (!results.length) return { skipped: true, success: true };
  if (results.every(result => "skipped" in result)) return { skipped: true, success: false };
  const item = { id: randomUUID(), trigger, startedAt, finishedAt: Date.now(),
    success: results.every(result => result.success), results };
  await appendHistory(item);
  return { ...item, skipped: false };
}
