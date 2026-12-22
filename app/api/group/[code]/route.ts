import { rateLimit } from "@/lib/auth";
import { groupView, joinGroup, joinInput } from "@/lib/domain/group";
import { clientIp, readJson, route } from "@/lib/http";

export const GET = route(({ request, db, params }) => groupView(db, params.code!, request.headers.get("x-guest-token")));

export const POST = route(async ({ request, db, params }) => {
  await rateLimit(db, `join:${clientIp(request)}`, 20, 600);
  const input = await readJson(request, joinInput);
  return db.tx((sql) => joinGroup(sql, params.code!, input));
});
