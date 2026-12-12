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
  if (value) await db().del(key(value));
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
