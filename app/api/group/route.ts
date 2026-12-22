import { shareCart } from "@/lib/domain/group";
import { userRoute } from "@/lib/http";

export const POST = userRoute(({ db, user }) => db.tx((sql) => shareCart(sql, user)));
