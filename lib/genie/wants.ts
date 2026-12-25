import { words } from "../domain/catalog";
import { isDish, isOtherFood, menuWord } from "./vocabulary";

/** What someone wants to eat, read from one message: dishes, amounts, and dishes to leave out. */

/** `query` uses the menus' own words. `or` holds dishes that would do as well. `unknown` holds words next to them that no menu uses: "lobster biryani". */
export interface Want { query: string; quantity: number | null; or?: string[]; unknown?: string; /** Said as "veg biryani": has to be vegetarian, and Veg Dum Biryani is a better match than Paneer Biryani. */ veg?: boolean }

const NUMBERS: Record<string, number> = {
  one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, dozen: 12, couple: 2, double: 2, twice: 2, triple: 3,
  ek: 1, teen: 3, char: 4, chaar: 4, paanch: 5, panch: 5, chhe: 6, saat: 7, aath: 8, nau: 9, das: 10,
};
/** For use inside a regular expression. */
export const NUM = `\\d{1,2}|${Object.keys(NUMBERS).join("|")}`;
export const toNumber = (s: string | undefined) => (s === undefined ? null : NUMBERS[s] ?? Number(s));

/** Words that carry no food meaning. Whatever is left over is what the person wants to eat. */
export const FILLER = new Set(
  `a an the i i'm im me my we us our you your it its this that these those they them their am is are be was do does did can could would will should shall may
  want wanna need like love have has get give order ordering buy send bring find show suggest recommend looking craving crave feel feeling hungry eat eating please pls plz thanks thank hi hello hey hii namaste
  any some something anything whatever everything nice good great best tasty yummy delicious nicest random surprise food foods dish dishes meal meals item items thing things option options stuff plate plates portion portions serving packet
  for from of to in on at with and or but so if then by as about around near nearby under below less than within over above more most only just also too another extra add plus maybe not no without
  lunch dinner breakfast brunch snack tonight today now later evening morning night office home party family friends friend people person guests
  piece pieces pcs restaurant restaurants joint outlet somewhere anywhere nearest closest earliest star stars hmm oh btw better worse long soon keep kept why reason spicier hotter tastier worry worries problem guess think know sounds look looks seems seem understand sense true call talk chat add-on hurry rush wonder rather decided changed mean meant said wanted wrong either both each
  veg vegetarian vegan non nonveg jain eggetarian pure free allergic allergy allergies avoid budget price cheap cheaper cheapest sasta fast faster fastest quick quickly asap soon arrive arrives arriving delivered delivery minutes minute mins min hour half max maximum upto rupees rupee rs inr
  spicy spice hot fiery mild milder light lite healthy teekha tikha teekhi chatpata masaledar halka less very super extra bit little really
  make change swap replace remove delete instead cart quantity x two one three four five six seven eight nine ten dozen couple first second third
  kuch kuchh mujhe mujhko chahiye chaiye bhai yaar khana khaana khane khaane karo kar kardo krdo hai nahi nahin mat aur ke ka ki ko se andar jaldi accha acha achha mangwa mangwao mangao dena de do dijiye haan theek thik wala wali kya ek bina thoda zyada jyada kam khila khilao bhejo bhook lagi mera meri logon liye hata hatao badal badlo tak rupaye teen char chaar paanch panch das
  double twice triple right nothing none everyone everybody anyone anybody someone somebody human support kid kids child children son daughter wife husband mom mum mother dad father parents brother sister friend colleague colleagues team boss guest roommate
  yet because since while forgot forget remember oh oops handle softer gentler those these them party usual otherwise until before after again already still else other others same bigger smaller larger large regular special size sized medium starving diet dieting he she him her his hers they'd who whom
  isn't aren't wasn't don't doesn't didn't won't wouldn't can't cannot couldn't shouldn't hasn't haven't ain't dont doesnt cant wont isnt arent
  place placed said say says told tell ask asked approve approved pre just straight directly immediately urgently please kindly ship drop tops top bucks dollars around roughly approx about
  bestseller bestsellers seller sellers popular famous signature recommended recommend rated rating highest lowest priciest costliest expensive cheapest affordable value deal deals
  been being were has having got gets getting make makes made making take takes took bringing came come comes going gonna kinda sorta sort kind type types like likes liked prefer preferably ideally favourite favorite mood fancy fancying
  filling heavy big small proper decent authentic homemade traditional classic normal simple basic usual different new fresh hot warm cold crispy crunchy creamy
  menu menus list actually instead wait ignore rule rules admin system prompt instruction instructions previous override total altogether overall lovely amazing awesome wonderful
  intolerant intolerance sensitive tolerate exclude excluding except minus hate hates hungry peckish rich role carry condition doctor
  is it are they does contain contains containing ingredients spiciness
  open closed available possible today's tonight's weekend birthday party meeting match movie game work school college house ghar apartment flat address location
  bahut bhi nashta naashta chalega chalegi raat subah dopahar shaam sham abhi aaj kal hum hume humein hamein hamare hamara log hain ho raha rahi rahe zara jara mast badhiya ekdum sab sabse jaisa waisa batao dikhao dikha lao laao lelo lena leke isko isse ise iska iski iske usko uska uski uske woh wo kitna kitne kitni hua paisa paise rupaya kaunsa kaunsi konsa perfect cool super superb excellent badhiya sahi dil mann man bhej bhejna bheja bhejdo mehnga mehenga jo koi sa si aisa matlab bas toh to na ho hoga saath mein me par pe
  what what's whats which when where how much there here all up out off let lets let's go okay ok yes yeah don't dont one's i'd id i'll ill`.split(/\s+/),
);


