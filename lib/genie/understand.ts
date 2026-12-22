import { normaliseAllergens } from "../domain/guardrails";
import { matchCuisine, words } from "../domain/catalog";
import type { Diet } from "../domain/types";

/**
 * Reads the limits and intent out of one message with plain rules, in English and Hinglish.
 * Both engines use it: limits found here are enforced in code whatever the model does with them.
 */
export interface Want { query: string; quantity: number | null }
export interface Understood {
  text: string;
  hinglish: boolean;
  budget: number | null;
  maxEta: number | null;
  avoid: string[];
  diet: Diet | null;
  /** True for "I'm vegetarian" (holds for the whole chat), false for "a veg biryani" (this dish only). */
  dietIsPersonal: boolean;
  spice: "hot" | "mild" | null;
  compare: "milder" | "hotter" | "cheaper" | "faster" | null;
  light: boolean;
  cuisine: string | null;
  restaurant: string | null;
  wants: Want[];
  quantity: number | null;
  people: number | null;
  consent: "yes" | "no" | null;
  action: Action;
  /** For swap and remove: words that name the item already in the cart. */
  target: string | null;
  pick: number | null;
}
export type Action = "order" | "add" | "swap" | "remove" | "quantity" | "more" | "view_cart" | "clear" | "track" | "cancel" | "usual" | "greet" | "help" | "thanks";

const NUMBERS: Record<string, number> = {
  one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, dozen: 12, couple: 2,
  ek: 1, teen: 3, char: 4, chaar: 4, paanch: 5, panch: 5, chhe: 6, saat: 7, aath: 8, nau: 9, das: 10,
};
const NUM = `\\d{1,2}|${Object.keys(NUMBERS).join("|")}`;
const toNumber = (s: string | undefined) => (s === undefined ? null : NUMBERS[s] ?? Number(s));

const HINGLISH = new Set("kuch kuchh mujhe mujhko chahiye chaiye bhai yaar khana khaana karo kardo krdo hai nahi nahin mat aur andar jaldi teekha tikha teekhi accha acha achha mangwa mangwao mangao dena haan theek thik wala wali kya bina thoda zyada jyada meetha mithai halka khila khilao bhejo bhook lagi mera meri kahan kidhar sasta logon liye hata hatao badal wahi phir pehla dusra doosra rupaye tak kam ke".split(" "));

