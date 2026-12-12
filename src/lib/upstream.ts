import { Agent } from "node:https";
import axios from "axios";
import { lookup } from "node:dns";
import ipaddr from "ipaddr.js";
import { db, Failure, limit, withLease } from "./security";

export const origins = {
  "135": "https://www.135editor.com",
  "96": "https://bj.96weixin.com",
  wechat: "https://mp.weixin.qq.com",
};
export type Site = keyof typeof origins;
export type Channel = Exclude<Site, "wechat">;
export type Reply = {
  status: number; text: string; type: string; cookies: string[]; retryAfter?: string;
};
export type Transport = (url: string, form?: URLSearchParams, cookie?: string) => Promise<Reply>;

export function publicAddress(address: string) {
  return ipaddr.isValid(address) && ipaddr.process(address).range() === "unicast";
}

// 直接把验证过的地址交给本次连接，禁用环境代理、连接复用和重定向。
export const transport: Transport = async (url, form, cookie) => {
  const agent = new Agent({
    keepAlive: false,
    lookup(host, _options, callback) {
      lookup(host, { family: 4 }, (error, address, family) => {
        if (error || !publicAddress(address)) return callback(new Error("目标地址不可用"), "", 4);
        callback(null, address, family);
      });
    },
  });
  try {
    const reply = await axios.request<string>({
      url, httpsAgent: agent, family: 4, proxy: false, maxRedirects: 0, timeout: 10000,
      signal: AbortSignal.timeout(12000), method: form ? "POST" : "GET", data: form?.toString(),
      responseType: "text", transformResponse: value => value, validateStatus: () => true,
      maxContentLength: form ? 65536 : 2_000_000,
      headers: form ? {
        "Content-Type": "application/x-www-form-urlencoded",
        Origin: new URL(url).origin, Referer: new URL(url).origin + "/",
        "X-Requested-With": "XMLHttpRequest", ...(cookie ? { Cookie: cookie } : {}),
      } : {},
    });
    return { status: reply.status, type: String(reply.headers["content-type"] ?? "").split(";")[0].toLowerCase(),
      text: reply.data, cookies: reply.headers["set-cookie"] ?? [], retryAfter: reply.headers["retry-after"] };
  } finally {
    agent.destroy();
  }
};

export async function requestSite(site: Site, url: string, options: {
  form?: URLSearchParams; cookie?: string; before?: () => Promise<void>;
  http?: Transport; invalid?: () => Promise<void>;
} = {}) {
  const target = new URL(url);
  if (target.origin !== origins[site] || target.username || target.password) throw new Failure(400, "来源无效");
  const pause = "wx:pause:" + site;
  return withLease("wx:site:" + site, 45, async lock => {
    if (await db().get(pause) !== null) throw new Failure(429, "该渠道已暂停");
    await limit("site:" + site, 30);
    await options.before?.();
    if (await db().get(lock.key) !== lock.owner) throw new Failure(409, "渠道锁失效");
    const result = await (options.http ?? transport)(url, options.form, options.cookie);
    const { status, text, retryAfter } = result;
    if (status === 429 || (status === 503 && retryAfter)) {
      const delay = retryAfter && /^\d+$/.test(retryAfter) ? Number(retryAfter)
        : (Date.parse(retryAfter ?? "") - Date.now()) / 1000;
      const seconds = Math.ceil(Math.max(60, delay || 0));
      if (seconds > 2147483647) await db().set(pause, "review");
      else await db().set(pause, "cooldown", { ex: seconds });
      throw new Failure(429, "渠道限流，请稍后继续");
    }
    if ([401, 403].includes(status) || (status >= 300 && status < 400) ||
        /环境异常|安全验证|访问过于频繁|请完成验证|请输入验证码|login-submit|请先登录|登录已失效/.test(text)) {
      await db().set(pause, "review");
      await options.invalid?.();
      throw new Failure(503, "渠道需要人工核验");
    }
    if (status !== 200 || !text) throw new Failure(502, "上游响应异常");
    return result;
  });
}

export function jsonReply(reply: Reply) {
  if (reply.type !== "application/json") throw new Failure(502, "渠道回执格式错误");
  const value = JSON.parse(reply.text);
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Failure(502, "渠道回执无效");
  return value as Record<string, unknown>;
}
