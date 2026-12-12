import { api, body } from "@/lib/security";
import { execute } from "@/lib/tasks";

export function POST(request: Request) {
  return api(async () => execute(await body(request)));
}
