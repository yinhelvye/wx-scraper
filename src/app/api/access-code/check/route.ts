import { z } from "zod";
import { codeSchema, lookup } from "@/lib/accessCodeStore";
import { api, body, Failure, limit } from "@/lib/security";

export function POST(request: Request) {
  return api(async () => {
    const { code } = z.object({ code: codeSchema }).strict().parse(await body(request));
    await limit("check", 120);
    const { quota, meta } = await lookup(code);
    if (meta.disabled || !quota.remainingUses) throw new Failure(403, "访问码不可用或次数已用完");
    return quota;
  });
}
