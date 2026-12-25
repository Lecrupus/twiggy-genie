import type { Sql } from "../db";
import { TwiggyError } from "../errors";
import { checkDish, normaliseAllergens, stricterDiet, type Block } from "./guardrails";
import { distanceKm, travelMinutes } from "./places";
import { sanitizeDescription } from "./sanitize";
import { CUISINES, type Diet, type Dish, type Eater, type Restaurant, type User } from "./types";

export const SORTS = ["rating", "price_low", "price_high", "eta", "spice_high", "spice_low"] as const;
export type SortBy = (typeof SORTS)[number];

export interface SearchFilters {
  query?: string; cuisine?: string; diet?: Diet; avoid_allergens?: string[]; exclude?: string[];
  max_price?: number; min_price?: number; min_rating?: number; max_eta_minutes?: number;
  min_spice?: number; max_spice?: number; include_closed?: boolean; sort_by?: SortBy; limit?: number;
}

/** Combines the profile with limits stated for this request. Limits only ever get tighter. */
export function eaterFor(user: Eater, extra: { diet?: Diet; avoid_allergens?: string[] } = {}): Eater {
  return {
    diet: extra.diet ? stricterDiet(user.diet, extra.diet) : user.diet,
    allergens: normaliseAllergens([...user.allergens, ...(extra.avoid_allergens ?? [])]),
  };
}

export function dishCard(dish: Dish, travel: number, blocks: Block[]) {
  return {
    id: dish.id, name: dish.name, veg_type: dish.veg_type, jain_friendly: dish.jain_friendly,
    spice_level: dish.spice_level, allergens: dish.allergens, price: dish.price, rating: dish.rating,
    prep_minutes: dish.prep_minutes, eta_minutes: dish.prep_minutes + travel,
    can_order: blocks.length === 0, blocked_reasons: blocks.map((b) => b.message),
  };
}
export type DishCard = ReturnType<typeof dishCard>;

export function restaurantCard(r: Restaurant, user: Pick<User, "lat" | "lng">) {
  const km = distanceKm(r, user);
  const { text, removed } = sanitizeDescription(r.description);
  return {
    id: r.id, name: r.name, city: r.city, cuisine: r.cuisine, rating: r.rating, price_band: r.price_band,
    is_open: r.is_open, open_hours: r.open_hours, distance_km: Math.round(km * 10) / 10,
    travel_minutes: travelMinutes(km), description: text, description_filtered: removed,
  };
}

const STOP = new Set(
  "a an the some any something anything food foods dish dishes meal item items order get me i want please for of with and in from restaurant restaurants place near good best nice tasty veg vegetarian nonveg non jain spicy mild light".split(" "),
);
/** Every search splits the same few hundred dish names again, so the results are kept. Bounded, because messages end up in here too. */
function remember<T>(read: (text: string) => T): (text: string) => T {
  const known = new Map<string, T>();
  return (text) => {
    if (!known.has(text)) { if (known.size >= 5000) known.clear(); known.set(text, read(text)); }
    return known.get(text)!;
  };
}
/** "2 Paneer Biryanis" -> ["2", "paneer", "biryani"] */
export const words = remember((text): readonly string[] =>
  text.toLowerCase().normalize("NFKC").split(/[^\p{L}\p{N}]+/u).filter(Boolean).map((w) => (w.length > 3 ? w.replace(/(?<!s)s$/, "") : w)));

