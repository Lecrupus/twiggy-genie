import { normaliseAllergens } from "../domain/guardrails";
import { matchCuisine, words, type SortBy } from "../domain/catalog";
import type { Diet } from "../domain/types";
import { isDish, isOtherFood, menuWord, PLACE_WORDS } from "./vocabulary";
import { FILLER, NUM, readExclusions, readWants, toNumber, type Want } from "./wants";

/**
 * Reads the limits and intent out of one message with plain rules, in English and Hinglish.
 * Both engines use it: limits found here are enforced in code whatever the model does with them.
 */
export interface Understood {
  text: string;
  hinglish: boolean;
  budget: number | null;
  maxEta: number | null;
  /** Lowest restaurant rating. */
  minRating: number | null;
  avoid: string[];
  /** "Not biryani", "a salad without paneer": dishes to leave out. Unlike `avoid` this is taste, not safety. */
  exclude: string[];
  diet: Diet | null;
  /** True for "I'm vegetarian" (holds for the whole chat), false for "a veg biryani" (this dish only). */
  dietIsPersonal: boolean;
  spice: "hot" | "mild" | null;
  compare: "milder" | "hotter" | "cheaper" | "faster" | null;
  sort: SortBy | null;
  /** "The cheapest thing you have" is a complete request, "something cheap" isn't. */
  superlative: boolean;
  /** Asked to deliver somewhere other than the saved address. */
  elsewhere: boolean;
  light: boolean;
  cuisine: string | null;
  restaurant: string | null;
  wants: Want[];
  /** Words nobody here sells, in a message that made sense without them. */
  unknown: string | null;
  size: "Large" | "Regular" | "Combo" | null;
  quantity: number | null;
  /** For "more": how many to add, or to take away when negative. */
  delta: number | null;
  /** Only a number, so right after a list of dishes it is a choice from that list. */
  bare: boolean;
  people: number | null;
  consent: "yes" | "no" | null;
  action: Action;
  /** For swap and remove: words that name the item already in the cart. */
  target: string | null;
  pick: number | null;
  /** "What do you recommend?" hands the choice to Genie, so asking back would be the wrong answer. */
  delegates: boolean;
  /** "Add it", "I'll take that": the dish Genie just described. */
  takes: boolean;
  /** "If they have it": not worth changing restaurant for. */
  optional: boolean;
  /** "No, butter chicken": what follows replaces what was just added. */
  corrects: boolean;
  /** What a question is about. */
  asks: "time" | "price" | "place" | "label" | "safe" | "unlabelled" | null;
  /** The allergens a question names: "is it gluten free?" */
  asksAllergens: string[];
  /** "Perfect", "looks good": approval, but not the yes that places an order. */
  approves: boolean;
  /** Requests that no tool can carry out. Genie says so instead of dropping them. */
  cannot: ("schedule" | "kitchen" | "coupon" | "payment")[];
}
export type Action = "order" | "add" | "swap" | "remove" | "quantity" | "more" | "other" | "browse" | "restart" | "view_cart" | "clear" | "track" | "cancel" | "usual" | "greet" | "help" | "thanks" | "checkout" | "question";

const HINGLISH = new Set("kuch kuchh mujhe mujhko chahiye chaiye bhai yaar khana khaana karo kardo krdo hai nahi nahin mat aur andar jaldi teekha tikha teekhi accha acha achha mangwa mangwao mangao dena haan theek thik wala wali kya bina thoda zyada jyada meetha mithai halka khila khilao bhejo bhook lagi mera meri kahan kidhar sasta logon liye hata hatao badal wahi phir isko isse iska usko kitna kitne kitni hua kar kaunsa pehla dusra doosra rupaye tak kam ke".split(" "));

