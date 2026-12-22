import { rateLimit, signup, signupInput } from "@/lib/auth";
import { clientIp, readJson, route, setSession } from "@/lib/http";

export const POST = route(async ({ request, db }) => {
  await rateLimit(db, `signup:${clientIp(request)}`, 20, 3600);
  await setSession(await signup(db, await readJson(request, signupInput)));
});
