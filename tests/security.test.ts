import { beforeEach, test } from "node:test";
import { randomUUID } from "node:crypto";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import axios from "axios";
import { Memory } from "./memory";
import { api, db, limit, withLease } from "../src/lib/security";
import { changeCode, createAccessCode, lookup } from "../src/lib/accessCodeStore";
import { execute } from "../src/lib/tasks";
import { account, login, summary } from "../src/lib/cookieStore";
import { origins, publicAddress, requestSite, type Reply, type Transport } from "../src/lib/upstream";
import { article, source } from "../src/lib/article";
import { run } from "../src/lib/autoLoginRunner";
import { saveAutoLoginConfig, schedule } from "../src/lib/autoLoginStore";
import { GET as records } from "../src/app/api/extract-records/list/route";
import { GET as overview } from "../src/app/api/auto-login/cookies/route";
import { GET as tick } from "../src/app/api/auto-login/tick/route";
import { POST as create } from "../src/app/api/access-code/create/route";
import { GET as list } from "../src/app/api/access-code/list/route";
import { PATCH as update, DELETE as remove } from "../src/app/api/access-code/manage/route";
import { POST as check } from "../src/app/api/access-code/check/route";
import { POST as submit } from "../src/app/api/tasks/route";
import { POST as logout } from "../src/app/api/admin/logout/route";
import { GET as me } from "../src/app/api/admin/me/route";
import { issueSession, isAdminRequest, revoke, ADMIN_SESSION_COOKIE } from "../src/lib/adminAuth";

let store: Memory;
const sentinel = "SENTINEL_PRIVATE_" + randomUUID();
const code = "SENTINEL-" + randomUUID().toUpperCase();
const receiverId = "7123";
const grant = { channel: "135", receiverId };
const newTask = () => ({ code, id: Date.now() + "-" + randomUUID(), site: "135", source: "23", ...grant });
const noOp = async () => {};
const reply = (data: unknown, extra: Partial<Reply> = {}): Reply => ({
  type: "application/json", text: JSON.stringify(data), status: 200, cookies: [], ...extra,
});
const page = reply({}, { type: "text/html", text: "<main id=fullpage><p>合成正文</p></main>" });
const signed = () => reply({ ret: 0, status: 1, extra: sentinel }, {
  cookies: ["MIAOCMS2[Auth]=" + sentinel + "; Path=/; HttpOnly", "synthetic=" + sentinel + "; Path=/"],
});
const admin = () => new Request("https://app.invalid", { headers: { "x-admin-secret": sentinel } });
function safe(value: unknown) {
  const encoded = JSON.stringify(value);
  for (const key of [sentinel, code, "SENTINEL_STORAGE", "SENTINEL_LOGIN"]) assert.ok(!encoded.includes(key));
}

beforeEach(() => {
  store = new Memory();
  globalThis.fetch = store.fetch;
  axios.defaults.adapter = async () => { throw new Error("禁止网络"); };
  Object.assign(process.env, {
    UPSTASH_REDIS_REST_URL: "https://memory.invalid", UPSTASH_REDIS_REST_TOKEN: sentinel,
    LOGIN_135_EMAIL: "SENTINEL_LOGIN", LOGIN_135_PASSWORD: sentinel, LOGIN_96_PHONE: "SENTINEL_LOGIN",
    LOGIN_96_PASSWORD: sentinel, LOGIN_96_AUTH_COOKIE_NAME: "synthetic", TASK_HMAC_SECRET: sentinel,
    ACCESS_CODE_ADMIN_PASSWORD: sentinel, ACCESS_CODE_ADMIN_SECRET: sentinel, CRON_SECRET: sentinel,
  });
});

