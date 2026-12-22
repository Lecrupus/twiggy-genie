import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { createEvalUser, evalInput } from "@/lib/auth";
import { getDb } from "@/lib/db";
import { handleMcp } from "@/lib/mcp/http";

type Profile = { diet?: string; allergens?: string[]; city?: string; budget?: number };

export const tokenFor = async (profile: Profile) => createEvalUser(await getDb(), evalInput.parse(profile));

/** The official MCP client talking to our real HTTP handler, minus the network. */
export async function connect(profile: Profile) {
  const token = await tokenFor(profile);
  const client = new Client({ name: "test", version: "1" });
  await client.connect(new StreamableHTTPClientTransport(new URL("http://twiggy.test/mcp"), {
    requestInit: { headers: { Authorization: `Bearer ${token}` } },
    fetch: (url, init) => handleMcp(new Request(url, init)),
  }));
  await client.listTools(); // lets the client validate structuredContent against our output schemas
  const call = async (name: string, args: Record<string, unknown> = {}) => {
    const result = await client.callTool({ name, arguments: args });
    const { text } = (result.content as { text: string }[])[0]!;
    const data: any = text.startsWith("{") ? JSON.parse(text) : { error: { code: "SCHEMA", message: text } }; // the SDK's own validation errors are plain text
    return { ok: !result.isError, data, code: data.error?.code as string | undefined };
  };
  return { client, call, token };
}