const YES = new Set("yes yep yeah yup y ok okay sure confirm confirmed confirming go ahead place it the my this that order now please pls do haan han haa ji theek thik hai h kar kardo krdo karo mangwa mangwao bilkul perfect great sounds looks good fine done chalo lets let's correct right absolutely definitely".split(" "));
const STRONG_YES = new Set("yes yep yeah yup y ok okay sure confirm confirmed haan han haa bilkul kardo krdo mangwa mangwao absolutely definitely ahead".split(" "));
const SOFT_YES = new Set("perfect great good nice cool super superb awesome amazing lovely excellent wonderful sounds looks look seems tasty yummy delicious wow it this that i like love is one so very really badhiya mast sahi accha acha".split(" "));
const NO = /^(no|nope|nah|nahi|nahin|don'?t|do not|stop|wait|not now|not yet|cancel|mat|ruko|hold on|forget (it|that)|never ?mind|nvm|leave it|rehne do|chh?odo)\b/;

/** "Do" is Hindi for two as well as for "do it". "Order kar do" is a yes, "do kar do" is "make it two", and guessing wrong places an order. */
const saysTwo = (line: string) => /\bdo\b/.test(line.replace(/\b(kar|please|pls|order|mangwa) do\b|\bdo (it|that|this)\b/g, " "));

/** A message is a yes only when every word in it belongs to a yes. "Yes but make it two" is an edit. */
export function readConsent(text: string): "yes" | "no" | null {
  if (/^\s*(👍|✅|🙏)+\s*$/u.test(text)) return "yes";
  const tokens = text.toLowerCase().replace(/[^\p{L}\p{N}'\s]/gu, " ").split(/\s+/).filter(Boolean);
  const line = tokens.join(" ");
  if (!saysTwo(line) && tokens.length && tokens.length <= 8 && !text.includes("?") && tokens.every((t) => YES.has(t))
    && (tokens.some((t) => STRONG_YES.has(t)) || /\bkar do\b|\b(please|pls) do$|^do it\b|\bplace (it|this|that|(the |my |this |that )?order)\b/.test(line))) return "yes";
  return NO.test(line) && tokens.length <= 6 ? "no" : null;
}

const NEGATORS = new Set("no without avoid avoiding allergic allergy allergies intolerant intolerance sensitive exclude excluding except minus bina skip not hates hate".split(" "));
const CONNECTORS = new Set("to and or any all of the with , aur ya have has having take tolerate containing contains nor eat".split(" "));
const ALLERGY_AFTER = new Set("free allergy allergic intolerant intolerance nahi nahin mat allergies".split(" "));
const UNLABELLED = new Set("sesame mustard fish mushroom mushrooms coconut corn lupin celery".split(" "));
const NOT_AN_ALLERGEN = new Set("severe serious bad strong known skin other seasonal few several two".split(" "));

/** "I'm allergic to shellfish. Fish instead?" asks for fish. Only a clear request counts, because anything else after an allergy may be one more allergy. */
const isWish = (part: string) => (/\binstead\b/.test(part) || /^\s*(?:(?:ok|okay|so|then|please|and|but|maybe) )*(?:get|give|order|bring|i want|i'd like|i'll have|can i (?:get|have)|how about|what about|let's have)\b/.test(part))
  && !/allerg|intoleran|\b(no|not|without|avoid|too|also|as well|either|neither|nor|free|can'?t|cannot|don'?t)\b/.test(part);

/** People rarely say "allergic". They say what happens: "peanuts put me in hospital", "milk doesn't agree with me", "my doctor told me to stay off wheat". */
const HARMS = /\b(hospital|ambulance|er visit|epi-?pens?|anaphyla\w*|reactions?|react(?:s|ed)? (?:badly )?to|rash(?:es)?|hives|swell\w*|itch\w*|vomit\w*|puke|throw up|(?:make|makes|made) (?:me|him|her|us|them|my \w+) (?:really |very |so |terribly )?(?:sick|ill|unwell|sneeze|itch)|(?:gets?|got|feels?|falls?) (?:really |very |so |terribly |badly )?(?:sick|ill|unwell) (?:from|with|after|if|when)|kills? (?:me|him|her)|die if|(?:doesn'?t|don'?t|does not|do not|never) (?:agree with|sit well|go well)|upsets? (?:my|his|her)|bad for (?:me|him|her|my)|(?<!no )(?:trouble|problems?|issues?) with|stay(?:ing)? (?:off|away from)|keep(?:ing)? (?:off|away from)|steer clear of|lay off|cut(?:ting)? out|given up|giving up|not (?:allowed|supposed)|banned|(?:must|should) ?n[o']t|won'?t eat|can'?t digest|se (?:problem|dikkat|pareshani|bimar)|suit nahi)\b/;

/** What the person can't have: dataset labels, plus anything they call an allergy even if no menu labels it. `said` holds their own words. */
function readAvoid(text: string): { avoid: string[]; said: string[]; mentioned: string[] } {
  const lower = text.toLowerCase().split(/(?<=[.?!;,])/).filter((part, i) => i === 0 || !isWish(part)).join("")
    .replace(/\b(?:no|without any|not any) (?:known )?(?:food )?allerg(?:y|ies)\b/g, " ");
  const tokens = lower.replace(/[-_/&]/g, " ").replace(/,/g, " , ").split(/[^\p{L}\p{N},']+/u).filter(Boolean);
  const isAllergen = (t: string) => UNLABELLED.has(t) || normaliseAllergens([t]).some((a) => a === "peanut" || a !== t.replace(/s$/, "")) || ["dairy", "gluten", "soy", "egg", "eggs", "shellfish"].includes(t);
  const said: string[] = [];
  let negated = false;
  // "Not paneer" is about taste, while "allergic to paneer" and "I can't have paneer" are about milk.
  const strict = /allerg|intoleran|sensitiv|\b(can'?t|cannot|avoid)\b/.test(lower);
  const isDishName = (t: string, next = "") => t === "paneer" || (t === "butter" && ["chicken", "masala"].includes(next));
  tokens.forEach((t, i) => {
    const pair = `${t} ${tokens[i + 1] ?? ""}`;
    const word = /^tree nuts?$/.test(pair) ? "tree nut" : t;
    if (/^(celiac|coeliac)$/.test(t)) said.push(t);
    else if (NEGATORS.has(t) || /^(can'?t|cannot|don'?t)$/.test(t)) negated = true;
    else if (tokens[i - 1] === "tree" && /^nuts?$/.test(t)) return; // second half of "tree nuts"
    else if (!strict && isDishName(t, tokens[i + 1])) return;
    else if (word === "tree nut" || isAllergen(t)) {
      const next = tokens.slice(i + 1, i + 4);
      if (negated || ALLERGY_AFTER.has(next[0] ?? "") || (next[0] === "se" && next[1] === "allergy") || (next[0] === "ke" && next[1] === "bina")) said.push(word);
    } else if (!CONNECTORS.has(t)) negated = false;
  });
  const listed = /\badd (.+?) to (?:that|the|my) (?:avoid |allergy )?(?:list|allergies)\b/.exec(lower);
  if (listed) said.push(...listed[1]!.split(/[^\p{L}]+/u).filter(isAllergen));
  const clauses = lower.split(/[.;!?,]|\bbut\b|\bso\b/).map((c) => ({ harms: HARMS.test(c), allergens: c.split(/[^\p{L}']+/u).filter(isAllergen) }));
  clauses.forEach((c, i) => { if (c.harms) said.push(...(c.allergens.length ? c.allergens : clauses[i - 1]?.allergens ?? [])); }); // "Peanuts? They put me in hospital"
  if (strict && !said.length) said.push(...tokens.filter((t) => t !== "tree" && isAllergen(t))); // "does it have nuts? I'm allergic"
  // "Allergic to kiwi": no menu labels kiwi, which is exactly why it must not get lost.
  for (const m of lower.matchAll(/\b(?:allergic|allergy|intolerant|sensitive) to (?:the |all |any )?(\p{L}+)|\b(\p{L}+)[\s-](?:allergy|allergies|intolerant|intolerance)\b/gu)) {
    const word = m[1] ?? m[2]!;
    if (!FILLER.has(word) && !NOT_AN_ALLERGEN.has(word) && !["tree", "nut", "nuts"].includes(word) && !said.includes(word)) said.push(word);
  }
  return { avoid: normaliseAllergens([...said, ...(/\bvegan\b/.test(lower) ? ["dairy", "egg"] : [])]), said, mentioned: normaliseAllergens(tokens.map((t, i) => (/^nuts?$/.test(t) && tokens[i - 1] === "tree" ? "tree nut" : t)).filter((t) => t === "tree nut" || isAllergen(t))) };
}

function readDiet(text: string): Diet | null {
  if (/\bjains?\b/.test(text) || /\bno (onions?|garlic)\b.*\b(garlic|onions?)\b/.test(text)) return "jain";
  if (/\beggetarians?\b/.test(text)) return "eggetarian";
  const rest = text.replace(/\bnon[\s-]?veg(etarian)?\b/g, "");
  return /\b(veg|vegetarians?|vegans?|shakahari|no (meat|non[\s-]?veg))\b/.test(rest) ? "veg" : null;
}

const CUISINE_PHRASES: [RegExp, string][] = [
  [/\bsouth indian\b/g, "South Indian"], [/\bnorth indian\b|\bpunjabi\b/g, "North Indian"], [/\b(indo[\s-]?)?chinese\b/g, "Chinese"],
  [/\bstreet food\b|\bchaats?\b|\bsnacks?\b/g, "Street Food"], [/\bsea[\s-]?food\b/g, "Seafood"],
  [/\bdesserts?\b|\bsweets?\b|\bsweet dish\b|\bmeetha\b|\bmithai\b/g, "Desserts"], [/\bhealthy\b|\b(?:diet|protein|low[\s-]?cal(?:orie)?) food\b|\bon a diet\b|\b(?:high[\s-]?)?protein\b/g, "Healthy"],
];
/** "Sprouts chaat" is a dish, plain "chaat" is a cuisine. */
const SPECIFIC = /\bsprouts?\s+chaat\b/;

const RESTART = /\b(?:start (?:over|again|afresh)|start fresh|forget (?:it|that|this|everything|all(?: that)?)|scrap (?:it|that|this|everything|all(?: that)?)|never ?mind|nvm|cancel (?:it|that|this|everything|all(?: that)?)|leave (?:it|that)|rehne do|chh?odo)\b/;
/** Asked for in the kitchen, not on a menu. "No worries" and "no rush" are neither. */
const NOT_A_NOTE = new Set("way worries problem idea rush hurry issue issues doubt matter longer reason clue chance wonder that the more".split(" "));
/** Words that may stand around a number without giving it another meaning: "no, sorry, make it 3 please". */
const AROUND_A_NUMBER = new Set("actually no nope sorry wait hmm oh ok okay yes yeah yep make it that them just only i i'll i'd meant mean said want need let's lets do get us me please pls instead rather should be is are enough of the to a x in all plate plates piece pieces portion portions order orders will would like say have but change quantity number karo kar chahiye bas sirf and".split(" "));

export function understand(message: string): Understood {
  const text = message.trim();
  let t = ` ${text.toLowerCase().normalize("NFKC").replace(/[’`]/g, "'").replace(/(\d),(?=\d{3}\b)/g, "$1").replace(/\b(\d+(?:\.\d)?)k\b/g, (_, n) => String(Number(n) * 1000)).replace(/\s+/g, " ")} `;
  const all = t;
  const has = (re: RegExp) => re.test(all);
  const take = (re: RegExp) => { const m = re.exec(t); if (m) t = t.replace(m[0], " "); return m; };

  const cannot: Understood["cannot"] = [];
  if (take(/\b(?:tomorrow|tmrw|schedule(?: it| this)?(?: for)?(?: tomorrow)?|next week|kal ke liye)\b(?: (?:morning|afternoon|evening|night))?/)) cannot.push("schedule");
  if (take(/\b(?:at|by|around|for)?\s*\d{1,2}(?:[:.]\d\d)?\s*(?:am|pm|o'?clock|baje)\b/) && !cannot.length) cannot.push("schedule");
  if (take(/\b(?:apply |use |any |my )*(?:coupons?|discounts?|promo(?: code)?s?|voucher)\b/)) cannot.push("coupon");
  if (take(/\b(?:pay(?:ment)?|upi|cod|cash on delivery|gpay|paytm|phonepe|(?:credit|debit) card)\b(?: (?:by|with|via|in|through|on) \p{L}+)?/u)) cannot.push("payment");

  // Time first, so "under 30 minutes" isn't read as ₹30.
  const time = take(/\b(?:in|within|under|by|less than|max|arrives? in)?\s*(\d{1,3})\s*(?:-\s*)?(?:minutes?|mins?|minat)\b(?:\s*(?:mein|me|ke andar|tops|max|or less))?/);
  const half = time ? null : take(/\b(?:in |within |under )?(?:half an hour|half hour|aadhe ghante(?: mein| me)?)\b/);
  const hour = time || half ? null : take(/\b(?:in |within |under )?(?:an|one|1|ek) (?:hour|hr|ghant[ae])\b(?:\s*(?:mein|me|tops|max))?/);
  const rated = take(/\b(?:rated|ratings?|stars?)\s*(?:of |is |above |over |at least |more than |atleast )*(\d(?:\.\d)?)\b(?:\s*(?:stars?|or (?:more|above|higher|better)|and (?:above|up)|\+))*/) ?? take(/\b(\d(?:\.\d)?)\s*\+?\s*(?:-\s*)?(?:stars?|rated|rating)\b(?:\s*(?:or (?:more|above|higher|better)|and (?:above|up)|\+|places?|restaurants?))*/);
  const money = take(/\bbetween\s*(?:₹|rs\.?)?\s*\d{2,5}\s*(?:and|to|-)\s*(?:₹|rs\.?)?\s*(\d{2,5})\b/)
    ?? take(/(?:under|below|less than|within|max(?:imum)?|up ?to|budget(?: of| is)?|not more than|no more than|at most|(?:not|nothing|no) (?:over|above)|<)\s*(?:₹|rs\.?|inr)?\s*(\d{2,5})\b(?:\s*(?:rupees|rs|bucks|rupaye|\/-))?(?:\s*(?:tops|max))?/)
    ?? take(/(?:₹|\brs\.?\s*|\binr\s*)(\d{2,5})\b(?:\s*(?:ke andar|se kam|tak|tops|max|or less))?/)
    ?? take(/\b(\d{2,5})\s*(?:in total|total|all in|altogether|budget)\b|\btotal(?: of)?\s*(\d{2,5})\b/)
    ?? take(/\b(\d{2,5})\s*(?=each\b|per (?:person|head|plate)\b|a head\b|apiece\b)/)
    ?? take(/\b(\d{2,5})\s*(?:rupees|rs|rupaye|bucks|\/-)?\s*(?:ke andar|se kam|tak|tops|max|or less|rupees|rs|rupaye|bucks)\b/);
  const each = take(/\b(?:each|per (?:person|head|plate)|a head|apiece)\b/) !== null;
  const people = take(new RegExp(`\\bfor (?:the )?(${NUM})(?: of us| people| persons?| guests)?\\b`)) ?? take(new RegExp(`\\b(${NUM}|do) (?:logon|log)(?: hain| ke liye| ko)?\\b`))
    ?? take(new RegExp(`\\b(?:we are |we're |there are )?(${NUM}) (?:people|persons?|guests|of us)\\b`)) ?? take(new RegExp(`\\bwe(?: are|'re) (${NUM}) (?:friends|adults|colleagues|flatmates|roommates|cousins)\\b`)) ?? (/\bfor (?:me|myself) and my \p{L}+/u.test(t) ? ["", "2"] : null);
  const headcount = people ? (people[1] === "do" ? 2 : toNumber(people[1])) : null;

  // "from Spice House 7": keep the original capitals out of it, a restaurant is any name after "from" or "at".
  const full = new RegExp(`\\b([a-z]+ (?:${PLACE_WORDS.join("|")}) \\d{1,3})\\b`).exec(t); // every restaurant name looks like this
  const place = full ?? /\b(?:from|at)\s+((?:the\s+)?[a-z][a-z' ]*?)(?=\s*(?:[,.!?]|$|\b(?:whatever|which|please|under|for|with|and|but|in|within)\b))/.exec(t);
  let restaurant: string | null = place?.[1]?.replace(/^the /, "").trim() ?? null;
  if (restaurant && words(restaurant).every((w) => FILLER.has(w))) restaurant = null;
  if (restaurant) t = t.replace(restaurant, " ");
  // Nobody orders 250 plates, so a number that size on its own is money: "I've got 250", "biryani for 200".
  const spare = money ? null : /(?<!\b(?:over|above|than|least|minimum|min)\s+)(?<![\d.])\b([1-9]\d{2,3})\b(?!\s*(?:g|gm|grams?|ml|kcal|cal\w*)\b)/.exec(t);
  if (spare) t = t.replace(spare[0], " ");

  // "Send it to 221B Baker Street": there's no tool for that, so notice it and don't search for the street.
  const send = /\b(?:deliver|send|ship|bring|drop|bhej\p{L}*)\b.*?\bto\s+([^,.!?]+)|\baddress(?: is|:| to)?\s+([^,!?]+)/u.exec(t);
  const where = send?.[1] ?? send?.[2] ?? "";
  const elsewhere = where.split(/[^\p{L}\p{N}']+/u).some((w) => w && !FILLER.has(w) && !menuWord(w));
  if (elsewhere) t = t.replace(send![2] ? send![0] : where, " ");

  const asks = readQuestion(all);
  const { avoid: ruledOut, said, mentioned } = readAvoid(all);
  let avoid = ruledOut;
  for (const word of said) t = t.replace(new RegExp(`\\b${word}s?\\b`, "g"), " , "); // not something they want to eat
  if ((asks === "label" || asks === "safe") && !/allerg|intoleran|can'?t|celiac|coeliac/.test(all)) avoid = []; // "is it gluten free?" asks, it doesn't rule anything out
  let diet = asks === "label" || asks === "safe" ? null : readDiet(all);
  const dietIsPersonal = diet !== null && has(/\b(?:i am|i'm|im|we are|we're|main|hum|i eat|i only eat|we eat|we only eat)\b(?: \p{L}+){0,3}? (?:veg|vegetarians?|vegan|jains?|eggetarians?|shakahari)\b/u);
  // "My parents are vegetarian but I want fish fry": their diet must not take the fish off the table. The model sorts out who eats what.
  if (diet !== null && !dietIsPersonal && has(/\b(?:they|he|she|parents?|mom|mum|dad|mother|father|wife|husband|friends?|sister|brother|in-laws|guests?|colleagues?)(?:'s|'re| is| are)\b(?: \p{L}+){0,2}? (?:veg|vegetarians?|vegans?|jains?|eggetarians?)\b.*\b(?:i|me|i'm|i'll)\b/u)) diet = null;

  const superlative = has(/\b(cheapest|lowest price|least expensive|sabse (sast[ai]|saste|mehe?ng[ai])|most expensive|priciest|costliest|fastest|quickest|spiciest|hottest|mildest|best rated|(?:highest|top)[\s-]rated)\b/);
  const sort: SortBy | null = has(/\b(most expensive|priciest|costliest|sabse mehe?ng[ai])\b/) ? "price_high" : has(/\b(cheap|cheapest|lowest price|least expensive|affordable|sast[ai]|saste)\b/) ? "price_low"
    : has(/\b(fastest|quickest|asap|as soon as possible|hurry|jaldi)\b/) ? "eta" : has(/\b(spiciest|hottest|sabse teekh?[aie])\b/) ? "spice_high" : has(/\bmildest\b/) ? "spice_low" : null;
  const compare = has(/\b(less (spicy|spice|hot)|milder|not (so|too|that|as|very) (spicy|hot)|softer|gentler|less (?:heat|fiery)|kam (teekha|tikha|spicy)|(teekha|tikha|spicy) (kam|nahin?|mat)|too (spicy|hot|fiery))\b/) ? "milder"
    : has(/\b(spicier|more spicy|more (?:heat|spice)|hotter|zyada (teekha|tikha|spicy)|aur (teekha|tikha))\b/) ? "hotter"
    : !superlative && has(/\b(cheaper|less expensive|costs? less|pricey|too (?:expensive|costly|pricey|much|steep)|(?:lighter|easier|kinder) on the (?:wallet|pocket)|more than (?:i|we) (?:wanted|planned|hoped) to (?:spend|pay)|mehe?ng[ai]|sasta|saste)\b/) ? "cheaper"
    : has(/\b(faster|quicker|sooner|too (?:slow|long|late))\b/) ? "faster" : null;
  const spice = asks || compare ? null : has(/\b(not spicy|(?:is|are|do|does)n'?t (?:be )?spicy|no spice|nothing (?:too |very |that )?(?:spicy|hot)|no chill?i(?:es)?|bina (?:mirchi?|teekhe)|(?:can'?t|cannot|can not|doesn'?t|don'?t) (?:handle|take|stand|tolerate|do|eat|like) (?:much |any |too much |that much |very )?(?:spicy?|heat|chill?i(?:es)?|hot food|mirchi?)|non[\s-]?spicy|mild|without spice)\b/) ? "mild" : has(/\b(spicy|fiery|teekha|tikha|teekhi|chatpata|masaledar)\b/) ? "hot" : null;
  const size = has(/\b(large|bigger|big one|badi?a? wala)\b/) ? "Large" : has(/\b(regular|smaller|small one|chh?ota)\b/) ? "Regular" : has(/\bcombo\b/) ? "Combo" : null;

  if (spice === "mild") t = t.replace(/\b(?:my \p{L}+ )?(?:can'?t|cannot|can not|doesn'?t|don'?t) (?:handle|take|stand|tolerate|do|eat|like) (?:much |any |too much |that much |very )?(?:spicy?|heat|chill?i(?:es)?|hot food|mirchi?)\b/gu, " ");
  if (diet === "jain") t = t.replace(/\b(?:no|without)?\s*(?:onions?|garlic)\b/g, " ");
  // "Add two gulab jamuns if they have it, otherwise leave it": the last part is about failing, not about the cart.
  take(/[\s,.;]*\b(?:otherwise|or else|if not|warna|nahi toh)\b.*$/);
  const optional = take(/\bif (?:they|you|it'?s|the (?:restaurant|place)) (?:(?:also |even )?(?:have|has|sell|do|got|available|possible|there)|is available)(?: (?:it|them|that|those|any|some|one))?\b|\bif (?:available|possible|yes|so)\b|\bagar (?:ho|mile|mil jaye|hai)(?: toh?)?\b/) !== null;
  const restart = take(RESTART) !== null;
  const { exclude, rest } = readExclusions(t);
  t = rest;
  // "Extra gravy", "less oil", "no onions": cooking notes, which no tool can pass on. "No onion, no garlic" is Jain food instead.
  t = t.replace(/\b(extra|less|no|without)\s+(\p{L}+)/gu, (whole, how: string, w: string) => {
    if (FILLER.has(w) || NOT_A_NOTE.has(w) || (["no", "without"].includes(how) && menuWord(w))) return whole;
    if (!cannot.includes("kitchen")) cannot.push("kitchen");
    return " ";
  });

  let cuisine: string | null = null;
  if (!SPECIFIC.test(t)) for (const [re, name] of CUISINE_PHRASES) if (new RegExp(re.source).test(t)) { cuisine = matchCuisine(name); t = t.replace(re, " "); break; }

  // What an edit is about: "swap the paneer for something less spicy" -> target "paneer", then a new want.
  let target: string | null = null;
  let wishes = t;
  const line = t.trim();
  const swap = /\b(?:swap|replace|change|exchange|switch|badal(?:o| do)?)\s+(.*?)\s*(?:\b(?:for|with|to|by|se)\b\s+(.*))?$/.exec(line);
  const remove = /\b(?:remove|delete|drop|cancel|take (?:out|off|away)|chuck|ditch|get rid of|hata(?:o| do)?|nikaal(?: do)?)\s*(.*)$/.exec(line) ?? /^(.*?)\s+(?:hata(?:o| do)?|nikaal(?: do)?)$/.exec(line)
    ?? /^(?:oh |wait |actually )*(?:i|we)(?:'ve| have)? already (?:have|got) (?:some |enough |the )?([^,.]*?)(?: (?:at home|here|left|ready))*$/.exec(line);
  const nameOf = (s = "") => readWants(s).map((w) => w.query).join(" ") || null;
  if (swap) { target = nameOf(swap[1]); wishes = swap[2] ?? ""; }
  else if (remove) { target = nameOf(remove[1]); wishes = ""; }
  let wants = readWants(wishes.replace(/\b(?:option|number|no\.?)\s*\d\b:?/g, " ")); // the 2 in "option 2" is no amount
  // "2 veg biryani, 1 egg biryani": each dish has its own diet, the order as a whole has none.
  if (diet === "veg" && !dietIsPersonal && wants.length > 1 && wants.some((w) => /\b(egg|chicken|mutton|fish|prawn|crab)\b/.test(w.query))) diet = null;

  // How many: "make it two", "do kar do", "noodles do kar do", "actually 4".
  const count = (s: string | undefined) => (s === "do" ? 2 : toNumber(s));
  const toQuantity = new RegExp(`\\b(?:make (?:it|that|them|this)|change (?:it )?to|quantity|only|just|x)\\s*(?:x\\s*)?(${NUM})\\b(?! (?:more|less))`).exec(line) ?? new RegExp(`\\b(${NUM}|do) kar (?:do|dijiye|dena)\\b`).exec(line) ?? new RegExp(`\\b(${NUM}) of (?:those|these|them|that|this|it)\\b`).exec(line)
    ?? new RegExp(`\\b(${NUM}|do) (?:plates?|portions?|servings?)(?: of (?:something|anything|it|that)| chahiye| please|$)`).exec(line);
  const itemQuantity = new RegExp(`^(?:make|change|set) (?:the |my )?(.+?) (?:to |x ?)?(${NUM})(?: please)?$`).exec(line)
    ?? new RegExp(`^(?:bump|raise|increase|reduce|bring|take|cut|up) (?:up |down )?(?:the |my )?(.+?) (?:up |down )?to (${NUM})(?: please)?$`).exec(line) ?? new RegExp(`^(.+?) (${NUM}|do) kar (?:do|dijiye|dena)$`).exec(line);
  const ofThe = new RegExp(`^(?:.* )?(?:need|want|get|make it|have|take) (${NUM}) of (?:the|those) (\\p{L}+(?: \\p{L}+)?)$`, "u").exec(line); // "we'll need three of the vadas"
  const item = itemQuantity ? nameOf(itemQuantity[1]) : ofThe ? nameOf(ofThe[2]) : null;
  if (item) { target = item; wants.length = 0; }
  const tokens = line.replace(new RegExp(`\\bnot (?:${NUM})\\b`, "g"), " ").split(/[^\p{L}\p{N}']+/u).filter(Boolean);
  const numbers = tokens.filter((w) => new RegExp(`^(?:${NUM})$`).test(w));
  const alone = numbers.length === 1 && tokens.every((w) => w === numbers[0] || AROUND_A_NUMBER.has(w)) && !/\b(?:the|this|that|which) one\b/.test(line) ? numbers[0] : undefined;
  const quantity = item ? count(itemQuantity?.[2] ?? ofThe?.[1]) : count(toQuantity?.[1] ?? alone) ?? (saysTwo(line) && tokens.every((w) => YES.has(w) || /^plates?$/.test(w)) ? 2 : null);

  // One more or one less of something: "2 more idlis", "remove one dosa".
  const more = new RegExp(`\\b(${NUM}|do) (?:more|aur)\\b(?! (?:spicy|spice|time|minutes?))|\\b(?:another|ek aur|aur ek|same again|(?:wants?|'?ll have|having) the same(?! as)(?: thing| one| dish)?)\\b`).exec(line);
  const less = new RegExp(`\\b(${NUM}) (?:less|fewer|kam)\\b`).exec(line) ?? (remove && new RegExp(`^(?:just |only )?(${NUM})\\b`).exec(remove[1]!));
  let delta: number | null = null;
  if (less) { delta = -(count(less[1]) ?? 1); target ??= nameOf(line.replace(less[0], " ")); }
  else if (more && !has(/\banother (?:option|dish|restaurant|place|day|thing|time)\b/)) { delta = count(more[1]) ?? 1; target = wants[0]?.query ?? null; }

  // A word no menu has is only a dish when the message says nothing else: "pizza", but not "my friend is joining, so one more".
  const strangers = wants.every((w) => !isDish(w.query) && !w.query.split(" ").some(isOtherFood));
  const unknown = strangers && wants.length && (delta !== null || compare || spice || superlative || cuisine || quantity !== null || asks || has(/\b(light|lite|halka)\b/)) ? wants.map((w) => w.query).join(" ") : null;
  if (unknown) { wants = []; if (delta !== null && target && !isDish(target)) target = null; }

  const pickMatch = /\b(?:(?:option|number|no\.?)\s*(\d)|the (first|second|third|last|1st|2nd|3rd)|(first|second|third|pehla|dusra|doosra|teesra)( one| wala)?)\b/.exec(all);
  const ORDINAL: Record<string, number> = { first: 1, "1st": 1, pehla: 1, second: 2, "2nd": 2, dusra: 2, doosra: 2, third: 3, "3rd": 3, teesra: 3, last: -1 };
  const pick = pickMatch ? (pickMatch[1] ? Number(pickMatch[1]) : ORDINAL[pickMatch[2] ?? pickMatch[3]!] ?? null) : null;

  const craving = wants.length > 0 || cuisine !== null;
  let action: Action = "order";
  if (has(/\b(empty|clear|cancel|khali)\b.*\bcart\b|\bcart khali\b/) || (remove && !target && has(/\b(everything|all|sab|sab kuch|poora)\b/))) action = "clear";
  else if (restart && craving) action = "restart";
  else if (restart && has(/\bstart (over|again|afresh|fresh)\b/)) action = "clear";
  else if (has(/\bcancel\b/) && (!target || has(/\border\b/))) action = "cancel";
  else if (has(/\b(check ?out|review (my |the )?(order|cart))\b/)) action = "checkout";
  else if (asks) action = "question";
  else if (has(/\b(track|where('?s| is)? my|order status|status of|kahan|kidhar)\b/)) action = "track";
  else if (delta !== null) action = "more";
  else if (swap && (wants.length || !quantity)) action = "swap";
  else if (has(/\binstead\b|\brather (?:have|get|eat|go (?:for|with))\b|\bon second thoughts?\b|\bchanged my mind\b/) && wants.length > 0) action = "swap";
  else if (remove) action = "remove";
  else if (has(/\b(show|view|see|what'?s in|check)\b.*\bcart\b|^ (my )?cart $/)) action = "view_cart";
  else if ((has(/\b(?:my|the) usual\b(?! (?:portion|size|amount|quantity|time|place))|^\s*usual\b/) && !(wants.length && quantity !== null)) || has(/\b(same as (last|before)|last order|reorder|order again|repeat|wahi|phir se)\b/)) action = "usual"; // the last order again
  else if (quantity !== null && !wants.length && !has(/\b(?:something|anything)\b/)) action = "quantity";
  else if (has(/\b(add|also|along with|plus|as well|aur bhi|saath mein|saath me)\b/)) action = "add";
  else if (!craving && !superlative && !compare && has(/\b(menu|what (?:else )?(?:do|does) (?:you|they|this place) (?:have|sell|serve|offer)|what else (?:is|do|can)|what (?:can|could) (?:i|we) (?:get|order|eat|have)|what'?s (?:available|there))\b/) && isUnlimited()) action = "browse";
  else if (!craving && has(/\b((?:some|any)thing (?:else|different)|other (?:options?|choices?|dish(?:es)?|ideas?)|(?:any|more|show(?: me)?(?: some)?(?: more)?|different|another) (?:options?|alternatives?|choices?|dish(?:es)?)|none of (?:these|those|them)|not (?:this|that|these)|kuch aur|aur dikhao|(?:don'?t|do not|didn'?t) (?:like|want) (?:it|this|that|these|any))\b/)) action = "other";
  else if (has(/^\s*(hi+|hello|hey|namaste|yo|good (morning|evening|afternoon))\b/) && !craving && isUnlimited()) action = "greet";
  else if (has(/^\s*(thanks|thank you|thx|shukriya|dhanyavaa?d)\b/) && !craving) action = "thanks";
  else if (has(/\b(help|what can you do|how does this work)\b/) && !craving) action = "help";

  /** No limit that would make this a request of its own: "hello, something spicy" is not just a greeting. */
  function isUnlimited() { return !money && !spare && !time && !half && !hour && !spice && !diet && !avoid.length && !exclude.length && !has(/\border\b.*\b(dinner|lunch|food)\b/); }

  const amount = Number(money?.[1] ?? money?.[2] ?? spare?.[1] ?? 0);
  return {
    text, budget: amount ? amount * (each ? headcount ?? 1 : 1) : null, maxEta: time ? Number(time[1]) : half ? 30 : hour ? 60 : null, minRating: rated ? Math.min(5, Number(rated[1])) : null,
    hinglish: all.split(/[^\p{L}']+/u).filter((w) => HINGLISH.has(w)).length >= 1,
    avoid, exclude, diet, dietIsPersonal,
    spice, compare, sort, superlative, elsewhere, light: has(/\b(light|lite|halka)\b/), cuisine, restaurant, wants, unknown: spice && !asks ? unknown : null, size, quantity, delta, bare: tokens.length === 1 && alone !== undefined,
    people: headcount, consent: readConsent(text), action, target, pick, asks, asksAllergens: asks ? mentioned : [], cannot,
    approves: tokens.length > 0 && tokens.length <= 6 && !all.includes("?") && tokens.every((w) => SOFT_YES.has(w)) && tokens.some((w) => !/^(it|this|that|i|is|one|so|very|really|look|looks|seems|sounds)$/.test(w)),
    delegates: has(/\b(surprise me|you (?:pick|choose|decide)|your (?:choice|pick|call)|(?:what|which|whats|what's)\b.{0,16}\b(?:recommend|suggest|good|best|popular|nice)|recommend|suggest|anything (?:is fine|works|goes|you like|will do)|whatever (?:you|is)|(?:kuch|jo) bhi)\b/),
    takes: /^(?:(?:ok|okay|yes|yeah|yep|sure|great|cool|good|nice|fine|haan|alright|then|please|so)[\s,.!]+)*(?:(?:add|get|order|bring|give me|get me|i'?ll (?:take|have|go with)|i want|let'?s (?:have|get|go with))\s+)(?:it|that|this|one|that one|this one)(?:\s+(?:please|then|too|to (?:my|the) (?:cart|order)))*[\s.!]*$/.test(message.toLowerCase().trim()),
    optional,
    corrects: !avoid.length && has(/^\s*(?:nope|nah|nahin?|wait|sorry|oops|actually|no\s*[,.!-]|no (?:wait|i|that|not|the|sorry|actually|get|give)\b)|\bi (?:said|meant|wanted|asked for)\b|\bwrong\b/),
  };
}

/** Words the rules read reliably in any combination. "Not", "but", "my friend" and everything else that can turn a sentence around is left out on purpose. */
const PLAIN = new Set(`a an the i me we want need get give order add remove please pls some with and also for to of from in under below within less than upto max rs rupees inr minutes minute mins min
  make it that them one more another two people swap replace yes no ok okay thanks hi hello spicy spicier milder mild cheaper cheapest large regular combo special veg non jain dish food something anything
  what's my the cart show menu track order where is cancel usual kuch aur ek do teen chahiye ke andar mein teekha kar de dena`.split(/\s+/));
/** A message the rules can be trusted with. Anything else goes to the model, when there is one. */
export const isPlain = (message: string): boolean => {
  const tokens = message.toLowerCase().replace(/₹/g, " ").split(/[^\p{L}\p{N}']+/u).filter(Boolean);
  return tokens.length <= 12 && tokens.every((t) => new RegExp(`^(?:\\d+|${NUM})$`).test(t) || PLAIN.has(t) || isDish(t));
};

/** "How long will it take?" is about time, "what's in it?" about the label. Null for "can I get a dosa?", which is an order. */
function readQuestion(all: string): Understood["asks"] {
  if (/\b(how (long|soon|much (more )?time)|when (will|does|can)|what time|\beta\b|kitni der|kitna (?:time|samay|waqt)|kab tak|kab (?:aa|mil|pahunch|pohnch)\p{L}*)\b/u.test(all)) return "time";
  if (/\b(how much|what'?s the (total|price|cost|damage)|what (does|will|would) (it|this|that) cost|total kitna|kitna (hua|hoga)|kitne (ka|ke|paise))\b/.test(all)) return "price";
  if (/\b(is|are|will) (it|this|that|these|they|both) (be )?(ok|okay|safe|fine|allowed|suitable|all ?right|good) (for|to eat|with my)\b|\bcan (i|we|he|she) (eat|have) (it|this|that|these)\b(?! (has|have|is|are|can|gets|comes))/.test(all)) return "safe";
  if (/\b(which|what) (restaurant|place)\b.*\b(is|from|this|it)\b|\bwhere (is|are|does|do) (it|this|that|they|these|the food)\b.*\bfrom\b|\bis (it|this|that|this place|the place|the restaurant|that place) (any )?(good|nice|tasty|clean|ok|okay|rated|well rated)\b/.test(all)) return "place";
  if (/\b(calorie|calories|kcal|nutrition|how (big|many (pieces|people|calories))|serves? how|halal|organic|preservatives?|portion size)\b/.test(all) && /\?|^ (how|is|are|does|do|what)\b/.test(all)) return "unlabelled";
  if (/\bwhat'?s in (it|this|that|them|the (?!cart))|\bwhat (is|are) in (it|this|that|the (?!cart))|\bingredients?\b|\bany \p{L}+ in (it|this|that|them)\b|\bkya hai (isme|ismein|usme)\b|\b(isme|ismein) kya\b/u.test(all)) return "label";
  if (/\bhow (?:hot|spicy|mild|teekha|tikha) (?:is|are|will)\b/.test(all)) return "label";
  if (/\b(is|are|does|do|isn't|aren't|doesn't|will|how|kya) (spicy (is|are) )?(it|this|that|these|those|they|them|the|both|yeh|ye) .*\b(spicy|hot|mild|sweet|veg|vegetarian|vegan|jain|egg|eggs|nuts?|peanuts?|dairy|milk|gluten|wheat|soy|teekha|contain|have|healthy|oily|safe|free)\b/.test(all) && !/\bwhat (else )?(do|does)\b|\b(do|does) (they|it) have (any )?(something|anything|other)\b/.test(all)) return "label";
  return null;
}

/**
 * Ask or act? Act when the message says what to eat (a dish, cuisine, restaurant, heat or lightness),
 * or gives at least two limits to choose by. Otherwise ask one question.
 */
export function isTooVague(u: Understood): boolean {
  if (u.superlative) return false;
  const craving = u.wants.length > 0 || Boolean(u.cuisine || u.restaurant || u.spice || u.light);
  const limits = [u.budget, u.maxEta, u.minRating, u.diet, u.avoid.length || null, u.exclude.length || null].filter((x) => x !== null).length;
  return !craving && limits < 2;
}
/** Says something about the food, even if it isn't enough to order by: "under 250", "no peanuts", "make it veg". */
export const setsLimits = (u: Understood) => u.budget !== null || u.maxEta !== null || u.minRating !== null || u.diet !== null || u.spice !== null || u.size !== null || u.avoid.length > 0 || u.exclude.length > 0;

/** "Change it to chicken and make it 2" is two edits. Returns each one, or the whole message when there is only one. */
export function splitEdits(message: string): string[] {
  const VERB = "(?:make|change|set|swap|switch|replace|remove|delete|drop|take (?:out|off|away)|chuck|ditch|get rid of|add|get|give me|order|hata(?:o| do))";
  const parts = message.split(new RegExp(`\\s*(?:[,.;]|\\b(?:and|then|also|but|plus|aur)\\b)[\\s,]*(?=(?:(?:then|also|please|just|and|can you|could you|oh|so) )*(?:${VERB}|(?:is|are|does|how|when|which) (?:it|this|that|they|the|much|long|restaurant))\\b)`, "i")).map((p) => p.trim()).filter(Boolean);
  const edits = (parts.length > 1 ? parts : [message]).flatMap((p) => {
    const both = /^(.*?\b(?:remove|delete|drop|take (?:out|off|away)|chuck|ditch|get rid of)\b)\s+(.+?)\s+(?:and|aur|&)\s+(.+)$/i.exec(p); // "remove the dosa and the vada"
    if (both && readWants(both[2]!.toLowerCase()).length === 1 && readWants(both[3]!.toLowerCase()).length === 1) return [`${both[1]} ${both[2]}`, `${both[1]} ${both[3]}`];
    const two = new RegExp(`^((?:make|change|set) .+?(?:${NUM})) (?:and|aur|&) ((?:the )?[a-z ]+? (?:to )?(?:${NUM}))$`, "i").exec(p); // "make the dosa 2 and the idli 3"
    return two ? [two[1]!, `make ${two[2]}`] : [p];
  });
  const EDITS = ["quantity", "more", "swap", "remove", "add"]; // a question can come along: "make it 3, and is it vegan?"
  const read = edits.map((text) => ({ text, u: understand(text) }));
  const acts = read.filter(({ u }) => EDITS.includes(u.action) || u.action === "question" || (u.action === "order" && (u.cuisine !== null || u.wants.some((w) => isDish(w.query))))).map(({ text }) => text); // "... and get something sweet"
  return acts.length > 1 && read.some(({ u }) => EDITS.includes(u.action)) ? acts.map((p, i) => (i ? p.replace(/\binstead\b/i, "") : p)) : [message];
}
