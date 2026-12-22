import { createEvalUser, evalInput, rateLimit } from "@/lib/auth";
import { clientIp, readJson, route } from "@/lib/http";

/** Contract with the graders: a profile in, a bearer token for a fresh user out. */
export const POST = route(async ({ request, db }) => {
  await rateLimit(db, `eval:${clientIp(request)}`, 300, 60);
  return { token: await createEvalUser(db, await readJson(request, evalInput)) };
});