test("公开登录、采集、写入、扣次、记录变更入口已移除，管理查询拒绝匿名", async () => {
  for (const path of ["login135", "login96", "cookie-path", "scrape", "save135", "save96", "send-template",
    "extract-records/start", "extract-records/update", "access-code/consume"]) {
    assert.equal(existsSync("src/app/api/" + path + "/route.ts"), false);
  }
  const anonymous = new Request("https://app.invalid", { headers: { "x-vercel-cron": "1", "user-agent": "vercel-cron" } });
  for (const get of [records, overview, tick]) assert.equal((await get(anonymous)).status, 401);
  delete process.env.CRON_SECRET;
  assert.equal((await tick(anonymous)).status, 503);
  assert.equal(store.calls, 0);
});

test("缺失配置立即拒绝，存储及上游无调用", async () => {
  for (const key of ["UPSTASH_REDIS_REST_URL", "UPSTASH_REDIS_REST_TOKEN", "TASK_HMAC_SECRET",
    "LOGIN_135_EMAIL", "LOGIN_135_PASSWORD", "LOGIN_96_PHONE", "LOGIN_96_PASSWORD", "LOGIN_96_AUTH_COOKIE_NAME"]) {
    const original = process.env[key];
    process.env[key] = " ";
    const params = { ...newTask(), channel: key.includes("96") ? "96" : "135" };
    const result = await submit(new Request("https://app.invalid", { method: "POST",
      headers: { "Content-Type": "application/json" }, body: JSON.stringify(params) }));
    assert.equal(result.status, 503);
    safe(await result.json());
    process.env[key] = original;
  }
  assert.equal(store.calls, 0);
});

test("135 保存和转交绑定已消费任务，重放不增加写入，记录仅展示摘要", async () => {
  await createAccessCode({ code, maxUses: 1, grant });
  const input = newTask();
  const calls: string[] = [];
  const http: Transport = async (url, form, cookie) => {
    calls.push(url);
    if (!form) return page;
    if (url.includes("/login")) return signed();
    assert.ok(cookie?.includes(sentinel));
    if (url.includes("/save/")) {
      assert.equal(form.get("data[WxMsg][content]"), "<p>合成正文</p>");
      return reply({ ret: 0, id: 41, extra: sentinel });
    }
    assert.equal(form.get("id"), "41");
    assert.equal(form.get("creator"), receiverId);
    return reply({ ret: 0, id: 41, creator: receiverId });
  };
  const result = await execute(input, http);
  assert.deepEqual(result, { id: input.id, version: 6, templateId: "41" });
  assert.deepEqual(await execute(input, http), result);
  for (const change of [{ source: "42" }, { receiverId: "999" }, { templateId: "42" }, { channel: "96" },
    { code: "UNKNOWN" }, { content: sentinel }, { id: newTask().id }]) {
    await assert.rejects(execute({ ...input, ...change }, http));
  }
  assert.equal(calls.length, 4);
  const list = await (await records(admin())).json();
  assert.equal(list.data.items[0].stage, "done");
  assert.equal(list.data.total, 1);
  safe(list);
  safe(store.values.get("wx:task:" + input.id));
  safe(await (await overview(admin())).json());
  assert.equal((await lookup(code)).quota.usedCount, 1);
});

test("只读源码断点可取回，跨主体、禁用、删码重建均不可恢复原任务", async () => {
  const first = await createAccessCode({ code });
  const input = { ...newTask(), channel: "html", receiverId: "" };
  let n = 0;
  const http = async () => { n++; return page; };
  const done = await execute(input, http);
  assert.deepEqual(await execute(input, http), done);
  const other = await createAccessCode({});
  await assert.rejects(execute({ ...input, code: other.code }, http));
  await changeCode({ code, generation: first.generation, disabled: true }, false);
  await assert.rejects(execute(input, http));
  await changeCode({ code, generation: first.generation }, true);
  await createAccessCode({ code });
  await assert.rejects(changeCode({ code, generation: first.generation }, true));
  await assert.rejects(execute(input, http));
  assert.equal((await lookup(code)).quota.remainingUses, 2);
  assert.equal(n, 1);
});

