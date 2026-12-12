import { api, Failure, matches, required } from "@/lib/security";
import { run } from "@/lib/autoLoginRunner";

export function GET(request: Request) {
  return api(async () => {
    if (!matches(request.headers.get("authorization"), "Bearer " + required("CRON_SECRET"))) {
      throw new Failure(401, "无权限");
    }
    const { success, skipped } = await run("scheduled");
    return Response.json({ success, skipped }, { status: success ? 200 : 502 });
  });
}
