import { userRoute } from "@/lib/http";

export const DELETE = userRoute(async ({ db, user, params }) => {
  await db.query("DELETE FROM tokens WHERE id::text = $1 AND user_id = $2 AND kind = 'mcp'", [params.id, user.id]);
});
