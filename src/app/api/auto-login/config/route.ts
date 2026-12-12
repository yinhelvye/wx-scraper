import { api, body } from "@/lib/security";
import { admin } from "@/lib/adminAuth";
import { getAutoLoginConfig, saveAutoLoginConfig } from "@/lib/autoLoginStore";

export function GET(request: Request) {
  return api(async () => {
    await admin(request);
    return getAutoLoginConfig();
  });
}

export function POST(request: Request) {
  return api(async () => {
    await admin(request);
    return saveAutoLoginConfig(await body(request));
  });
}
