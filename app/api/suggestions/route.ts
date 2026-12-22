import { suggestionsFor } from "@/lib/domain/suggestions";
import { userRoute } from "@/lib/http";

export const GET = userRoute(({ db, user }) => suggestionsFor(db, user));
