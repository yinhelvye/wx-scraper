import { changeCode } from "@/lib/accessCodeStore";
import { admin } from "@/lib/adminAuth";
import { api, body } from "@/lib/security";

function update(request: Request) {
  return api(async () => {
    await admin(request);
    await changeCode(await body(request), request.method === "DELETE");
    return true;
  });
}

export { update as PATCH, update as DELETE };