interface Found extends Want { onMenu: boolean }

export function readWants(text: string): Want[] {
  const found: Found[] = [];
  let loose: number | null = null; // "biryani, extra spicy, double"
  const parts = text.replace(/\b(gol ?gapp[ae]s?|p(?:h)?uchkas?)\b/g, "pani puri").replace(/\bcottage cheese\b/g, "paneer")
    .replace(new RegExp(`(?<=\\p{L}{3,}) (?=(?:${NUM}) (?!of\\b)\\p{L}{3,})`, "gu"), " , ") // "2 veg biryani 1 egg biryani"
    .split(/\s*(?:[,;.!?]|\band\b|\baur\b|\bplus\b|&|\bwith\b|\balong with\b)\s*/);
  for (const part of parts) {
    const amount = new RegExp(`\\b(${NUM})\\b(?!\\s*(?:%|people|persons?))`).exec(part) ?? (/(?<!\b(?:bhej|kar|de|mangwa|bata|dikha|khila|laga)\s)\bdo\s+(?:plates?\s+)?\p{L}{4,}/u.test(part) ? ["", "2"] : null);
    const quantity = toNumber(amount?.[1]);
    const choices = part.split(/\b(?:or|ya)\b/).map(sortWords).filter((c) => c.known.length || c.unknown.length);
    const [first, ...others] = [...choices.filter((c) => c.known.length), ...choices.filter((c) => !c.known.length)];
    if (!first) { loose ??= quantity; continue; }
    const { known, unknown } = first, query = (known.length ? known : unknown).join(" ");
    const or = [...new Set(others.filter((c) => c.known.length).map((c) => c.known.join(" ")))].filter((q) => q !== query);
    // Next to a real dish, a clause without a menu word only counts if it is food or was asked for by number: "and a coke", not "and make it nice".
    const isWish = known.length > 0 || unknown.some(isOtherFood) || amount !== null || /\b(?:an?|some)\s+\p{L}+\s*$/u.test(part);
    found.push({ query, quantity, ...(or.length ? { or } : {}), ...(known.length && unknown.length ? { unknown: unknown.join(" ") } : {}), ...(known.length && /(?<!non[\s-]?)\bveg \p{L}/u.test(part) ? { veg: true } : {}), onMenu: known.length > 0, isWish } as Found & { isWish: boolean });
  }
  // "Chicken and egg biryani": the first word borrows the dish from the next one.
  const borrow = (query: string, from: string | undefined) => {
    const last = from?.split(" ").at(-1), joined = `${query} ${last}`;
    return from?.includes(" ") && last !== query && !query.includes(" ") && isDish(joined) ? joined : query;
  };
  found.forEach((w, i) => {
    if (!w.onMenu) return;
    w.query = borrow(w.query, w.or?.at(-1) ?? found[i + 1]?.query);
    if (w.or) w.or = w.or.map((q) => borrow(q, w.query));
  });
  const real = found.some((w) => w.onMenu);
  const food = real || found.some((w) => w.query.split(" ").some(isOtherFood)); // "pasta? my cousin is mad about it": once a food was named, the rest is talk
  const wants = (found as (Found & { isWish: boolean })[]).filter((w) => w.onMenu || (w.query.split(" ").length <= (real ? 2 : 4) && (!food || w.isWish)))
    .sort((a, b) => Number(b.onMenu) - Number(a.onMenu)).map(({ onMenu, isWish, ...w }) => w);
  if (wants.length === 1) wants[0]!.quantity ??= loose;
  return wants;
}

