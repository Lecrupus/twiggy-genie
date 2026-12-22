import { z } from "zod";
import { addToCart, setQuantity } from "@/lib/domain/cart";
import { readJson, userRoute } from "@/lib/http";

const add = z.object({ dish_id: z.string(), quantity: z.number().int().min(1).max(50).default(1), replace_cart: z.boolean().default(false) });
const change = z.object({ dish_id: z.string(), quantity: z.number().int().min(0).max(50), guest: z.string().max(24).nullish() });

export const POST = userRoute(async ({ request, db, user }) => {
  const input = await readJson(request, add);
  return db.tx((sql) => addToCart(sql, user, input));
});

/** The host can change a guest's line too: they are the one paying. */
export const PATCH = userRoute(async ({ request, db, user }) => {
  const { dish_id, quantity, guest } = await readJson(request, change);
  return db.tx(async (sql) => {
    const [row] = guest ? await sql.query<{ id: string }>("SELECT id FROM guests WHERE host_id = $1 AND name = $2", [user.id, guest]) : [];
    return setQuantity(sql, user, dish_id, quantity, row?.id ?? null);
  });
});
