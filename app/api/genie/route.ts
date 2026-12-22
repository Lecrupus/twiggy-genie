import { z } from "zod";
import { rateLimit } from "@/lib/auth";
import { resetChat, runTurn } from "@/lib/genie/agent";
import { configuredModel } from "@/lib/genie/llm";
import { readJson, userRoute } from "@/lib/http";
import { sse } from "@/lib/sse";

export const maxDuration = 60;

const input = z.object({ message: z.string().trim().min(1).max(500), confirmation_id: z.string().max(80).optional(), engine: z.enum(["llm", "rules"]).optional() });

/** Genie talks to the public /mcp endpoint. The address comes from configuration, never from the Host header. */
function mcpUrl() {
  const base = process.env.APP_URL ?? (process.env.VERCEL_PROJECT_PRODUCTION_URL ? `https://${process.env.VERCEL_PROJECT_PRODUCTION_URL}` : `http://127.0.0.1:${process.env.PORT ?? 3000}`);
  return `${base.replace(/\/$/, "")}/mcp`;
}

/** Shared daily allowance: once it is used up, Genie keeps working on rules instead of running up a bill. */
async function llmAllowed(db: Parameters<typeof rateLimit>[0]) {
  if (!configuredModel()) return false;
  return rateLimit(db, "llm:day", Number(process.env.LLM_DAILY_TURNS ?? 900), 86400).then(() => true, () => false);
}

export const POST = userRoute(async ({ request, db, user, token }) => {
  const { message, confirmation_id, engine } = await readJson(request, input);
  await rateLimit(db, `genie:${user.id}`, 30, 60);
  const chosen = engine ?? ((await llmAllowed(db)) ? undefined : "rules");
  return sse(request, (send, signal) => runTurn({ db, user, token, message, confirmationId: confirmation_id, engine: chosen, mcpUrl: mcpUrl(), emit: send, signal }));
});

export const GET = userRoute(({ db, user }) => db.query("SELECT id::int, role, content, meta, created_at FROM (SELECT * FROM messages WHERE user_id = $1 ORDER BY id DESC LIMIT 60) m ORDER BY id", [user.id]));

export const DELETE = userRoute(({ db, user }) => resetChat(db, user.id));
