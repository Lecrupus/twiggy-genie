import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { CartView } from "../domain/cart";
import type { GenieEvent, GenieState, Preview } from "./types";
import { isTracked, normaliseAllergens } from "../domain/guardrails";
import { rupees } from "../domain/money";

type Args = Record<string, unknown>;
export interface ToolOutcome<T = any> { ok: boolean; data: T; code: string | null; message: string }

const MUTATES = new Set(["add_to_cart", "update_cart"]);
const TAKES_LIMITS = new Set(["search_restaurants", "get_menu", "add_to_cart"]);

/**
 * Genie's only way to act: the public MCP server, over HTTP, with the user's own token.
 * Limits the user stated are merged into every call here, so an engine can't forget or loosen them.
 */
export class ToolSession {
  calls = 0;
  cartChanged = false;
  preview: Preview | null = null;
  /** The cart as the last tool call left it. */
  cart: CartView | null = null;
  private constructor(private client: Client, private state: GenieState, private emit: (e: GenieEvent) => void) {}

  static async open(url: string, token: string, state: GenieState, emit: (e: GenieEvent) => void, fetcher?: typeof fetch) {
    const client = new Client({ name: "genie", version: "1.0.0" });
    await client.connect(new StreamableHTTPClientTransport(new URL(url), { requestInit: { headers: { Authorization: `Bearer ${token}` } }, fetch: fetcher }));
    return new ToolSession(client, state, emit);
  }
  list = async () => (await this.client.listTools()).tools;
  close = () => this.client.close();

  async call<T = any>(name: string, input: Args = {}): Promise<ToolOutcome<T>> {
    const args = this.withLimits(name, input);
    const id = ++this.calls;
    this.emit({ type: "tool_start", id, name, args });
    const started = performance.now();
    let outcome: ToolOutcome;
    try {
      const result = await this.client.callTool({ name, arguments: args });
      const text = (result.content as { text: string }[])[0]?.text ?? "";
      const data = text.startsWith("{") ? JSON.parse(text) : { error: { code: "SCHEMA", message: text } };
      outcome = { ok: !result.isError, data, code: data.error?.code ?? null, message: data.error?.message ?? "" };
    } catch (error) {
      outcome = { ok: false, data: {}, code: "UNREACHABLE", message: error instanceof Error ? error.message : "The tool server didn't answer." };
    }
    this.emit({ type: "tool_end", id, name, ok: outcome.ok, ms: Math.round(performance.now() - started), summary: summarise(name, outcome), result: outcome.data });

    if (outcome.ok && MUTATES.has(name)) { this.cartChanged = true; this.preview = null; }
    if (outcome.ok && name === "preview_order") { this.cartChanged = false; this.preview = outcome.data; }
    if (outcome.ok && (MUTATES.has(name) || name === "view_cart")) { this.cart = outcome.data as CartView; this.emit({ type: "cart", cart: this.cart }); }
    return outcome;
  }

  private withLimits(name: string, input: Args): Args {
    const args = { ...input };
    if (TAKES_LIMITS.has(name)) {
      const listed = Array.isArray(args.avoid_allergens) ? (args.avoid_allergens as string[]) : [];
      const said = listed.filter((a) => !/^(non[\s_-]?veg\w*|meat|veg\w*|jain)$/i.test(a)); // a diet, which the model sometimes files under allergies
      if (said.length < listed.length) { args.avoid_allergens = said; args.diet ??= "veg"; }
      // An allergy only the model understood ("she swells up after shrimp") is remembered like any other. It can add to the list, never shorten it.
      this.state.avoid = [...new Set([...this.state.avoid, ...normaliseAllergens(said).filter(isTracked)])];
      const avoid = [...new Set([...said, ...this.state.avoid])];
      if (avoid.length) args.avoid_allergens = avoid;
      if (this.state.diet && args.diet !== "jain") args.diet = this.state.diet;
      if (name !== "add_to_cart" && this.state.exclude.length) args.exclude = [...new Set([...(Array.isArray(args.exclude) ? (args.exclude as string[]) : []), ...this.state.exclude])];
    }
    if (name === "add_to_cart" && this.state.budget !== null) args.max_total = Math.min(this.state.budget, Number(args.max_total ?? Infinity));
    return Object.fromEntries(Object.entries(args).filter(([, v]) => v !== undefined && v !== null));
  }
}

/** One readable line for the trace shown in the chat. */
function summarise(name: string, { ok, data, message }: ToolOutcome): string {
  if (!ok) return message;
  switch (name) {
    case "search_restaurants": {
      const dishes = data.restaurants.reduce((n: number, r: { match_count: number }) => n + r.match_count, 0);
      if (!dishes) return data.note;
      return `${dishes} ${dishes === 1 ? "dish" : "dishes"} at ${data.restaurants.length} ${data.restaurants.length === 1 ? "restaurant" : "restaurants"}. ${data.note}`;
    }
    case "get_menu": return `${data.restaurant.name}: ${data.orderable_count} of ${data.dishes.length} dishes suit you.`;
    case "add_to_cart": case "update_cart": case "view_cart": return data.item_count ? `${data.item_count} in cart, ${rupees(data.total)}.` : "The cart is empty.";
    case "preview_order": return `${rupees(data.total)}, about ${data.eta_minutes} min. Confirmation issued, waiting for your yes.`;
    case "place_order": return data.placed ? data.message : "Not ordered yet: this one needs a second yes.";
    case "track_order": case "cancel_order": return `${data.order_id}: ${data.status.replaceAll("_", " ").toLowerCase()}.`;
    case "get_order_history": return `${data.orders.length} past ${data.orders.length === 1 ? "order" : "orders"}.`;
    default: return "Done.";
  }
}