test("渠道回执未知或目标不符时禁止写入重放", async () => {
  await createAccessCode({ code, grant: { ...grant, channel: "96" }, isPermanent: true });
  for (const bad of [null, { status: 1 }, { status: 0, id: 1 }, { status: 1, id: 1, to_user: "999" }]) {
    const input = { ...newTask(), channel: "96" };
    let writes = 0;
    const http: Transport = async (url, form) => {
      if (!form) return page;
      if (url.includes("/login")) return signed();
      writes++;
      if (!bad) throw Error(sentinel);
      return reply(bad);
    };
    await assert.rejects(execute(input, http), /待人工核验/);
    await assert.rejects(execute(input, http), /待人工核验/);
    assert.equal(writes, 1);
  }
  const valid = await execute({ ...newTask(), channel: "96" }, async (url, form) => {
    if (!form) return page;
    assert.equal(form.get("to_user"), receiverId);
    return reply({ status: 1, info: { id: 71, to_user: receiverId } });
  });
  assert.equal(valid.version, 4);
});

test("建档失败不扣次，消费提交丢包后同键重试只扣一次", async () => {
  await createAccessCode({ code });
  const input = { ...newTask(), channel: "html", receiverId: "" };
  store.fail = (cmd, k) => cmd === "LPUSH" && k === "wx:tasks:index";
  await assert.rejects(execute(input, async () => page));
  assert.equal((await lookup(code)).quota.usedCount, 0);
  store.fail = () => false;
  store.after = (cmd, args) => {
    if (cmd === "EVAL" && args[0].includes("LPUSH")) throw Error("丢包");
  };
  await assert.rejects(execute(input, async () => page));
  store.after = () => {};
  await execute(input, async () => page);
  assert.equal((await lookup(code)).quota.usedCount, 1);
  assert.equal(store.lists.get("wx:tasks:index")?.length, 1);
});

test("135 保存后中断只继续转交，回执目标不匹配则停止", async () => {
  await createAccessCode({ code, grant });
  const input = newTask();
  let saves = 0, sends = 0;
  const http: Transport = async (url, form) => {
    if (!form) return page;
    if (url.includes("/login")) return signed();
    if (url.includes("/save/")) {
      saves++;
      store.values.set("wx:pause:135", "review");
      return reply({ ret: 0, id: 33 });
    }
    sends++;
    assert.equal(form.get("id"), "33");
    return reply({ ret: 0, id: 33, creator: "7" });
  };
  await assert.rejects(execute(input, http), /暂停/);
  assert.equal(JSON.parse(store.values.get("wx:task:" + input.id)!).stage, "saved");
  store.values.delete("wx:pause:135");
  await assert.rejects(execute(input, http), /待人工核验/);
  await assert.rejects(execute(input, http), /待人工核验/);
  assert.deepEqual([saves, sends], [1, 1]);
});

test("并发同码创建唯一，百次消费不透支，重复切换有限模式不复活", async () => {
  await assert.rejects(createAccessCode({ code, maxUses: 0.5 }));
  const created = await Promise.allSettled([createAccessCode({ code }), createAccessCode({ code })]);
  assert.equal(created.filter(x => x.status === "fulfilled").length, 1);
  const { generation } = await lookup(code);
  const results = await Promise.allSettled(Array.from({ length: 100 }, () =>
    execute({ ...newTask(), channel: "html", receiverId: "" }, async () => page)));
  // 站点并发闸门可能使已扣次任务暂缓采集，仍可继续。
  assert.ok(results.some(x => x.status === "fulfilled"));
  assert.equal(store.lists.get("wx:tasks:index")?.length, 2);
  for (const isPermanent of [false, true, false, false]) await changeCode({ code, generation, isPermanent }, false);
  assert.deepEqual((await lookup(code)).quota, { maxUses: 2, remainingUses: 0, usedCount: 2, isPermanent: false });
});

test("过期锁不删除后继锁，也不能发布迟到的会话", async () => {
  await withLease("lease", 10, async () => {
    store.values.set("lease", "successor");
  });
  assert.equal(store.values.get("lease"), "successor");
  await assert.rejects(withLease("lease", 10, noOp));
  const user = account("135");
  await assert.rejects(login(user, noOp, async () => {
    store.values.set(user.key + ":lock", "second");
    store.values.set(user.key, "newer");
    return signed();
  }), /发布失败/);
  assert.equal(store.values.get(user.key), "newer");
  assert.equal(store.values.get(user.key + ":lock"), "second");
});

