import { z } from "zod";
import { orderHistory, placeOrder } from "@/lib/domain/orders";
import { readJson, userRoute } from "@/lib/http";

export const GET = userRoute(({ db, user }) => orderHistory(db, user, 10));

export const POST = userRoute(async ({ request, db, user }) => {
  const { confirmation_id } = await readJson(request, z.object({ confirmation_id: z.string() }));
  return db.tx((sql) => placeOrder(sql, user, confirmation_id));
});
