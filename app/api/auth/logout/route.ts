import { cookies } from "next/headers";
import { revokeToken } from "@/lib/auth";
import { SESSION_COOKIE, userRoute } from "@/lib/http";

export const POST = userRoute(async ({ db, token }) => {
  await revokeToken(db, token);
  (await cookies()).delete(SESSION_COOKIE);
});
