import { isAdminRequest } from "@/lib/adminAuth";
import { api } from "@/lib/security";

export function GET(request: Request) {
  return api(async () => Response.json({ success: true, authenticated: await isAdminRequest(request) }));
}
