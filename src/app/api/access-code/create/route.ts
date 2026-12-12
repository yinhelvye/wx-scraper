import { createAccessCode } from "@/lib/accessCodeStore";
import { admin } from "@/lib/adminAuth";
import { api, body } from "@/lib/security";

export function POST(request: Request) {
  return api(async () => {
    await admin(request);
    return createAccessCode(await body(request));
  });
}
