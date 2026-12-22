import { getMenu } from "@/lib/domain/catalog";
import { userRoute } from "@/lib/http";

export const GET = userRoute(({ db, user, params }) => getMenu(db, user, params.id!));
