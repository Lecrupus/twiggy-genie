import { cancelOrder } from "@/lib/domain/orders";
import { userRoute } from "@/lib/http";

export const POST = userRoute(({ db, user, params }) => db.tx((sql) => cancelOrder(sql, user, params.id)));
