import { clearCart, readCart } from "@/lib/domain/cart";
import { userRoute } from "@/lib/http";

export const GET = userRoute(async ({ db, user }) => (await readCart(db, user)).view);

export const DELETE = userRoute(async ({ db, user }) => {
  await db.tx((sql) => clearCart(sql, user.id));
  return (await readCart(db, user)).view;
});
