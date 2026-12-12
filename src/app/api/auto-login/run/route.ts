import { api, Failure, limit } from "@/lib/security";
import { admin } from "@/lib/adminAuth";
import { run } from "@/lib/autoLoginRunner";

export function POST(request: Request) {
  return api(async () => {
    await admin(request);
    await limit("manual", 3);
    const result = await run("manual");
    if (result.skipped) throw new Failure(409, "未选择渠道");
    if (!result.success) throw new Failure(502, "部分或全部渠道未确认，请查看历史");
    return result;
  });
}
