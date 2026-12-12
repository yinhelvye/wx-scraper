import { z } from "zod";
import { listAccessCodes } from "@/lib/accessCodeStore";
import { admin } from "@/lib/adminAuth";
import { api } from "@/lib/security";

export function GET(request: Request) {
  return api(async () => {
    await admin(request);
    const cursor = new URL(request.url).searchParams.get("cursor") ?? "0";
    return listAccessCodes(z.string().regex(/^\d{1,20}$/).parse(cursor));
  });
}
