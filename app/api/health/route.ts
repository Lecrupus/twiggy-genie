import { route } from "@/lib/http";
import { configuredModels } from "@/lib/genie/llm";

export const GET = route(async ({ db }) => {
  const [row] = await db.query("SELECT (SELECT count(*)::int FROM restaurants) AS restaurants, (SELECT count(*)::int FROM dishes) AS dishes");
  return { ok: true, ...row, genie: configuredModels()[0]?.id ?? "rules" };
});
