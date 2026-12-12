import { randomUUID } from "node:crypto";
import { db, digest, Failure, limit, required, withLease } from "./security";
import { jsonReply, origins, requestSite, type Channel, type Transport } from "./upstream";

export function account(channel: Channel) {
  const login = required(channel === "135" ? "LOGIN_135_EMAIL" : "LOGIN_96_PHONE");
  const password = required(`LOGIN_${channel}_PASSWORD`);
  const authName = channel === "135" ? "MIAOCMS2[Auth]" : required("LOGIN_96_AUTH_COOKIE_NAME");
  if (!/^[\w.\[\]-]+$/.test(authName)) throw new Failure(503, "登录配置无效");
  const id = digest("account", [channel, login]);
  return { channel, id, login, password, authName, key: "wx:login:" + id };
}

type Account = ReturnType<typeof account>;
type Session = { value: string; version: string; timestamp: number; expiresAt: number };

function candidate(user: Account, lines: string[]): Session {
  const fields = new Map<string, string>();
  const timestamp = Date.now();
  let expiresAt = timestamp + 86400000;
  const host = new URL(origins[user.channel]).hostname;
  for (const line of lines) {
    const [pair, ...attrs] = line.split(";").map(x => x.trim());
    const equal = pair.indexOf("=");
    if (equal < 1) continue;
    const name = pair.slice(0, equal);
    const value = pair.slice(equal + 1);
    if (!/^[\w.\[\]-]+$/.test(name) || !/^[\x21-\x7e]*$/.test(value) || value.includes(",")) continue;
    const attr = new Map(attrs.map(x => {
      const [k, v] = x.split("=");
      return [k.toLowerCase(), v];
    }));
    const domain = attr.get("domain")?.toLowerCase().replace(/^\./, "");
    if (domain && domain !== host && domain !== host.slice(host.indexOf(".") + 1)) continue;
    if (attr.get("path") !== "/") continue;
    const until = attr.has("max-age") ? timestamp + Number(attr.get("max-age")) * 1000
      : attr.has("expires") ? Date.parse(attr.get("expires")!) : expiresAt;
    if (!value || value === "deleted" || !(until > timestamp)) fields.delete(name);
    else {
      fields.set(name, value);
      expiresAt = Math.min(expiresAt, until);
    }
  }
  if (!fields.has(user.authName) || expiresAt - timestamp < 60000) throw new Failure(502, "缺少有效登录凭据");
  const value = [...fields].map(([k, v]) => k + "=" + v).join("; ");
  return { value, version: randomUUID(), timestamp, expiresAt };
}

async function cached(key: string): Promise<Session | null> {
  const raw = await db().get<string>(key);
  if (raw === null) return null;
  const session: Session = JSON.parse(raw);
  if (!session.value || !session.version || !Number.isFinite(session.expiresAt)) throw new Failure(503, "缓存异常");
  return session.expiresAt > Date.now() + 15000 ? session : null;
}

export async function summary(channel: Channel) {
  const session = await cached(account(channel).key);
  return { channel, timestamp: session?.timestamp, expiresAt: session?.expiresAt };
}

export async function invalidate(user: Account, session: Session) {
  await db().eval(`
    if redis.call('GET', KEYS[1]) == ARGV[1] then return redis.call('DEL', KEYS[1]) end
    return 0
  `, [user.key], [JSON.stringify(session)]);
}

export async function login(user: Account, before: () => Promise<void>, http?: Transport, refreshSince = 0, slot?: string) {
  const current = await cached(user.key);
  if (current && current.timestamp >= refreshSince) return current;
  return withLease(user.key + ":lock", 45, async lock => {
    const found = await cached(user.key);
    if (found && found.timestamp >= refreshSince) return found;
    const { channel, login, password } = user;
    const form = new URLSearchParams(channel === "135" ? {
      type: "html", state: "postmsg", "data[User][email]": login, "data[User][password]": password,
      "data[User][referer]": origins[channel] + "/", "data[User][remember_me]": "604800",
    } : { phone: login, password, remember: "1" });
    const path = channel === "135" ? "/users/login?inajax=1&team_id=0" : "/login/phone";
    const reply = await requestSite(channel, origins[channel] + path, {
      form, http, before: async () => {
        await limit(user.key, 1);
        await before();
        if (await db().get(lock.key) !== lock.owner) throw new Failure(409, "登录锁失效");
        if (slot && await db().set(slot, lock.owner, { nx: true, ex: 172800 }) !== "OK") {
          throw new Failure(409, "计划已执行或待核验");
        }
      },
    });
    const result = jsonReply(reply);
    if ((channel === "135" ? result.ret !== 0 : result.status !== 1) ||
        (result.email !== undefined && result.email !== login) ||
        (result.phone !== undefined && result.phone !== login)) throw new Failure(502, "登录未确认");
    const next = candidate(user, reply.cookies);
    const saved = await db().eval(`
      if redis.call('GET', KEYS[1]) ~= ARGV[1] then return 0 end
      if KEYS[3] and redis.call('GET', KEYS[3]) ~= ARGV[1] then return 0 end
      redis.call('SET', KEYS[2], ARGV[2], 'PX', ARGV[3])
      if KEYS[3] then redis.call('SET', KEYS[3], 'ok', 'EX', 172800) end
      return 1
    `, [lock.key, user.key, ...(slot ? [slot] : [])], [lock.owner, JSON.stringify(next), next.expiresAt - Date.now()]);
    if (saved !== 1) throw new Failure(409, "会话发布失败");
    return next;
  });
}
