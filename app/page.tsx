import { cookies } from "next/headers";
import { GenieApp } from "@/components/genie-app";
import { Welcome } from "@/components/welcome";
import { userForToken } from "@/lib/auth";
import { getDb } from "@/lib/db";
import { readCart } from "@/lib/domain/cart";
import { orderHistory } from "@/lib/domain/orders";
import { suggestionsFor } from "@/lib/domain/suggestions";
import { modelCompany } from "@/lib/genie/llm";
import { SESSION_COOKIE } from "@/lib/http";

export const dynamic = "force-dynamic";

export default async function Page() {
  const db = await getDb();
  const user = await userForToken(db, (await cookies()).get(SESSION_COOKIE)?.value);
  if (!user) return <Welcome modelCompany={modelCompany()} />;
  const [cart, { orders }, history] = [
    await readCart(db, user), await orderHistory(db, user, 1),
    await db.query("SELECT id::int, role, content, meta FROM (SELECT * FROM messages WHERE user_id = $1 ORDER BY id DESC LIMIT 60) m ORDER BY id", [user.id]),
  ];
  return <GenieApp user={user} cart={cart.view} shareCode={cart.shareCode} latestOrder={orders[0] ?? null} suggestions={await suggestionsFor(db, user, false)} history={history as never} />;
}
