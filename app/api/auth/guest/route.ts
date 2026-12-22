import { createEvalUser, evalInput, rateLimit } from "@/lib/auth";
import { clientIp, readJson, route, setSession } from "@/lib/http";

/** "Try as guest": a private throwaway account, so visitors never share a cart. */
export const POST = route(async ({ request, db }) => {
  await rateLimit(db, `guest:${clientIp(request)}`, 30, 3600);
  await setSession(await createEvalUser(db, await readJson(request, evalInput), "Guest"));
});