test("并发冷启动只有一次登录，缓存故障不触发登录或泄漏", async () => {
  const user = account("96");
  let calls = 0;
  const http = async () => { calls++; return signed(); };
  await Promise.allSettled(Array.from({ length: 50 }, () => login(user, noOp, http)));
  await login(user, noOp, http);
  assert.equal(calls, 1);
  assert.ok(store.ttl.get(user.key)! > 0);
  safe(await summary("96"));
  store.fail = (cmd, k) => cmd === "GET" && k === user.key;
  const result = await api(() => login(user, noOp, http));
  assert.equal(result.status, 503);
  safe(await result.json());
  assert.equal(calls, 1);
});

test("错误业务码、无认证字段、删除字段、坏响应不能覆盖旧缓存", async () => {
  const user = account("135");
  const old = await login(user, noOp, async () => signed());
  for (const response of [
    reply({ ret: 1 }, { cookies: signed().cookies }), reply({ ret: 0 }),
    reply({ ret: 0 }, { cookies: ["guest=synthetic; Path=/"] }),
    reply({ ret: 0 }, { cookies: [...signed().cookies, "MIAOCMS2[Auth]=; Max-Age=0; Path=/"] }),
    reply({}, { ...signed(), text: "invalid" }),
  ]) {
    store.values.delete("wx:rate:" + user.key);
    await assert.rejects(login(user, noOp, async () => response, old.timestamp + 1));
    assert.ok(store.values.get(user.key) === JSON.stringify(old));
  }
});

test("共享限流、等待时间、风险暂停和渠道隔离", async () => {
  await limit("test", 1);
  await assert.rejects(limit("test", 1), /请求频繁/);
  let count = 0;
  const http = async () => { count++; return reply({}, { status: 429, retryAfter: "600" }); };
  await assert.rejects(requestSite("135", origins["135"], { http }));
  await assert.rejects(requestSite("135", origins["135"], { http }));
  assert.equal(store.ttl.get("wx:pause:135"), 600000);
  assert.equal(count, 1);
  await assert.rejects(requestSite("wechat", origins.wechat, { http: async () => reply({}, { text: "请完成验证" }) }));
  assert.equal(store.values.get("wx:pause:wechat"), "review");
  await requestSite("96", origins["96"], { http: async () => page });
  await assert.rejects(requestSite("96", origins["96"], { http: async () => reply({}, { status: 302 }) }));
  assert.equal(store.values.get("wx:pause:96"), "review");
});

test("来源和正文白名单、静态解析、空内容与资源边界", () => {
  const url = source("wechat", origins.wechat + "/s/article");
  for (const target of ["http://mp.weixin.qq.com/s/a", "https://invalid.local/s/a",
    "https://mp.weixin.qq.com:81/s/a", "https://name@mp.weixin.qq.com/s/a", origins.wechat + "/other"]) {
    assert.throws(() => source("wechat", target));
  }
  for (const ip of ["127.0.0.1", "10.1.2.3", "169.254.0.1", "::1", "::ffff:192.168.0.1"]) assert.equal(publicAddress(ip), false);
  assert.equal(publicAddress("8.8.8.8"), true);
  const valid = '<section class="rich_media_content"><p onclick="marker" style="color:red;position:fixed">正文</p><iframe>marker</iframe></section>';
  assert.equal(article("wechat", url, valid), '<p style="color:red">正文</p>');
  const script = '<script>var data = {}</script><script>var data = ' + JSON.stringify({ content: valid }, null, 2) + '</script>';
  assert.equal(article("wechat", url, script), '<p style="color:red">正文</p>');
  assert.throws(() => article("wechat", url, '<script>var data = {"content":"unrelated"}</script>'));
  assert.throws(() => article("135", url, '<div id="fullpage">   </div>'));
  assert.throws(() => article("135", url, "x".repeat(2000001)));
  assert.throws(() => article("135", url, "<div>".repeat(300)), /嵌套/);
  assert.equal(article("96", origins["96"], '<div class=detail_block><img src="/pic" data-src="invalid:"></div>'),
    '<img src="https://bj.96weixin.com/pic">');
});

