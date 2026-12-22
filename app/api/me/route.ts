import { profileInput, updateProfile, userForToken } from "@/lib/auth";
import { readJson, userRoute } from "@/lib/http";

export const GET = userRoute(async ({ user }) => user);

export const PATCH = userRoute(async ({ request, db, user, token }) => {
  await updateProfile(db, user.id, await readJson(request, profileInput));
  return userForToken(db, token);
});
