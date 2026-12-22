import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { bearer, userForToken } from "../auth";
import { getDb } from "../db";
import { createMcpServer, normaliseArguments } from "./server";

// Browser-based clients such as MCP Inspector need CORS. That is safe here: /mcp ignores cookies, only a bearer token counts.
const CORS = {
  "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Methods": "GET, POST, DELETE, OPTIONS",
  "Access-Control-Allow-Headers": "authorization, content-type, accept, mcp-protocol-version, mcp-session-id, last-event-id",
  "Access-Control-Expose-Headers": "mcp-session-id, www-authenticate",
};
const rpcError = (status: number, code: number, message: string, headers = {}) =>
  Response.json({ jsonrpc: "2.0", error: { code, message }, id: null }, { status, headers: { ...CORS, ...headers } });

interface RpcMessage { method?: string; params?: { name?: string; arguments?: Record<string, unknown> } }
function tidy(message: RpcMessage) {
  if (message?.method === "tools/call" && message.params?.name && message.params.arguments)
    message.params.arguments = normaliseArguments(message.params.name, message.params.arguments);
  return message;
}

/** Streamable HTTP without sessions: each POST is authenticated and served on its own, so any instance can answer it. */
export async function handleMcp(request: Request): Promise<Response> {
  if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });
  const db = await getDb();
  const user = await userForToken(db, bearer(request));
  if (!user) return rpcError(401, -32001, "Send a Twiggy token: Authorization: Bearer <token>. Get one from POST /api/eval/token or the Connect page.", { "WWW-Authenticate": 'Bearer realm="twiggy"' });
  if (request.method !== "POST") return rpcError(405, -32000, "This server is stateless: use POST.", { Allow: "POST, OPTIONS" });

  let body: unknown;
  try { body = await request.json(); } catch { return rpcError(400, -32700, "The body isn't valid JSON."); }
  const parsedBody = Array.isArray(body) ? body.map(tidy) : tidy(body as RpcMessage);

  const server = createMcpServer(db, user);
  const transport = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
  await server.connect(transport);
  // The SDK rejects clients that don't list both response types in Accept. We only ever answer with JSON, so don't be picky.
  const headers = new Headers(request.headers);
  headers.set("accept", "application/json, text/event-stream");
  const response = await transport.handleRequest(new Request(request.url, { method: "POST", headers }), { parsedBody });
  for (const [key, value] of Object.entries(CORS)) response.headers.set(key, value);
  return response;
}
