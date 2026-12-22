import { z } from "zod";
import { issueToken, rateLimit } from "@/lib/auth";
import { readJson, userRoute } from "@/lib/http";

/** Tokens for connecting another assistant (Claude, Cursor, ChatGPT) to this account. */
export const GET = userRoute(({ db, user }) =>
  db.query("SELECT id, label, created_at, expires_at FROM tokens WHERE user_id = $1 AND kind = 'mcp' AND expires_at > now() ORDER BY created_at DESC", [user.id]));

export const POST = userRoute(async ({ request, db, user }) => {
  await rateLimit(db, `tokens:${user.id}`, 10, 3600);
  const { label } = await readJson(request, z.object({ label: z.string().trim().min(1).max(40) }));
  return { token: await issueToken(db, user.id, "mcp", label) }; // shown once; only its hash is kept
});