test("计划按东八区跨日，配置版本冲突拒绝，单个渠道失败不重复刷新成功渠道", async () => {
  const config = { enabled: true, hour: 9, minute: 1, channels: ["135", "96"] as ["135", "96"], updatedAt: 0 };
  const now = Date.UTC(2026, 0, 1, 1, 0);
  assert.equal(schedule(config, now), now - 86400000 + 60000);
  for (const channels of [[], ["96", "96"], ["invalid"]]) await assert.rejects(saveAutoLoginConfig({ ...config, channels }));
  await assert.rejects(saveAutoLoginConfig({ ...config, enabled: "true" }));
  const saved = await saveAutoLoginConfig(config);
  await assert.rejects(saveAutoLoginConfig(config), /刷新/);
  store.values.set("wx_auto_login:config", JSON.stringify(config));
  let attempts = 0;
  const http: Transport = async url => {
    if (url.includes("96weixin")) throw Error(sentinel);
    attempts++;
    return signed();
  };
  assert.equal((await run("scheduled", http)).success, false);
  safe(await run("scheduled", http));
  assert.equal(attempts, 1);
  safe(store.lists.get("wx:history:v2"));
  await saveAutoLoginConfig({ ...saved, updatedAt: 0, enabled: false, channels: [] });
  assert.ok((await run("scheduled", http)).skipped);
});

function auth(value: string, method = "GET") {
  return new Request("https://app.invalid", { method, headers: { cookie: ADMIN_SESSION_COOKIE + "=" + value } });
}

test("管理员会话随机、限时且可独立撤销", async () => {
  const a = await issueSession(sentinel);
  const b = await issueSession(sentinel);
  assert.notEqual(a, b);
  assert.ok(await isAdminRequest(auth(a)));
  await revoke(auth(a));
  assert.ok(!await isAdminRequest(auth(a)));
  assert.ok(await isAdminRequest(auth(b)));
  assert.equal([...store.ttl.values()][0], 604800000);
  assert.equal(await db().get("missing"), null);
});

async function checkSession(token: string, authenticated: boolean) {
  const response = await me(auth(token));
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { success: true, authenticated });
  assert.equal((await list(auth(token))).status, authenticated ? 200 : 401);
}

async function checkLogout(token: string, confirmed: boolean) {
  const response = await logout(auth(token, "POST"));
  assert.equal(response.status, confirmed ? 200 : 503);
  const body = await response.json();
  if (confirmed) {
    assert.deepEqual(body, { success: true });
    const cookie = response.headers.get("set-cookie") ?? "";
    assert.ok(cookie.startsWith(ADMIN_SESSION_COOKIE + "=;"));
    assert.match(cookie, /Path=\/(?:;|$)/i);
    assert.match(cookie, /Expires=Thu, 01 Jan 1970 00:00:00 GMT/i);
  } else {
    assert.equal(response.headers.get("set-cookie"), null);
    assert.equal(body.success, false);
    assert.match(body.error, /服务端.*撤销未确认.*重试/);
    safe(body);
  }
}

test("管理员退出拒绝超时空对象及其他非法回执，不清 Cookie，原会话仍可重试", async () => {
  const token = await issueSession(sentinel);
  const command = store.command.bind(store);
  for (const result of [{}, "1", "0", true, false, null, 2, -1, 0.5]) {
    store.command = (cmd, args) => cmd.toUpperCase() === "DEL" ? result : command(cmd, args);
    await checkLogout(token, false);
    await checkSession(token, true);
  }
  store.command = command;
  await checkLogout(token, true);
  await checkSession(token, false);
});

