import type { User } from "../domain/types";
import { isKindOf, ORDER, words, type DishCard, type SortBy } from "../domain/catalog";
import type { CartView } from "../domain/cart";
import type { ToolSession } from "./session";
import type { FoundRestaurant, GenieEvent, GenieState, Option } from "./types";
import type { Understood } from "./understand";

/** What the planner's two halves share: rules.ts finds food, edits.ts changes what is already in the cart. */
export interface Turn {
  u: Understood; user: User; state: GenieState; tools: ToolSession; cart: CartView; emit: (e: GenieEvent) => void; menus: Map<string, DishCard[]>;
  /** The cart line this is about, when an earlier question or a new limit already settled it. */
  only?: string;
  /** "Start over with dal makhani": the new order takes the place of the cart. */
  replace?: boolean;
}
export type Say = (english: string, hinglish: string) => string;
export interface Search { restaurants: FoundRestaurant[]; hidden: Record<"allergen" | "diet" | "closed" | "over_price" | "too_slow" | "spice", number>; note: string }

export const baseName = (name: string) => name.replace(/ \((Combo|Large|Regular|Special)\)$/, "");
export const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
export const listItems = (cart: CartView) => cart.items.map((i) => `${i.quantity} ${i.name}`).join(", ");
export const listOptions = (options: Option[]) => options.map((o) => o.name).join(", ");

/** Words the person didn't say: "masala dosa" should find Masala Dosa (Large) before Mysore Masala Dosa, unless they asked for a size. */
export const surplus = (name: string, query: string, size: Understood["size"] = null, veg = false) =>
  (query ? (words(query).length > 1 ? 1 : 0.2) * (words(baseName(name)).length - words(query).length) + (name.endsWith(")") ? 0.2 : 0) : 0) - (size && name.endsWith(`(${size})`) ? 3 : 0) - (veg && /\bveg\b/i.test(name) ? 2 : 0);

export const toOption = (r: Pick<FoundRestaurant, "id" | "name">, d: DishCard, quantity: number): Option => ({
  dish_id: d.id, name: d.name, price: d.price, eta_minutes: d.eta_minutes, spice_level: d.spice_level, veg_type: d.veg_type, allergens: d.allergens, restaurant_id: r.id, restaurant: r.name, quantity,
});

/** Is a dish really cheaper, milder or hotter than the one it would replace? */
export const improves = (compare: Understood["compare"], d: Pick<DishCard, "price" | "spice_level">, than: Pick<DishCard, "price" | "spice_level">) =>
  compare === "cheaper" ? d.price < than.price : compare === "milder" ? d.spice_level < than.spice_level : compare === "hotter" ? d.spice_level > than.spice_level : true;

/** Highest rated first unless asked otherwise, but the dish that was named beats a longer name, and the usual budget beats going over it. */
export function rank(restaurants: FoundRestaurant[], query: string, budget: number | null, quantity: number, sort: SortBy | null = null, size: Understood["size"] = null, veg = false): Option[] {
  const cost = (d: DishCard) => (budget !== null && d.price * quantity > budget ? 1 : 0);
  const asked = (a: DishCard, b: DishCard) => (sort && sort !== "rating" ? ORDER[sort](a, b) : 0);
  const score = (r: FoundRestaurant, d: DishCard) => d.rating * 2 + r.rating - surplus(d.name, query, size, veg);
  return restaurants.flatMap((r) => r.matching_dishes.map((d) => ({ r, d })))
    .sort((a, b) => asked(a.d, b.d) || cost(a.d) - cost(b.d) || score(b.r, b.d) - score(a.r, a.d) || a.d.eta_minutes - b.d.eta_minutes)
    .map(({ r, d }) => toOption(r, d, quantity));
}

/** One of each dish, leaving out names in `seen`. */
export function distinct(options: Option[], seen: Iterable<string> = []): Option[] {
  const names = new Set([...seen].map(baseName));
  return options.filter((o) => !names.has(baseName(o.name)) && names.add(baseName(o.name)));
}

/** Shows state.options and asks. If choosing one would empty the cart, that is said here, so the choice is also the consent. */
export function offerOptions({ state, cart, emit }: Turn, say: Say, lead?: string): string {
  state.options = state.options.map((o) => ({ ...o, replaces: Boolean(cart.restaurant && cart.restaurant.id !== o.restaurant_id) }));
  emit({ type: "options", options: state.options });
  const switches = state.options.some((o) => o.replaces);
  return `${lead ?? say("These are safe for you and come closest.", "Yeh safe hain aur sabse kareeb hain.")} ${switches ? say("Some are from other restaurants, so choosing one of those replaces your cart. ", "Doosre restaurant wala lene par cart badal jayega. ") : ""}${say("Want one of them?", "Inme se koi chahiye?")}`;
}

/** The dishes of a restaurant this person can have, read once per turn. */
export async function menuOf({ tools, u, menus }: Turn, restaurantId: string): Promise<DishCard[]> {
  if (!menus.has(restaurantId)) {
    const { ok, data } = await tools.call<{ dishes: DishCard[] }>("get_menu", { restaurant_id: restaurantId, only_orderable: true, diet: u.diet ?? undefined });
    menus.set(restaurantId, ok ? data.dishes : []);
  }
  return menus.get(restaurantId)!;
}
export async function onMenu(turn: Turn, restaurantId: string, query: string, veg = false): Promise<DishCard | null> {
  const hits = (await menuOf(turn, restaurantId)).filter((d) => isKindOf(d.name, query) && (!veg || d.veg_type === "veg"));
  return hits.sort((a, b) => surplus(a.name, query, turn.u.size, veg) - surplus(b.name, query, turn.u.size, veg))[0] ?? null;
}