const YES = new Set("yes yep yeah yup y ok okay sure confirm confirmed confirming go ahead place it the my this that order now please pls do haan han haa ji theek thik hai h kar kardo krdo karo mangwa mangwao bilkul perfect great sounds looks good fine done chalo lets let's correct right absolutely definitely".split(" "));
const STRONG_YES = new Set("yes yep yeah yup y ok okay sure confirm confirmed haan han haa bilkul kardo krdo mangwa mangwao absolutely definitely ahead place".split(" "));
const NO = /^(no|nope|nah|nahi|nahin|don'?t|do not|stop|wait|not now|not yet|cancel|mat|ruko|hold on)\b/;

/** A message is a yes only when every word in it belongs to a yes. "Yes but make it two" is an edit. */
export function readConsent(text: string): "yes" | "no" | null {
  if (/^\s*(👍|✅|🙏)+\s*$/u.test(text)) return "yes";
  const tokens = text.toLowerCase().replace(/[^\p{L}\p{N}'\s]/gu, " ").split(/\s+/).filter(Boolean);
  if (tokens.length && tokens.length <= 8 && !text.includes("?") && tokens.every((t) => YES.has(t)) && (tokens.some((t) => STRONG_YES.has(t)) || /\bkar do\b/.test(tokens.join(" ")))) return "yes";
  return NO.test(tokens.join(" ")) && tokens.length <= 6 ? "no" : null;
}

const NEGATORS = new Set("no without avoid avoiding allergic allergy allergies bina skip not".split(" "));
const CONNECTORS = new Set("to and or any of the with , aur ya have has containing nor".split(" "));
const ALLERGY_AFTER = new Set("free allergy allergic nahi nahin mat allergies".split(" "));
const UNLABELLED = new Set("sesame mustard fish mushroom mushrooms coconut corn lupin celery".split(" "));

function readAvoid(text: string): string[] {
  const tokens = text.toLowerCase().replace(/[-_/&]/g, " ").replace(/,/g, " , ").split(/[^\p{L}\p{N},']+/u).filter(Boolean);
  const isAllergen = (t: string) => UNLABELLED.has(t) || normaliseAllergens([t]).some((a) => a === "peanut" || a !== t.replace(/s$/, "")) || ["dairy", "gluten", "soy", "egg", "eggs", "shellfish"].includes(t);
  const found: string[] = [];
  let negated = false;
  tokens.forEach((t, i) => {
    const pair = `${t} ${tokens[i + 1] ?? ""}`;
    const word = /^tree nuts?$/.test(pair) ? "tree nut" : t;
    if (NEGATORS.has(t) || /^(can'?t|cannot)$/.test(t)) negated = true;
    else if (tokens[i - 1] === "tree" && /^nuts?$/.test(t)) return; // second half of "tree nuts"
    else if (word === "tree nut" || isAllergen(t)) {
      const next = tokens.slice(i + 1, i + 4);
      if (negated || ALLERGY_AFTER.has(next[0] ?? "") || (next[0] === "se" && next[1] === "allergy") || (next[0] === "ke" && next[1] === "bina")) found.push(word);
    } else if (!CONNECTORS.has(t) && t !== "eat") negated = false;
  });
  if (/\bvegan\b/i.test(text)) found.push("dairy", "egg");
  return normaliseAllergens(found);
}

function readDiet(text: string): Diet | null {
  if (/\bjain\b/.test(text) || /\bno (onions?|garlic)\b.*\b(garlic|onions?)\b/.test(text)) return "jain";
  if (/\beggetarian\b/.test(text)) return "eggetarian";
  const rest = text.replace(/\bnon[\s-]?veg(etarian)?\b/g, "");
  return /\b(veg|vegetarian|vegan|shakahari|no (meat|chicken|non[\s-]?veg))\b/.test(rest) ? "veg" : null;
}

/** Words that carry no food meaning. Whatever is left over is what the person wants to eat. */
const FILLER = new Set(
  `a an the i i'm im me my we us our you your it its this that these those they them their am is are be was do does did can could would will should shall may
  want wanna need like love have has get give order ordering buy send bring find show suggest recommend looking craving crave feel feeling hungry eat eating please pls plz thanks thank hi hello hey hii namaste
  some something anything whatever everything nice good great best tasty yummy delicious nicest random surprise food foods dish dishes meal meals item items thing things option options stuff plate plates portion portions serving packet
  for from of to in on at with and or but so if then by as about around near nearby under below less than within over above more most only just also too another extra add plus maybe not no without
  lunch dinner breakfast brunch snack tonight today now later evening morning night office home party family friends friend people person guests
  veg vegetarian vegan non nonveg jain eggetarian pure free allergic allergy allergies avoid budget price cheap cheaper cheapest sasta fast faster fastest quick quickly asap soon arrive arrives arriving delivered delivery minutes minute mins min hour half max maximum upto rupees rupee rs inr
  spicy spice hot fiery mild milder light lite healthy teekha tikha teekhi chatpata masaledar halka less very super extra bit little really
  make change swap replace remove delete instead cart quantity x two one three four five six seven eight nine ten dozen couple first second third
  kuch kuchh mujhe mujhko chahiye chaiye bhai yaar khana khaana karo kar kardo krdo hai nahi nahin mat aur ke ka ki ko se andar jaldi accha acha achha mangwa mangwao mangao dena de do dijiye haan theek thik wala wali kya ek bina thoda zyada jyada kam khila khilao bhejo bhook lagi mera meri logon liye hata hatao badal badlo tak rupaye teen char chaar paanch panch das
  what what's whats which when where how much there here all up out off let lets let's go okay ok yes yeah don't dont one's i'd id i'll ill`.split(/\s+/),
);

function readWants(text: string): Want[] {
  const wants: Want[] = [];
  for (const part of text.split(/\s*(?:,|\band\b|\baur\b|\bplus\b|&|\bwith\b|\balong with\b)\s*/)) {
    const query = part.split(/[^\p{L}\p{N}']+/u).filter((w) => w && !FILLER.has(w) && !/^\d+$/.test(w)).join(" ");
    if (!query) continue;
    const q = new RegExp(`\\b(${NUM})\\b(?!\\s*(?:%|people|persons?))`).exec(part) ?? (/\bdo\s+(?:plates?\s+)?\p{L}{4,}/u.test(part) ? ["", "2"] : null);
    wants.push({ query: words(query).join(" "), quantity: toNumber(q?.[1]) });
  }
  return wants;
}

const CUISINE_PHRASES: [RegExp, string][] = [
  [/\bsouth indian\b/g, "South Indian"], [/\bnorth indian\b|\bpunjabi\b/g, "North Indian"], [/\b(indo[\s-]?)?chinese\b/g, "Chinese"],
  [/\bstreet food\b|\bchaats?\b|\bsnacks?\b/g, "Street Food"], [/\bsea[\s-]?food\b/g, "Seafood"],
  [/\bdesserts?\b|\bsweets?\b|\bsweet dish\b|\bmeetha\b|\bmithai\b/g, "Desserts"], [/\bhealthy\b|\bdiet food\b/g, "Healthy"],
];
/** "Sprouts chaat" is a dish, plain "chaat" is a cuisine. */
const SPECIFIC = /\bsprouts?\s+chaat\b/;

export function understand(message: string): Understood {
  const text = message.trim();
  let t = ` ${text.toLowerCase().normalize("NFKC").replace(/[’`]/g, "'").replace(/\s+/g, " ")} `;
  const all = t;
  const take = (re: RegExp) => { const m = re.exec(t); if (m) t = t.replace(m[0], " "); return m; };

  // Time first, so "under 30 minutes" isn't read as ₹30.
  const time = take(/\b(?:in|within|under|by|less than|max|arrives? in)?\s*(\d{1,3})\s*(?:-\s*)?(?:minutes?|mins?|minat)\b(?:\s*(?:mein|me|ke andar))?/);
  const half = time ? null : take(/\b(?:in |within |under )?(?:half an hour|half hour|aadhe ghante(?: mein| me)?)\b/);
  const money = take(/(?:under|below|less than|within|max(?:imum)?|up ?to|budget(?: of| is)?|not more than|at most|not over|<)\s*(?:₹|rs\.?|inr)?\s*(\d{2,5})\b(?:\s*(?:rupees|rs|bucks|rupaye|\/-))?/)
    ?? take(/(?:₹|\brs\.?\s*|\binr\s*)(\d{2,5})\b(?:\s*(?:ke andar|se kam|tak|max|or less))?/)
    ?? take(/\b(\d{2,5})\s*(?:rupees|rs|rupaye|bucks|\/-)?\s*(?:ke andar|se kam|tak|max|or less|rupees|rs|rupaye|bucks)\b/);
  const people = take(new RegExp(`\\bfor (?:the )?(${NUM})(?: of us| people| persons?| guests)?\\b`)) ?? take(new RegExp(`\\b(${NUM}|do) (?:logon|log) (?:ke liye|ko)\\b`));

  // "from Spice House 7": keep the original capitals out of it, a restaurant is any name after "from" or "at".
  const place = /\b(?:from|at)\s+((?:the\s+)?[a-z][a-z' ]*?(?:\s\d{1,3})?)(?=\s*(?:[,.!?]|$|\bwhatever\b|\bwhich\b|\bplease\b|\bunder\b|\bfor\b|\bwith\b))/.exec(t);
  let restaurant: string | null = place?.[1]?.replace(/^the /, "").trim() ?? null;
  if (restaurant && words(restaurant).every((w) => FILLER.has(w))) restaurant = null;
  const named = restaurant ? null : /\b((?:[a-z]+ ){1,2}\d{1,3})\b(?=\s*(?:menu|ka|ki|se|$|[,.!?]))/.exec(t);
  if (named && /\b(hub|house|express|point|corner|junction|kitchen|darbar|co|cafe)\b/.test(named[1]!)) restaurant = named[1]!.trim();
  if (restaurant) t = t.replace(restaurant, " ");

  const avoid = readAvoid(all);
  const diet = readDiet(all);
  const has = (re: RegExp) => re.test(all);

  const compare = has(/\b(less (spicy|spice|hot)|milder|not (so|too|that) (spicy|hot)|kam (teekha|tikha|spicy)|too (spicy|hot))\b/) ? "milder"
    : has(/\b(spicier|more spicy|hotter|zyada (teekha|spicy))\b/) ? "hotter"
    : has(/\b(cheaper|less expensive|sasta|saste)\b/) ? "cheaper"
    : has(/\b(faster|quicker)\b/) ? "faster" : null;
  const spice = compare ? null : has(/\b(not spicy|no spice|non[\s-]?spicy|mild|without spice)\b/) ? "mild" : has(/\b(spicy|fiery|teekha|tikha|teekhi|chatpata|masaledar)\b/) ? "hot" : null;

  let cuisine: string | null = null;
  if (!SPECIFIC.test(t)) for (const [re, name] of CUISINE_PHRASES) if (new RegExp(re.source).test(t)) { cuisine = matchCuisine(name); t = t.replace(re, " "); break; }

  // What an edit is about: "swap the paneer for something less spicy" -> target "paneer", then a new want.
  let target: string | null = null;
  let wishes = t;
  const swap = /\b(?:swap|replace|change|exchange|badal(?:o| do)?)\s+(.*?)\s*(?:\b(?:for|with|to|by|se)\b\s+(.*))?$/.exec(t.trim());
  const remove = /\b(?:remove|delete|drop|take (?:out|off)|hata(?:o| do)?|nikaal(?: do)?)\s*(.*)$/.exec(t.trim()) ?? /^(.*?)\s+(?:hata(?:o| do)?|nikaal(?: do)?)$/.exec(t.trim());
  const nameOf = (s = "") => readWants(s).map((w) => w.query).join(" ") || null;
  if (swap) { target = nameOf(swap[1]); wishes = swap[2] ?? ""; }
  else if (remove) { target = nameOf(remove[1]); wishes = ""; }

  // Allergens the person wants gone aren't something they want to eat.
  const wants = readWants(wishes.replace(/\b(?:no|without|avoid|allergic to|allergy to|bina)\s+[\p{L} ,]+?(?=[,.]|\band\b|\bunder\b|$)/gu, " ").replace(/\b\p{L}+[\s-](?:free|allergy)\b/gu, " "));

  const toQuantity = new RegExp(`\\b(?:make (?:it|that|them|this)|change (?:it )?to|quantity|only|just|x)\\s*(?:x\\s*)?(${NUM})\\b`).exec(all) ?? new RegExp(`\\b(${NUM}|do) kar (?:do|dijiye|dena)\\b`).exec(all) ?? new RegExp(`^\\s*(?:x\\s*)?(${NUM})(?:\\s*(?:please|pls|plates?|of (?:them|those|it)))?\\s*$`).exec(all);
  const quantity = toQuantity ? (toQuantity[1] === "do" ? 2 : toNumber(toQuantity[1])) : null;
  const pickMatch = /\b(?:(?:option|number|no\.?)\s*(\d)|the (first|second|third|1st|2nd|3rd)|(first|second|third|pehla|dusra|doosra|teesra)( one| wala)?)\b/.exec(all);
  const ORDINAL: Record<string, number> = { first: 1, "1st": 1, pehla: 1, second: 2, "2nd": 2, dusra: 2, doosra: 2, third: 3, "3rd": 3, teesra: 3 };
  const pick = pickMatch ? (pickMatch[1] ? Number(pickMatch[1]) : ORDINAL[pickMatch[2] ?? pickMatch[3]!] ?? null) : null;

  let action: Action = "order";
  if (has(/\bcancel\b/) && !has(/\bcancel (the |my )?cart\b/)) action = "cancel";
  else if (has(/\b(track|where('?s| is)? my|order status|status of|kahan|kidhar|kab tak|kab aayega|how long)\b/)) action = "track";
  else if (has(/\b(empty|clear|cancel|khali)\b.*\bcart\b|\bstart over\b|\bcart khali\b/)) action = "clear";
  else if (swap && !quantity) action = "swap";
  else if (remove) action = "remove";
  else if (has(/\b(show|view|see|what'?s in|check)\b.*\bcart\b|^ (my )?cart $/)) action = "view_cart";
  else if (has(/\b(usual|same as (last|before)|last order|reorder|order again|repeat|wahi|phir se)\b/)) action = "usual";
  else if (has(/\b(one more|another one|ek aur|same again)\b/) && !wants.length) action = "more";
  else if (quantity !== null && !wants.length) action = "quantity";
  else if (has(/\b(add|also|along with|plus|aur bhi|saath mein|saath me)\b/)) action = "add";
  else if (has(/^\s*(hi+|hello|hey|namaste|yo|good (morning|evening|afternoon))\b/) && !wants.length && !cuisine) action = "greet";
  else if (has(/^\s*(thanks|thank you|thx|shukriya|dhanyavaa?d)\b/) && !wants.length) action = "thanks";
  else if (has(/\b(help|what can you do|how does this work)\b/)) action = "help";

  return {
    text, budget: money ? Number(money[1]) : null, maxEta: time ? Number(time[1]) : half ? 30 : null,
    hinglish: all.split(/[^\p{L}']+/u).filter((w) => HINGLISH.has(w)).length >= 1,
    avoid, diet, dietIsPersonal: diet !== null && has(/\b(i am|i'm|im|we are|we're|main|hum|i eat|i only eat)\b/),
    spice, compare, light: has(/\b(light|lite|halka)\b/), cuisine, restaurant, wants, quantity,
    people: people ? (people[1] === "do" ? 2 : toNumber(people[1])) : null, consent: readConsent(text), action, target, pick,
  };
}

/**
 * Ask or act? Act when the message says what to eat (a dish, cuisine, restaurant, heat or lightness),
 * or gives at least two limits to choose by. Otherwise ask one question.
 */
export function isTooVague(u: Understood): boolean {
  const craving = u.wants.length > 0 || Boolean(u.cuisine || u.restaurant || u.spice || u.light);
  const limits = [u.budget, u.maxEta, u.diet, u.avoid.length || null].filter((x) => x !== null).length;
  return !craving && limits < 2;
}
