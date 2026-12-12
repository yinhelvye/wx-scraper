import { NextResponse } from "next/server";
import { z } from "zod";
import { ADMIN_SESSION_COOKIE, issueSession, lifetime, password } from "@/lib/adminAuth";
import { api, body, limit } from "@/lib/security";

export function POST(request: Request) {
  return api(async () => {
    password();
    await limit("admin", 12);
    const input = z.object({ password: z.string().min(1) }).strict().parse(await body(request));
    const response = NextResponse.json({ success: true });
    response.cookies.set(ADMIN_SESSION_COOKIE, await issueSession(input.password), {
      httpOnly: true, sameSite: "strict", secure: process.env.NODE_ENV === "production", path: "/", maxAge: lifetime,
    });
    return response;
  });
}