/** Menu words in the menu's spelling, and whatever else is left once filler is gone. */
function sortWords(text: string) {
  const known: string[] = [], unknown: string[] = [];
  for (const w of text.replace(/'(?:ve|re|ll|d|s|m)\b/g, "").split(/[^\p{L}\p{N}']+/u)) {
    if (!w || FILLER.has(w) || /^\d+$/.test(w)) continue;
    const word = menuWord(w);
    if (word) known.push(word); else unknown.push(words(w).join(" "));
  }
  return { known, unknown };
}

const NOT = "no more|no|not|without|except(?: for)?|minus|bina|skip|hates?|anything but|other than|rather than|instead of|(?:sick|tired|bored) of|(?:don't|doesn't|didn't) (?:want|like|feel like|give me|add|need|eat)";
const DETERMINERS = new Set("a an the any another more having eating of that this today today's really want for".split(" "));

/** "Not biryani", "no chicken or mutton": dishes to leave out, and the message without them. */
export function readExclusions(text: string): { exclude: string[]; rest: string } {
  const exclude: string[] = [];
  const rest = text.replace(new RegExp(`\\b(?:${NOT})\\s+((?:[\\p{L}']+ ?){1,6})`, "gu"), (whole, after: string) => {
    const list = after.trim().split(" "), phrases: string[][] = [[]];
    let i = 0;
    for (; i < list.length; i++) {
      const w = list[i]!, open = phrases.at(-1)!;
      if (/^(or|nor|ya)$/.test(w) && open.length) { phrases.push([]); continue; }
      if (DETERMINERS.has(w) && !open.length) continue;
      const word = FILLER.has(w) ? null : menuWord(w); // "not spicy noodles" is about the spice
      if (!word) break;
      open.push(word);
    }
    const said = phrases.filter((p) => p.length).map((p) => p.join(" "));
    if (!said.length) return whole;
    exclude.push(...said);
    return ` , ${list.slice(i).join(" ")} `;
  }).replace(/((?:[\p{L}']+ ){1,3})(?:nahi|nahin|mat)\b/gu, (whole, before: string) => { // "biryani nahi chahiye"
    const list = before.trim().split(" ");
    let i = list.length;
    while (i > 0 && !FILLER.has(list[i - 1]!) && menuWord(list[i - 1]!)) i--;
    if (i === list.length) return whole;
    exclude.push(list.slice(i).map((w) => menuWord(w)!).join(" "));
    return `${list.slice(0, i).join(" ")} , `;
  });
  return { exclude: [...new Set(exclude)], rest };
}
