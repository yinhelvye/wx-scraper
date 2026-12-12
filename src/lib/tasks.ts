import { z } from "zod";
import { codeSchema, lookup, recipient } from "./accessCodeStore";
import { article, source } from "./article";
import { account, invalidate, login } from "./cookieStore";
import { advance, begin, readContent, verify, type Guard, type Task } from "./extractRecordStore";
import { digest, Failure, limit, withLease } from "./security";
import { jsonReply, origins, requestSite, type Transport } from "./upstream";

const input = z.object({
  id: z.string().regex(/^\d{13}-[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/),
  resumeOnly: z.boolean().default(false),
  code: codeSchema, site: z.enum(["135", "96", "wechat"]), source: z.string().trim().min(1).max(2048),
  channel: z.enum(["135", "96", "html"]), receiverId: recipient.or(z.literal("")),
}).strict();

function remoteId(value: unknown) {
  if (typeof value === "number" && !Number.isSafeInteger(value)) return "";
  return (typeof value === "string" || typeof value === "number") && /^[1-9]\d{0,19}$/.test(String(value))
    ? String(value) : "";
}

function formFor(task: Task, receiver: string, content: string) {
  const title = `模板导入-${task.createdAt}`;
  if (task.stage === "saved") {
    if (task.channel !== "135" || !remoteId(task.templateId)) throw new Failure(409, "缺少保存回执");
    return { path: "/wx_msgs/contr_wxmsg?team_id=0",
      form: new URLSearchParams({ id: task.templateId!, creator: receiver }) };
  }
  if (task.channel === "135") {
    return { path: "/wx_msgs/save/?nosync=1&inajax=1&team_id=0&mid=&idx=",
      form: new URLSearchParams({ "data[WxMsg][content]": content, "data[WxMsg][name]": title }) };
  }
  return { path: "/indexajax/saveart", form: new URLSearchParams({
    cate_id: "0", id: "", name: title, summary: "", thumbnail: "", link: "", author: "", artcover: "0",
    original: "false", need_open_comment: "0", only_fans_can_comment: "0", save_to_user: "1", to_user: receiver, content,
  }) };
}

const uncertain = () => new Failure(409, "写入结果待人工核验，请勿新建任务或重复提交");

async function deliver(task: Task, guard: Guard, user: ReturnType<typeof account>, receiver: string,
  content: string, deadline: number, http?: Transport) {
  const check = async () => {
    if (Date.now() > deadline) throw new Failure(503, "处理超时，请继续原任务");
    await verify(task, guard);
  };
  const session = await login(user, check, http);
  const sending = task.stage === "saved";
  const { path, form } = formFor(task, receiver, content);
  let pending: Task | undefined;
  try {
    const reply = await requestSite(user.channel, origins[user.channel] + path, {
      form, http, cookie: session.value, invalid: () => invalidate(user, session),
      before: async () => {
        await check();
        // 在实际写入前落账。丢失回执或落账异常时只能人工核验。
        pending = await advance(task, guard, sending ? "sending" : "saving");
      },
    });
    if (!pending) throw uncertain();
    const result = jsonReply(reply);
    if (user.channel === "135" ? result.ret !== 0 : result.status !== 1) throw uncertain();
    const info = result.info as Record<string, unknown> | undefined;
    const id = remoteId(user.channel === "96" ? info?.id ?? result.id : result.id);
    if (!id || (sending && (id !== task.templateId || remoteId(result.creator) !== receiver)) ||
        (user.channel === "96" && remoteId(info?.to_user ?? result.to_user) !== receiver)) throw uncertain();
    return await advance(pending, guard, !sending && user.channel === "135" ? "saved" : "done", { templateId: id });
  } catch (error) {
    if (pending) throw uncertain();
    throw error;
  }
}

export async function execute(payload: unknown, http?: Transport) {
  const params = input.parse(payload);
  const { id, code, site, channel, receiverId } = params;
  const now = Date.now();
  const age = now - Number(id.slice(0, 13));
  if (age < -300000 || age > 86400000) throw new Failure(400, "任务已过期，请先核实原任务结果");
  const url = source(site, params.source);
  const owner = digest("code", code);
  const user = channel === "html" ? null : account(channel);
  await limit("tasks", 120);
  const { raw, meta, generation } = await lookup(code);
  if (meta.disabled || (channel === "html" ? !!receiverId :
      meta.grant?.channel !== channel || meta.grant.receiverId !== receiverId)) {
    throw new Failure(403, "访问码未授权该操作");
  }
  const binding = digest("intent", [id, owner, generation, site, url, channel, user?.id, receiverId]);
  return withLease("wx:run:" + id, 90, async lease => {
    const guard = { code, raw, lease };
    let task = await begin({ id, binding, owner, site, channel, createdAt: now, updatedAt: now,
      stage: "created", version: 1 }, code, raw, meta.isPermanent, meta.maxUses, params.resumeOnly);
    if (task.stage === "saving" || task.stage === "sending") throw uncertain();
    let content = "";
    if (task.stage === "created") {
      const reply = await requestSite(site, url, { before: () => verify(task, guard), http });
      if (reply.type !== "text/html") throw new Failure(422, "页面类型不支持");
      content = article(site, url, reply.text);
      task = await advance(task, guard, "extracted", { contentHash: digest("html", content) }, content);
    }
    if (task.stage === "extracted" || channel === "html") {
      content ||= await readContent(task) ?? "";
      if (!content || digest("html", content) !== task.contentHash) throw new Failure(409, "正文已过期或校验失败");
      if (channel === "html" && task.stage === "extracted") task = await advance(task, guard, "done");
    }
    if (user && task.stage === "extracted") task = await deliver(task, guard, user, receiverId, content, now + 60000, http);
    if (user && task.stage === "saved") task = await deliver(task, guard, user, receiverId, "", now + 60000, http);
    if (task.stage !== "done") throw uncertain();
    await verify(task, guard);
    return { id, version: task.version, ...(channel === "html" ? { content } : { templateId: task.templateId }) };
  });
}
