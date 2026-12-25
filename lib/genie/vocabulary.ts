import dishes from "@/data/dishes.json";
import restaurants from "@/data/restaurants.json";
import { dishWords, words } from "../domain/catalog";

/** The 40-odd dishes all menus are made of, without their sizes. */
export const DISH_NAMES = [...new Set(dishes.map((d) => d.name.replace(/ \(.*/, "")))];
const DISHES = DISH_NAMES.map(dishWords);
/** Every word that appears in a dish name, so "pani puri tonight mate" can be told apart from "lobster". */
const MENU_WORDS = new Set(dishes.flatMap((d) => dishWords(d.name)));
/** "Hub", "Express", "Junction": the middle word of every restaurant name. */
export const PLACE_WORDS = [...new Set(restaurants.map((r) => words(r.name)[1]!))];
/** Is there a dish that is all of these words? True for "chicken biryani", false for "chicken dosa". */
export const isDish = (query: string) => DISHES.some((d) => words(query).every((w) => d.includes(w)));

const ALSO_CALLED: Record<string, string> = {
  dosai: "dosa", idly: "idli", wada: "vada", vadai: "vada", anda: "egg", murgh: "chicken", murgi: "chicken", murg: "chicken", machli: "fish", machhi: "fish", jhinga: "prawn", shrimp: "prawn",
  chawal: "rice", alu: "aloo", potato: "aloo", daal: "dal", lentil: "dal", chana: "chole", chickpea: "chole", bhatura: "bhature", gosht: "mutton", lamb: "mutton",
  chowmein: "noodles", chowmin: "noodles", szechuan: "schezwan", sichuan: "schezwan", gravy: "curry", sabzi: "curry", parotta: "paratha", parantha: "paratha", prantha: "paratha", frankie: "wrap",
};
/** What to offer instead of a dish nobody here sells. */
const CLOSEST_CUISINE: [RegExp, string][] = [
  [/ice cream|cake|kheer|halwa|jalebi|kulfi|pastry|donut|waffle|pudding/, "Desserts"], [/momo|dim sum|ramen|spring roll|manchow|chowmein/, "Chinese"],
  [/kebab|kabab|tandoori|naan|roti|korma|rajma/, "North Indian"], [/samosa|kachori|sandwich|burger|frankie|chowpatty/, "Street Food"], [/uttapam|pongal|appam|vadai|filter coffee/, "South Indian"],
  [/smoothie|\boat|soup|\bpoke/, "Healthy"], [/sushi|squid|lobster|salmon|\btuna/, "Seafood"],
];
export const closestCuisine = (dish: string) => CLOSEST_CUISINE.find(([re]) => re.test(dish))?.[1];
const OTHER_FOOD = /^(cokes?|cola|pepsi|sprite|fanta|soda|drinks?|beer|wine|juice|water|chai|tea|coffee|lassi|chaas|buttermilk|shakes?|milkshake|raita|papad|pickle|achar|fries|chips|bread|pizzas?|pasta|nuggets|wings|steak|satay|tacos?|burritos?|lasagn[ae]|risotto|hot ?dogs?|noodle soup|poha|pakoras?|pakodas?|bhajiya|tikki|shawarma|biscuits?|cookies?|chocolates?|sauce|chutney|curd|yogh?urt)$/;
/** Food that people do order, but no menu here has: "and a coke" is a wish, "and nice" isn't. */
export const isOtherFood = (word: string) => OTHER_FOOD.test(word) || (closestCuisine(word) !== undefined && !ALSO_CALLED[word]);

/** How a word sounds, so that "panneer", "jamoon" and "dhosa" meet the menu's spelling. */
const sound = (word: string) => word.replace(/ph/g, "f").replace(/([bcdgjkt])h/g, "$1").replace(/ck/g, "k").replace(/w/g, "v").replace(/ee|ie|y/g, "i").replace(/oo|ou/g, "u").replace(/(.)\1+/g, "$1");
const SOUNDS = new Map([...MENU_WORDS].map((w) => [sound(w), w]));

const cache = new Map<string, string | null>();
/** The menu's own spelling of a word ("biriyani" -> "biryani", "panipuri" -> "pani puri"), or null when no dish uses it. */
export function menuWord(raw: string): string | null {
  if (cache.size > 5000) cache.clear();
  if (!cache.has(raw)) cache.set(raw, findMenuWord(raw));
  return cache.get(raw)!;
}
function findMenuWord(raw: string): string | null {
  const plain = words(raw)[0] ?? raw;
  const word = words(ALSO_CALLED[raw] ?? ALSO_CALLED[plain] ?? plain)[0]!;
  if (MENU_WORDS.has(word)) return word;
  if (word.length < 4 || isOtherFood(raw)) return null;
  const heard = sound(word);
  if (heard.length >= 3 && SOUNDS.has(heard)) return SOUNDS.get(heard)!;
  const allowed = word.length >= 8 ? 2 : word.length >= 5 ? 1 : 0; // short words are too close to each other: "call" isn't "chaat"
  for (const [known, spelling] of SOUNDS) if (allowed && spelling.length >= 4 && spelling[0] === word[0] && Math.min(distance(spelling, word), known.length >= 5 ? distance(known, heard) : 3) <= allowed) return spelling;
  for (let i = 3; i <= word.length - 3; i++) {
    const pair = `${word.slice(0, i)} ${word.slice(i)}`;
    if (pair.split(" ").every((w) => MENU_WORDS.has(w)) && isDish(pair)) return pair;
  }
  return null;
}

/** Edits between two words. Two swapped letters ("noodels") count as one slip. */
function distance(a: string, b: string): number {
  if (Math.abs(a.length - b.length) > 2) return 3;
  const d = Array.from({ length: a.length + 1 }, (_, i) => Array.from({ length: b.length + 1 }, (_, j) => (i ? (j ? 0 : i) : j)));
  for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++) {
    d[i]![j] = Math.min(d[i - 1]![j]! + 1, d[i]![j - 1]! + 1, d[i - 1]![j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1));
    if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d[i]![j] = Math.min(d[i]![j]!, d[i - 2]![j - 2]! + 1);
  }
  return d[a.length]![b.length]!;
}
