import type { CartView } from "../domain/cart";
import type { DishCard, restaurantCard } from "../domain/catalog";
import type { OrderView, previewOrder } from "../domain/orders";
import type { Diet } from "../domain/types";

export type Preview = Awaited<ReturnType<typeof previewOrder>>;
export type FoundRestaurant = ReturnType<typeof restaurantCard> & { match_count: number; matching_dishes: DishCard[] };
export interface Option { dish_id: string; name: string; price: number; eta_minutes: number; spice_level: number; veg_type: DishCard["veg_type"]; allergens: string[]; restaurant_id: string; restaurant: string; quantity: number; /** From another restaurant than the open cart, and the person was told so. */ replaces?: boolean; /** The cart line this was offered in place of. */ instead?: string }

/** A question Genie asked about an edit, so the next message can answer it. */
export type Question =
  | { kind: "which"; text: string; dish_ids: string[] } // "Which one: the dosa or the vada?" `text` is the edit that is waiting
  | { kind: "raise"; to: number; dish_id: string; quantity: number } // "That's over your limit. Shall I raise it?"
  | { kind: "cheaper" }
  | { kind: "avoid"; allergens: string[]; food: string } // "Should I keep peanut out of your food?"
  | { kind: "model" }; // the model asked something of its own, so a yes is an answer to that and not to an order

/** What the person was last looking for, so "under 200 then" or "something else" still has a subject. */
export interface Topic { query?: string; cuisine?: string; min_spice?: number; max_spice?: number }
export type EngineName = "llm" | "rules";

/** What the browser receives while Genie works. The same objects are stored with the message. */
export type GenieEvent =
  | { type: "text"; delta: string }
  | { type: "tool_start"; id: number; name: string; args: Record<string, unknown> }
  | { type: "tool_end"; id: number; name: string; ok: boolean; ms: number; summary: string; result: unknown }
  | { type: "options"; options: Option[] }
  | { type: "preview"; preview: Preview; again: string[] }
  | { type: "order"; order: OrderView }
  | { type: "cart"; cart: CartView }
  | { type: "error"; message: string }
  | { type: "done"; engine: EngineName; model: string | null; /** The model was meant to answer but couldn't, so the rules did. */ fell_back: boolean; tool_calls: number; ms: number; input_tokens: number; output_tokens: number };

export interface GenieState {
  turn: number;
  hinglish: boolean;
  /** Limits the user stated in this chat. Diet and allergens last until a new chat, budget and time until the order is placed. */
  avoid: string[];
  /** Dishes they don't feel like. Taste, not safety: naming the dish again lifts it, and so does the next order. */
  exclude: string[];
  diet: Diet | null;
  budget: number | null;
  maxEta: number | null;
  /** A preview waiting for a yes. The model never sees this id. */
  pending: { id: string; turn: number } | null;
  options: Option[];
  /** Genie's last message was a clarifying question. */
  asked: boolean;
  /** The dish waiting on "shall I replace your cart?" */
  replaceWith: { dish_id: string; quantity: number } | null;
  question: Question | null;
  topic: Topic | null;
  /** The cart line touched last: what "it" means in "make it two". */
  focus: string | null;
  /** Dishes already put forward, so "something else" is something new. */
  seen: string[];
}
export const newState = (): GenieState => ({ turn: 0, hinglish: false, avoid: [], exclude: [], diet: null, budget: null, maxEta: null, pending: null, options: [], asked: false, replaceWith: null, question: null, topic: null, focus: null, seen: [] });
