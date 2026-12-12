import { randomBytes, createHmac } from "node:crypto";
import { db, Failure, matches, required } from "./security";

export const ADMIN_SESSION_COOKIE = "wx_admin_session";
export const lifetime = 7 * 86400;

export function password() {
  return required("ACCESS_CODE_ADMIN_PASSWORD");
}

function key(value: string) {
  return "wx:admin:" + createHmac("sha256", password()).update(value).digest("hex");
}

function session(request: Request) {
  return request.headers.get("cookie")?.split(";").map(x => x.trim())
    .find(s => s.startsWith(ADMIN_SESSION_COOKIE + "="))?.slice(ADMIN_SESSION_COOKIE.length + 1);
}

export async function issueSession(input: string) {
  if (!matches(input, password())) throw new Failure(401, "密码错误");
  const token = randomBytes(32).toString("hex");
  if (await db().set(key(token), "ok", { ex: lifetime }) !== "OK") throw new Failure(503, "登录失败");
  return token;
}

export async function revoke(request: Request) {
  const value = session(request);
  if (!value) return;
  try {
    const deleted = await db().del(key(value));
    // SDK 超时可能返回空对象。单键 DEL 只有删除成功或确认键不存在两种有效回执。
    if (deleted === 1 || deleted === 0) return;
  } catch {
    // 请求异常时删除也可能已经提交，保留 Cookie 以便幂等重试。
  }
  throw new Failure(503, "服务端会话撤销未确认，请重试退出登录");
}

export async function isAdminRequest(request: Request) {
  const authorization = request.headers.get("x-admin-secret");
  if (authorization) return matches(authorization, required("ACCESS_CODE_ADMIN_SECRET"));
  const value = session(request);
  return !!value && /^[a-f0-9]{64}$/.test(value) && await db().get(key(value)) === "ok";
}

export async function admin(request: Request) {
  if (!await isAdminRequest(request)) throw new Failure(401, "无权限");
}