/** What a dish is where its name doesn't say so: someone asking for "mutton" or "a curry" is happy with Rogan Josh. */
const ALSO_IS: Record<string, string> = {
  "rogan josh": "mutton curry", "butter chicken": "curry", "kadai paneer": "curry", "paneer butter masala": "curry", "crab masala": "curry",
  "masala dosa": "aloo", "mysore masala dosa": "aloo", "vada pav": "aloo", "chicken kathi roll": "wrap",
};
export const dishWords = remember((name): readonly string[] => [...words(name), ...words(ALSO_IS[name.toLowerCase().replace(/ \(.*/, "")] ?? "")]);
/** Does the dish have every word of the phrase? */
export const isKindOf = (name: string, phrase: string) => { const has = dishWords(name); return words(phrase).every((w) => has.includes(w)); };
const isExcluded = (name: string, exclude: string[] = []) => exclude.some((phrase) => words(phrase).length > 0 && isKindOf(name, phrase));

const searchWords = (text: string) => words(text).filter((w) => !STOP.has(w));

export function matchCuisine(input: string): string | null {
  const key = words(input).join(" ").replace(/^indo /, "");
  const alias: Record<string, string> = { sweet: "Desserts", mithai: "Desserts", chaat: "Street Food", snack: "Street Food", salad: "Healthy", fish: "Seafood" };
  return CUISINES.find((c) => words(c).join(" ") === key) ?? alias[key] ?? null;
}

const byAppeal = (a: Pick<Dish, "rating" | "prep_minutes" | "price">, b: typeof a) => b.rating - a.rating || a.prep_minutes - b.prep_minutes || a.price - b.price;

export const ORDER: Record<SortBy, (a: DishCard, b: DishCard) => number> = {
  rating: (a, b) => b.rating - a.rating, price_low: (a, b) => a.price - b.price,
  price_high: (a, b) => b.price - a.price, eta: (a, b) => a.eta_minutes - b.eta_minutes,
  spice_high: (a, b) => b.spice_level - a.spice_level, spice_low: (a, b) => a.spice_level - b.spice_level,
};

export async function search(sql: Sql, user: User, f: SearchFilters) {
  const eater = eaterFor(user, f);
  const cuisine = f.cuisine ? matchCuisine(f.cuisine) : null;
  if (f.cuisine && !cuisine)
    return { restaurants: [], hidden: noneHidden(), note: `No ${f.cuisine} restaurants. Cuisines here: ${CUISINES.join(", ")}.` };

  const restaurants = await sql.query<Restaurant>(
    `SELECT * FROM restaurants WHERE city = $1 AND rating >= $2 AND ($3::text IS NULL OR cuisine = $3) ORDER BY rating DESC, id`,
    [user.city, f.min_rating ?? 0, cuisine],
  );
  const dishes = await sql.query<Dish>("SELECT * FROM dishes WHERE restaurant_id = ANY($1::text[]) ORDER BY id", [restaurants.map((r) => r.id)]);

  // A query can name a dish ("chicken biryani") or a restaurant ("Dosa Junction 7"). Names mislead: Biryani Hub 96
  // sells seafood, so a one-word query counts as a restaurant name only when no dish matches it.
  const query = searchWords(f.query ?? "");
  const hasAll = (text: string, wanted: string[]) => { const set = words(text); return wanted.every((w) => set.includes(w)); };
  const has = (text: string) => hasAll(text, query);
  // "Prawn curry Chaat House 48" is that dish at that place, so take a full restaurant name out before matching dishes.
  const at = restaurants.find((r) => query.length > 3 && words(r.name).every((w) => query.includes(w)));
  const dishQuery = [...query];
  if (at) for (const w of words(at.name)) dishQuery.splice(dishQuery.lastIndexOf(w), 1); // once each, so "masala dosa Dosa Point 35" keeps its dosa
  const dishMatches = (d: Dish, r: Restaurant) => !query.length || (at ? at.id === r.id && isKindOf(d.name, dishQuery.join(" ")) : has(`${dishWords(d.name).join(" ")} ${r.cuisine}`));
  const anyDish = new Map(restaurants.map((r) => [r.id, r]));
  const dishHit = dishes.some((d) => dishMatches(d, anyDish.get(d.restaurant_id)!));
  const nameMatches = (r: Restaurant) => query.length > 0 && (query.length > 1 || !dishHit) && has(r.name);

  const hidden = noneHidden();
  const results = [];
  const order = ORDER[f.sort_by ?? "rating"];
  for (const r of restaurants) {
    const card = restaurantCard(r, user);
    const named = nameMatches(r);
    const matching: DishCard[] = [];
    for (const d of dishes) {
      if (d.restaurant_id !== r.id || !(named || dishMatches(d, r)) || isExcluded(d.name, f.exclude)) continue;
      if (f.min_price !== undefined && d.price < f.min_price) continue;
      if (!r.is_open) { hidden.closed++; if (!f.include_closed) continue; }
      const block = checkDish(d, r, eater, user.city).find((b) => b.code !== "RESTAURANT_CLOSED");
      if (block?.code === "ALLERGEN") { hidden.allergen++; continue; }
      if (block) { hidden.diet++; continue; }
      if (f.max_price !== undefined && d.price > f.max_price) { hidden.over_price++; continue; }
      if (f.max_eta_minutes !== undefined && d.prep_minutes + card.travel_minutes > f.max_eta_minutes) { hidden.too_slow++; continue; }
      if (d.spice_level < (f.min_spice ?? 0) || d.spice_level > (f.max_spice ?? 5)) { hidden.spice++; continue; }
      matching.push(dishCard(d, card.travel_minutes, checkDish(d, r, eater, user.city)));
    }
    if (!matching.length) continue;
    matching.sort((a, b) => order(a, b) || byAppeal(a, b));
    results.push({ ...card, match_count: matching.length, matching_dishes: matching.slice(0, 4) });
  }
  results.sort((a, b) => Number(b.is_open) - Number(a.is_open) || order(a.matching_dishes[0]!, b.matching_dishes[0]!) || b.rating - a.rating);
  let note = explain(results.length, hidden);
  // Mutton biryani is sold by "Biryani" places, not "North Indian" ones. A caller who guessed the cuisine wrong should hear that, not that it doesn't exist.
  if (!results.length && cuisine && query.length && !Object.values(hidden).some(Boolean)) {
    const other = await search(sql, user, { ...f, cuisine: undefined });
    if (other.restaurants.length) note = `No ${cuisine} restaurant has it, but these do: ${[...new Set(other.restaurants.map((r) => r.cuisine))].join(", ")}. Search again without cuisine.`;
  }
  return { restaurants: results.slice(0, f.limit ?? 5), hidden, note };
}

/** Counts of dishes that matched the request but were left out, so the agent can say why honestly. */
const noneHidden = () => ({ allergen: 0, diet: 0, closed: 0, over_price: 0, too_slow: 0, spice: 0 });

function explain(found: number, h: ReturnType<typeof noneHidden>): string {
  const why = [
    h.allergen && `${h.allergen} contain an allergen to avoid`, h.diet && `${h.diet} don't fit the diet`,
    h.over_price && `${h.over_price} cost too much`, h.too_slow && `${h.too_slow} would arrive too late`,
    h.closed && `${h.closed} are from closed restaurants`, h.spice && `${h.spice} are spicier or milder than asked`,
  ].filter(Boolean).join(", ");
  if (found) return why ? `Left out: ${why}.` : "Nothing was left out.";
  return why ? `Nothing fits. Matching dishes were left out: ${why}.` : "Nothing on any menu in this city matches.";
}

export async function getRestaurant(sql: Sql, id: string): Promise<Restaurant> {
  const [r] = await sql.query<Restaurant>("SELECT * FROM restaurants WHERE id = $1", [id.trim().toUpperCase()]);
  if (!r) throw new TwiggyError("NOT_FOUND", `There is no restaurant with id "${id}".`, "Use an id from search_restaurants, such as R001.");
  return r;
}

export async function getDish(sql: Sql, id: string): Promise<{ dish: Dish; restaurant: Restaurant }> {
  const [dish] = await sql.query<Dish>("SELECT * FROM dishes WHERE id = $1", [id.trim().toUpperCase()]);
  if (!dish) throw new TwiggyError("NOT_FOUND", `There is no dish with id "${id}".`, "Use a dish id from search_restaurants or get_menu, such as D0001.");
  return { dish, restaurant: await getRestaurant(sql, dish.restaurant_id) };
}

export async function getMenu(sql: Sql, user: User, restaurantId: string, f: { avoid_allergens?: string[]; diet?: Diet; exclude?: string[]; only_orderable?: boolean } = {}) {
  const r = await getRestaurant(sql, restaurantId);
  const dishes = await sql.query<Dish>("SELECT * FROM dishes WHERE restaurant_id = $1 ORDER BY id", [r.id]);
  const eater = eaterFor(user, f);
  const card = restaurantCard(r, user);
  const cards = dishes.filter((d) => !isExcluded(d.name, f.exclude)).sort(byAppeal).map((d) => dishCard(d, card.travel_minutes, checkDish(d, r, eater, user.city)));
  const orderable = cards.filter((d) => d.can_order);
  return {
    restaurant: card,
    dishes: f.only_orderable ? orderable : [...orderable, ...cards.filter((d) => !d.can_order)],
    orderable_count: orderable.length,
  };
}
