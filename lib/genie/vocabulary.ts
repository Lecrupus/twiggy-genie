import dishes from "@/data/dishes.json";
import restaurants from "@/data/restaurants.json";
import { words } from "../domain/catalog";

/** Every word that appears in a dish name, so "pani puri tonight mate" can be told apart from "lobster". */
const MENU_WORDS = new Set(dishes.flatMap((d) => words(d.name)));
/** "Hub", "Express", "Junction": the middle word of every restaurant name. */
export const PLACE_WORDS = [...new Set(restaurants.map((r) => words(r.name)[1]!))];

const ALSO_CALLED: Record<string, string> = {
  dosai: "dosa", idly: "idli", wada: "vada", vadai: "vada", anda: "egg", murgh: "chicken", murgi: "chicken", murg: "chicken", machli: "fish", machhi: "fish", jhinga: "prawn", shrimp: "prawn",
  chawal: "rice", alu: "aloo", potato: "aloo", daal: "dal", lentil: "dal", chana: "chole", bhatura: "bhature", gosht: "mutton", lamb: "mutton",
};
/** What to offer instead of a dish nobody here sells. */
const CLOSEST_CUISINE: [RegExp, string][] = [
  [/ice cream|cake|kheer|halwa|jalebi|kulfi|pastry|donut|waffle|pudding/, "Desserts"], [/momo|dim sum|ramen|spring roll|manchow|chowmein/, "Chinese"],
  [/kebab|kabab|tandoori|naan|roti|korma|rajma/, "North Indian"], [/samosa|kachori|sandwich|burger|frankie|chowpatty/, "Street Food"], [/uttapam|pongal|appam|vadai|filter coffee/, "South Indian"],
  [/smoothie|oat|soup|poke/, "Healthy"], [/sushi|squid|lobster|salmon|tuna/, "Seafood"],
];
export const closestCuisine = (dish: string) => CLOSEST_CUISINE.find(([re]) => re.test(dish))?.[1];

/** The menu's own spelling of a word ("biriyani" -> "biryani"), or null when no dish uses it. */
export function menuWord(raw: string): string | null {
  const word = ALSO_CALLED[raw] ?? words(raw)[0] ?? raw;
  if (MENU_WORDS.has(word)) return word;
  if (word.length < 4) return null;
  const allowed = word.length >= 8 ? 2 : 1;
  for (const known of MENU_WORDS) if (known[0] === word[0] && known.length >= 4 && distance(known, word) <= allowed) return known;
  return null;
}

function distance(a: string, b: string): number {
  if (Math.abs(a.length - b.length) > 2) return 3;
  let row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const next = [i];
    for (let j = 1; j <= b.length; j++) next[j] = Math.min(row[j]! + 1, next[j - 1]! + 1, row[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1));
    row = next;
  }
  return row[b.length]!;
}
