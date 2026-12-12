import { api } from "@/lib/security";
import { admin } from "@/lib/adminAuth";
import { summary } from "@/lib/cookieStore";

export function GET(request: Request) {
  return api(async () => {
    await admin(request);
    return Promise.all((["135", "96"] as const).map(async channel => {
      try { return await summary(channel); }
      catch { return { channel, unavailable: true }; }
    }));
  });
}
