import { z } from "zod";
import { search } from "@/lib/domain/catalog";
import { TwiggyError } from "@/lib/errors";
import { userRoute } from "@/lib/http";

const number = z.coerce.number().min(0).optional();
const filters = z.object({
  query: z.string().max(120).optional(), cuisine: z.string().max(40).optional(), max_price: number, min_price: number, min_rating: number,
  max_eta_minutes: number, min_spice: number, max_spice: number, limit: z.coerce.number().int().min(1).max(20).optional(),
  veg: z.enum(["true", "false"]).optional(), include_closed: z.enum(["true", "false"]).optional(),
});

/** GET /api/restaurants?cuisine=Biryani&veg=true&max_price=300&min_rating=4&max_eta_minutes=40 */
export const GET = userRoute(async ({ request, db, user }) => {
  const parsed = filters.safeParse(Object.fromEntries(new URL(request.url).searchParams));
  if (!parsed.success) throw new TwiggyError("INVALID_INPUT", `${parsed.error.issues[0]!.path}: ${parsed.error.issues[0]!.message}`);
  const { veg, include_closed, ...rest } = parsed.data;
  return search(db, user, { ...rest, diet: veg === "true" ? "veg" : undefined, include_closed: include_closed === "true" });
});
