import { previewOrder } from "@/lib/domain/orders";
import { userRoute } from "@/lib/http";

export const POST = userRoute(({ db, user }) => db.tx((sql) => previewOrder(sql, user)));