test("管理员退出删除前异常可恢复，DEL 返回 1 和重复退出返回 0 均确认，独立会话不受影响", async () => {
  const token = await issueSession(sentinel);
  const other = await issueSession(sentinel);
  store.fail = cmd => cmd === "DEL";
  await checkLogout(token, false);
  await checkSession(token, true);
  store.fail = () => false;
  await checkLogout(token, true);
  await checkSession(token, false);
  await checkLogout(token, true);
  await checkSession(token, false);
  await checkSession(other, true);
});

test("管理员退出删除已提交但回执丢失时仍报未确认，重试确认键已不存在", async () => {
  const token = await issueSession(sentinel);
  store.after = cmd => { if (cmd === "DEL") throw Error("回执丢失"); };
  await checkLogout(token, false);
  await checkSession(token, false);
  store.after = () => {};
  await checkLogout(token, true);
  await checkSession(token, false);
});

test("相同远端模板只能绑定首个任务，第二个任务不转交", async () => {
  await createAccessCode({ code, grant });
  let sends = 0;
  const http: Transport = async (url, form) => {
    if (!form) return page;
    if (url.includes("/login")) return signed();
    if (url.includes("/contr_")) sends++;
    return reply({ ret: 0, id: 42, creator: receiverId });
  };
  await execute(newTask(), http);
  await assert.rejects(execute(newTask(), http), /待人工核验/);
  assert.equal(sends, 1);
});

test("同任务并发至多一次扣款，断点被篡改后拒绝送出", async () => {
  const input = newTask();
  await createAccessCode({ code, grant });
  let saves = 0;
  const http: Transport = async (url, form) => {
    if (!form) return page;
    if (url.includes("/login")) return signed();
    if (url.includes("/save/")) {
      saves++;
      store.values.set("wx:pause:135", "review");
      return reply({ ret: 0, id: 53 });
    }
    throw Error("不可转交");
  };
  await Promise.allSettled(Array.from({ length: 10 }, () => execute(input, http)));
  assert.equal(saves, 1);
  assert.equal((await lookup(code)).quota.usedCount, 1);
  store.values.delete("wx:pause:135");
  const key = "wx:task:" + input.id;
  store.values.set(key, JSON.stringify({ ...JSON.parse(store.values.get(key)!), templateId: "99" }));
  await assert.rejects(execute(input, http), /授权或版本已变化/);
});

test("已禁用码、未绑定的收件人、无额度均在采集前被拦截", async () => {
  const input = newTask();
  let count = 0;
  const http = async () => { count++; return page; };
  const meta = await createAccessCode({ code, disabled: true, grant });
  await assert.rejects(execute(input, http));
  await changeCode({ code, generation: meta.generation, disabled: false }, false);
  await assert.rejects(execute({ ...input, receiverId: "8" }, http));
  store.values.set("wx_access_code:remaining:" + code, "0");
  await assert.rejects(execute(input, http));
  assert.equal(count, 0);
  assert.equal((await lookup(code)).quota.usedCount, 0);
});

test("回执落账中断保留待核验，重试不再发送", async () => {
  await createAccessCode({ code, grant });
  const input = newTask();
  let writes = 0;
  const http: Transport = async (url, form) => {
    if (!form) return page;
    if (url.includes("/login")) return signed();
    if (url.includes("/save/")) return reply({ ret: 0, id: 123 });
    writes++;
    store.fail = (cmd, key) => cmd === "SET" && key === "wx:task:" + input.id;
    return reply({ ret: 0, id: 123, creator: receiverId });
  };
  await assert.rejects(execute(input, http), /待人工核验/);
  store.fail = () => false;
  await assert.rejects(execute(input, http), /待人工核验/);
  assert.equal(writes, 1);
});

test("仅续传不存在的任务不能产生扣次", async () => {
  await createAccessCode({ code, grant });
  await assert.rejects(execute({ ...newTask(), resumeOnly: true }, async () => page), /未找到原任务/);
  assert.equal((await lookup(code)).quota.usedCount, 0);
});

