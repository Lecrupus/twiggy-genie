import { trackOrder } from "@/lib/domain/orders";
import { userRoute } from "@/lib/http";

export const GET = userRoute(({ db, user, params }) => trackOrder(db, user, params.id));
