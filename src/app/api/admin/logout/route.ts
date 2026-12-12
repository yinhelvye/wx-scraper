import { NextResponse } from "next/server";
import { ADMIN_SESSION_COOKIE, revoke } from "@/lib/adminAuth";
import { api } from "@/lib/security";

export function POST(request: Request) {
  return api(async () => {
    await revoke(request);
    const response = NextResponse.json({ success: true });
    response.cookies.delete({ name: ADMIN_SESSION_COOKIE, path: "/" });
    return response;
  });
}