test("登录失败与异常响应不会将合成秘密写入日志或响应", async t => {
  const events: unknown[] = [];
  for (const name of ["error", "warn", "info", "log"] as const) {
    t.mock.method(console, name, (...args: unknown[]) => { events.push(args); });
  }
  const result = await api(() => login(account("96"), noOp, async () => {
    throw new Error(sentinel);
  }));
  assert.equal(result.status, 503);
  safe(await result.json());
  safe(events);
});

test("配置停用抢先于计划请求时取消登录", async () => {
  const config = { enabled: true, channels: ["135"], updatedAt: 0, hour: 0, minute: 0 };
  const key = "wx_auto_login:config";
  store.values.set(key, JSON.stringify(config));
  store.after = (cmd, args) => {
    if (cmd === "GET" && args[0] === key) store.values.set(key, JSON.stringify({ ...config, enabled: false, updatedAt: 1 }));
  };
  let calls = 0;
  await run("scheduled", async () => { calls++; return signed(); });
  assert.equal(calls, 0);
  assert.equal(JSON.parse(store.values.get(key)!).enabled, false);
});

test("管理端创建和游标列表、公开预览脱敏、禁用与删除代际校验", async () => {
  const req = (method: string, payload: unknown, auth = true) => new Request("https://app.invalid", {
    method, headers: { "content-type": "application/json", ...(auth ? { "x-admin-secret": sentinel } : {}) },
    body: JSON.stringify(payload),
  });
  assert.equal((await create(req("POST", { code }, false))).status, 401);
  assert.equal((await update(req("PATCH", { code }, false))).status, 401);
  assert.equal((await remove(req("DELETE", { code }, false))).status, 401);
  assert.equal(store.calls, 0);
  const created = await (await create(req("POST", { code, maxUses: 5, grant }))).json();
  assert.ok(created.success);
  const result = await (await list(admin())).json();
  assert.equal(result.data.next, "0");
  assert.equal(result.data.items.length, 1);
  assert.deepEqual(result.data.items[0].grant, grant);
  const preview = await (await check(req("POST", { code }, false))).json();
  assert.equal(preview.data.maxUses, 5);
  safe(preview);
  const identity = { code, generation: created.data.generation };
  assert.equal((await update(req("PATCH", { ...identity, disabled: true }))).status, 200);
  assert.equal((await check(req("POST", { code }, false))).status, 403);
  assert.equal((await remove(req("DELETE", identity))).status, 200);
  assert.equal((await remove(req("DELETE", identity))).status, 403);
});

test("十万条索引只读本页，匿名和非法分页不访问存储", async () => {
  store.lists.set("wx:tasks:index", Array.from({ length: 100000 }, () => randomUUID()));
  let read = 0;
  store.after = (cmd, args) => { if (cmd === "MGET") read += args.length; };
  const request = (page: string) => new Request("https://app.invalid?page=" + page, { headers: admin().headers });
  assert.equal((await records(request("NaN"))).status, 400);
  assert.equal(store.calls, 0);
  for (const page of ["1", "10000"]) {
    const result = await (await records(request(page))).json();
    assert.equal(result.data.total, 100000);
  }
  assert.equal(read, 20);
});

test("任务路由使用离线 HTTP 适配器，清洗后取回并阻止越权自报终态", async () => {
  await createAccessCode({ code });
  let calls = 0;
  axios.defaults.adapter = async config => {
    calls++;
    assert.equal(config.maxRedirects, 0);
    assert.equal(config.proxy, false);
    assert.ok(config.signal);
    assert.ok(config.httpsAgent);
    return { config, status: 200, statusText: "OK", headers: { "content-type": "text/html" }, data: page.text };
  };
  const task = { ...newTask(), channel: "html", receiverId: "" };
  const post = (payload: unknown) => submit(new Request("https://app.invalid", {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(payload),
  }));
  assert.equal((await post({ ...task, status: "done" })).status, 400);
  const result = await (await post(task)).json();
  assert.equal(result.data.content, "<p>合成正文</p>");
  safe(result);
  assert.deepEqual(await (await post({ ...task, resumeOnly: true })).json(), result);
  assert.equal(calls, 1);
});
