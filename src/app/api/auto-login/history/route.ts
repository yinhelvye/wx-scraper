import { z } from "zod";
import { admin } from "@/lib/adminAuth";
import { listAutoLoginHistory } from "@/lib/autoLoginStore";
import { api } from "@/lib/security";

export function GET(request: Request) {
  return api(async () => {
    await admin(request);
    const params = z.object({
      page: z.coerce.number().int().min(1).max(10000).default(1),
      pageSize: z.coerce.number().int().min(1).max(50).default(10),
    }).strict().parse(Object.fromEntries(new URL(request.url).searchParams));
    return listAutoLoginHistory(params.page, params.pageSize);
  });
}
