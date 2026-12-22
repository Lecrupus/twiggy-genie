import { login, loginInput, rateLimit } from "@/lib/auth";
import { clientIp, readJson, route, setSession } from "@/lib/http";

export const POST = route(async ({ request, db }) => {
  const input = await readJson(request, loginInput);
  // Per address and per account, so neither one IP trying many accounts nor many IPs trying one gets far.
  await rateLimit(db, `login:${clientIp(request)}`, 30, 300);
  await rateLimit(db, `login:${input.email}`, 10, 300);
  await setSession(await login(db, input));
});
