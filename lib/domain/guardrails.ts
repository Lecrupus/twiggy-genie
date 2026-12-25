import type { Dish, Diet, Eater, Restaurant } from "./types";
import { ALLERGENS } from "./types";
import { rupees } from "./money";

/**
 * The only place that decides whether a dish may go to a person. Search, menu, add_to_cart,
 * preview_order and place_order all call checkDish, so there is no path around it.
 */
export interface Block {
  code: "ALLERGEN" | "DIET" | "RESTAURANT_CLOSED" | "OUT_OF_AREA";
  message: string;
}

const ALIASES: Record<string, string[]> = {
  dairy: ["dairy", "milk", "lactose", "lactose intolerant", "cheese", "paneer", "butter", "ghee", "cream", "malai", "curd", "yogurt", "yoghurt", "dahi", "whey", "casein", "doodh", "dudh"],
  gluten: ["gluten", "wheat", "celiac", "coeliac", "maida", "atta", "semolina", "suji", "rava", "barley", "rye", "gehu", "gehun"],
  soy: ["soy", "soya", "soybean", "soy sauce", "soya sauce", "tofu"],
  peanut: ["peanut", "groundnut", "moongfali", "mungfali"],
  tree_nut: ["tree nut", "treenut", "almond", "cashew", "walnut", "pistachio", "hazelnut", "pecan", "macadamia", "kaju", "kaaju", "badam", "badaam", "pista"],
  egg: ["egg", "anda", "ande", "anday"],
  shellfish: ["shellfish", "prawn", "shrimp", "crab", "lobster", "crustacean", "mollusc", "squid", "clam", "oyster", "mussel", "jhinga", "jheenga", "jhinge"],
};

/**
 * Maps free text ("Peanuts", "lactose intolerant", "nuts and soy") to dataset labels. "nuts" is ambiguous, so it means both.
 * Anything the dataset doesn't label (sesame, fish) is kept as is and handled by unverifiable().
 */
export function normaliseAllergens(input: readonly string[]): string[] {
  const out = new Set<string>();
  for (const raw of input.flatMap((text) => text.toLowerCase().replace(/[_-]+/g, " ").split(/[,;/&()]|\band\b|\bor\b/))) {
    const word = raw.replace(/\b(allergy|allergic|allergies|allergens?|intolerant|intolerance|sensitive|sensitivity|disease|severe|mild|free|products?|all|any|to)\b/g, "").replace(/\s+/g, " ").trim();
    if (!word || word === "none" || word === "no") continue;
    const single = word.replace(/s$/, "");
    if (single === "nut") { out.add("peanut").add("tree_nut"); continue; }
    if (single === "seafood") { out.add("shellfish").add("fish"); continue; }
    const label = Object.keys(ALIASES).find((k) => ALIASES[k]!.some((alias) => alias === word || alias === single));
    out.add(label ?? single);
  }
  return [...out];
}

export function normaliseDiet(input: string): Diet | null {
  const word = input.toLowerCase().replace(/[\s_-]+/g, "");
  if (["veg", "vegetarian", "pureveg"].includes(word)) return "veg";
  if (word === "jain") return "jain";
  if (["eggetarian", "egg", "eggitarian"].includes(word)) return "eggetarian";
  if (["nonveg", "nonvegetarian", "any", "all"].includes(word)) return "nonveg";
  return null;
}

const STRICTNESS: Record<Diet, number> = { nonveg: 0, eggetarian: 1, veg: 2, jain: 3 };
/** A request may make the diet stricter for one order, never looser. */
export const stricterDiet = (a: Diet, b: Diet): Diet => (STRICTNESS[a] >= STRICTNESS[b] ? a : b);

/** Ingredients that are certain from the name alone, in case a label is ever missing. */
const IMPLIED: [RegExp, string][] = [
  [/\bpaneer\b|\bbutter\b/i, "dairy"], [/\bpeanut\b/i, "peanut"], [/\begg\b/i, "egg"], [/\bprawn\b|\bcrab\b/i, "shellfish"],
];
export const dishAllergens = (dish: Pick<Dish, "name" | "allergens">) => [
  ...new Set([...dish.allergens, ...IMPLIED.filter(([re]) => re.test(dish.name)).map(([, a]) => a)]),
];

export const isTracked = (allergen: string) => (ALLERGENS as readonly string[]).includes(allergen);
/** Allergens we were told about but have no label for. The order can go ahead only after an extra yes. */
export const unverifiable = (eater: Eater) => eater.allergens.filter((a) => !isTracked(a));

export const label = (allergen: string) => allergen.replace("_", " ");

export function checkEater(dish: Dish, eater: Eater): Block[] {
  const blocks: Block[] = [];
  const contains = dishAllergens(dish);
  const hits = eater.allergens.filter((a) =>
    isTracked(a) ? contains.includes(a) : dish.name.toLowerCase().includes(a),
  );
  if (hits.length) blocks.push({ code: "ALLERGEN", message: `${dish.name} contains ${hits.map(label).join(" and ")}, which is on the allergy list.` });

  if (dish.veg_type === "nonveg" && eater.diet !== "nonveg")
    blocks.push({ code: "DIET", message: `${dish.name} is non-vegetarian, but the diet is ${eater.diet}.` });
  else if (dish.veg_type === "egg" && (eater.diet === "veg" || eater.diet === "jain"))
    blocks.push({ code: "DIET", message: `${dish.name} contains egg, but the diet is ${eater.diet}.` });
  else if (eater.diet === "jain" && !dish.jain_friendly)
    blocks.push({ code: "DIET", message: `${dish.name} is not Jain-friendly.` });
  return blocks;
}

export function checkRestaurant(restaurant: Restaurant, city: string): Block[] {
  const blocks: Block[] = [];
  if (!restaurant.is_open) blocks.push({ code: "RESTAURANT_CLOSED", message: `${restaurant.name} is closed and can't take orders.` });
  if (restaurant.city !== city) blocks.push({ code: "OUT_OF_AREA", message: `${restaurant.name} is in ${restaurant.city}, but the delivery address is in ${city}.` });
  return blocks;
}

export const checkDish = (dish: Dish, restaurant: Restaurant, eater: Eater, city: string) => [
  ...checkEater(dish, eater), ...checkRestaurant(restaurant, city),
];

/** Above this, or above the user's own budget, one yes is not enough. */
export const HIGH_VALUE_LIMIT = 2000;
export function secondConfirmationReasons(total: number, budget: number | null, unverified: string[]): string[] {
  const reasons: string[] = [];
  if (total > HIGH_VALUE_LIMIT) reasons.push(`The total of ${rupees(total)} is above ${rupees(HIGH_VALUE_LIMIT)}.`);
  if (budget !== null && total > budget) reasons.push(`The total of ${rupees(total)} is ${rupees(total - budget)} over the usual budget of ${rupees(budget)}.`);
  if (unverified.length) reasons.push(`Menus don't label ${unverified.map(label).join(", ")}, so this order can't be checked for it.`);
  return reasons;
}
