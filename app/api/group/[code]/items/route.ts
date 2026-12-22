import { z } from "zod";
import { groupView, setGuestItem } from "@/lib/domain/group";
import { readJson, route } from "@/lib/http";

export const PUT = route(async ({ request, db, params }) => {
  const { dish_id, quantity } = await readJson(request, z.object({ dish_id: z.string(), quantity: z.number().int().min(0).max(10) }));
  const token = request.headers.get("x-guest-token");
  await db.tx((sql) => setGuestItem(sql, params.code!, token, dish_id, quantity));
  return groupView(db, params.code!, token);
});
