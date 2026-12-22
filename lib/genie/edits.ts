import type { CartView } from "../domain/cart";
import { isKindOf, words, type DishCard } from "../domain/catalog";
import { dishAllergens, isTracked, label } from "../domain/guardrails";
import { rupees } from "../domain/money";
import type { Option } from "./types";
import { isDish } from "./vocabulary";
import { baseName, distinct, listItems, listOptions, menuOf, offerOptions, rank, surplus, type Say, type Search, type Turn } from "./turn";

/** Changes to an order that is already in the cart, and questions about it. */

type Line = CartView["items"][number];
const MOST = 50; // of one dish, the same as the server's limit

/** Finds the cart line a message is about, or returns the question to ask. */
function lineFor({ cart, u, state, only }: Turn, query: string | null, say: Say): Line | string {
  const mine = cart.items.filter((i) => !i.for_guest);
  const settled = mine.find((i) => i.dish_id === only);
  if (settled) return settled;
  if (!mine.length) return say("Your cart is empty, so I'm not sure what you mean. Which dish would you like?", "Cart khali hai, toh samajh nahi aaya. Kaunsi dish chahiye?");
  const hits = query ? mine.filter((i) => isKindOf(i.name, query)) : mine;
  if (hits.length === 1) return hits[0]!;
  if (!hits.length) {
    if (mine.length === 1) return say(`There's no ${query} in your cart, only ${listItems(cart)}.`, `Cart mein ${query} nahi hai, sirf ${listItems(cart)} hai.`);
    state.question = { kind: "which", text: u.text, dish_ids: mine.map((i) => i.dish_id) };
    return say(`There's no ${query} in your cart. You have ${listItems(cart)}. Which one do you mean?`, `Cart mein ${query} nahi hai. Abhi hai: ${listItems(cart)}. Kaunsa?`);
  }
  const last = query ? undefined : hits.find((i) => i.dish_id === state.focus); // "it" is whatever was changed last
  if (last) return last;
  state.question = { kind: "which", text: u.text, dish_ids: hits.map((i) => i.dish_id) };
  return say(`Which one: ${hits.map((i) => i.name).join(" or ")}?`, `Kaunsa: ${hits.map((i) => i.name).join(" ya ")}?`);
}

export async function changeQuantity(turn: Turn, say: Say): Promise<string> {
  const { u, tools, cart, state } = turn;
  const line = lineFor(turn, u.target, say);
  if (typeof line === "string") return line;
  const quantity = u.action === "more" ? line.quantity + (u.delta ?? 1) : u.quantity!;
  if (quantity <= 0) return removeLine(turn, line, say);
  if (quantity > MOST) return say(`The most I can order of one dish is ${MOST}.`, `Ek dish ke zyada se zyada ${MOST} order kar sakta hoon.`);
  const r = await tools.call<CartView>("update_cart", { dish_id: line.dish_id, quantity });
  if (r.code === "OVER_LIMIT") return askToRaise(turn, line.dish_id, line.name, quantity - line.quantity, cart.total + (quantity - line.quantity) * line.price, say);
  if (!r.ok) return r.message;
  state.focus = line.dish_id;
  return say(`${quantity} ${line.name} now.`, `Ab ${quantity} ${line.name}.`);
}

/** Going over a limit the person set is their decision, so ask rather than refuse. */
export function askToRaise({ state }: Turn, dishId: string, name: string, quantity: number, total: number, say: Say): string {
  state.question = { kind: "raise", to: total, dish_id: dishId, quantity };
  return say(`With ${quantity} more ${name} it comes to ${rupees(total)}, over the ${rupees(state.budget ?? total)} you set. Shall I raise the limit to ${rupees(total)}?`, `${quantity} aur ${name} se total ${rupees(total)} ho jayega, aapke ${rupees(state.budget ?? total)} se zyada. Limit ${rupees(total)} kar doon?`);
}

export async function remove(turn: Turn, say: Say): Promise<string> {
  const line = lineFor(turn, turn.u.target, say);
  return typeof line === "string" ? line : removeLine(turn, line, say);
}
async function removeLine({ tools, state }: Turn, line: Line, say: Say): Promise<string> {
  const r = await tools.call<CartView>("update_cart", { dish_id: line.dish_id, quantity: 0 });
  if (!r.ok) return r.message;
  state.focus = null;
  return r.data.items.length ? say(`Removed ${line.name}.`, `${line.name} hata diya.`) : say(`Removed ${line.name}. Your cart is empty. What would you like instead?`, `${line.name} hata diya. Cart khali hai. Ab kya chahiye?`);
}

export async function emptyCart({ tools, cart, state }: Turn) {
  for (const item of cart.items) await tools.call("update_cart", { dish_id: item.dish_id, quantity: 0 });
  state.focus = null;
}

/** Shared words count first, so in place of a paneer biryani another biryani comes before a salad. */
const kinship = (line: Line, d: DishCard) => words(baseName(line.name)).filter((w) => isKindOf(d.name, w)).length + (line.veg_type === d.veg_type ? 0.5 : 0);

/** Replaces one line with something that fits better: another dish, a milder or cheaper one, or one within a new limit. */
export async function swap(turn: Turn, say: Say): Promise<string> {
  const { u, cart, state } = turn;
  const line = lineFor(turn, u.target, say);
  if (typeof line === "string") return line;
  const want = u.wants[0], wanted = want?.query;
  const quantity = want?.quantity ?? line.quantity;
  const goal = wanted ?? aims(turn, say);
  if (!goal) return alternatives({ ...turn, only: line.dish_id }, say); // "change it", without saying to what

  const room = state.budget !== null ? state.budget - (cart.total - line.line_total) : Infinity;
  const sameDish = u.size !== null || u.budget !== null || u.compare === "cheaper"; // a smaller or bigger plate of the same dish is fine here
  const fits = (d: DishCard) => d.id !== line.dish_id && !cart.items.some((i) => i.dish_id === d.id) && d.price * quantity <= room && (state.maxEta === null || d.eta_minutes <= state.maxEta)
    && (wanted ? isKindOf(d.name, wanted) || (want.or ?? []).some((q) => isKindOf(d.name, q)) : sameDish || baseName(d.name) !== baseName(line.name))
    && (!u.size || wanted !== undefined || (d.name.endsWith(`(${u.size})`) && baseName(d.name) === baseName(line.name)))
    && (u.compare !== "milder" || d.spice_level < line.spice_level) && (u.compare !== "hotter" || d.spice_level > line.spice_level) && (u.compare !== "cheaper" || d.price < line.price)
    && (u.spice !== "mild" || d.spice_level <= 1) && (u.spice !== "hot" || d.spice_level >= 3);
  const menu = await menuOf(turn, cart.restaurant!.id);
  const [next] = menu.filter(fits).sort((a, b) => (wanted ? surplus(a.name, wanted, u.size, want?.veg) - surplus(b.name, wanted, u.size, want?.veg) : 0) || kinship(line, b) - kinship(line, a));
  if (!next && u.size && !wanted) return say(`${cart.restaurant!.name} doesn't list a ${u.size.toLowerCase()} ${baseName(line.name)}, so I kept this one.`, `${cart.restaurant!.name} mein ${u.size} ${baseName(line.name)} nahi hai, toh yahi rehne diya.`);
  if (!next) return lookElsewhere(turn, line, wanted, goal, quantity, say);

  const r = await replaceLine(turn, line, next.id, next.price, quantity);
  if (!r.ok) return r.message;
  state.seen.push(next.name);
  return say(`Swapped ${line.name} (spice ${line.spice_level}) for ${quantity > 1 ? `${quantity} ` : ""}${next.name} (spice ${next.spice_level}, ${rupees(next.price)}).`, `${line.name} (teekha ${line.spice_level}) ki jagah ${quantity > 1 ? `${quantity} ` : ""}${next.name} (teekha ${next.spice_level}, ${rupees(next.price)}) daal diya.`);
}

/** Adds before removing, so a failure leaves the cart as it was. With a tight stated limit both may not fit at once. */
export async function replaceLine({ tools, state, cart }: Turn, line: Line, dishId: string, price: number, quantity: number) {
  const drop = () => tools.call<CartView>("update_cart", { dish_id: line.dish_id, quantity: 0 });
  const add = () => tools.call<CartView>("add_to_cart", { dish_id: dishId, quantity });
  const tight = state.budget !== null && cart.total + price * quantity > state.budget;
  const first = await (tight ? drop() : add());
  if (!first.ok) return first;
  const second = await (tight ? add() : drop());
  if (second.ok) state.focus = dishId;
  return second;
}

/** What the replacement has to be, in words: "milder", "vegetarian and under ₹250". */
function aims({ u, state }: Turn, say: Say): string | null {
  const parts = [
    u.compare && (u.compare === "milder" ? say("milder", "kam teekha") : u.compare === "hotter" ? say("spicier", "zyada teekha") : u.compare === "cheaper" ? say("cheaper", "sasta") : say("faster", "jaldi")),
    u.spice && (u.spice === "hot" ? say("spicy", "teekha") : say("mild", "bina teekhe ka")), u.diet && say(u.diet === "veg" ? "vegetarian" : u.diet, u.diet),
    u.size && u.size.toLowerCase(), u.budget !== null && say(`under ${rupees(state.budget!)}`, `${rupees(state.budget!)} ke andar`), u.maxEta !== null && say(`within ${state.maxEta} minutes`, `${state.maxEta} minute mein`),
  ].filter(Boolean);
  return parts.length ? parts.join(say(" and ", " aur ")) : null;
}

async function lookElsewhere(turn: Turn, line: Line, wanted: string | undefined, goal: string, quantity: number, say: Say): Promise<string> {
  const { u, tools, state, cart, user } = turn;
  const kept = say(`${cart.restaurant!.name} has nothing ${wanted ? `like ${goal}` : goal} that suits you, so I kept the ${line.name}.`, `${cart.restaurant!.name} mein ${goal} kuch nahi mila, toh ${line.name} rehne diya.`);
  const limits = {
    max_price: state.budget !== null ? Math.max(1, Math.floor(state.budget / quantity)) : u.compare === "cheaper" ? line.price - 1 : undefined, max_eta_minutes: state.maxEta ?? (u.compare === "faster" ? cart.eta_minutes! - 1 : undefined),
    max_spice: u.compare === "milder" ? line.spice_level - 1 : u.spice === "mild" ? 1 : undefined, min_spice: u.compare === "hotter" ? line.spice_level + 1 : u.spice === "hot" ? 3 : undefined, diet: u.diet ?? undefined, limit: 8,
  };
  state.options = [];
  const kind = words(baseName(line.name)).at(-1)!; // milder than a paneer biryani: another biryani first
  for (const query of wanted ? [`${wanted} ${kind}`, wanted] : [baseName(line.name), kind, undefined]) {
    const { data } = await tools.call<Search>("search_restaurants", { ...limits, query });
    state.options = distinct([...state.options, ...rank(data.restaurants ?? [], query ?? "", user.budget, quantity)]).slice(0, 3);
    if (state.options.length === 3) break;
  }
  state.seen.push(...state.options.map((o) => o.name));
  const exact = wanted !== undefined && state.options.length > 0 && isKindOf(state.options[0]!.name, wanted);
  return state.options.length ? `${kept} ${offerOptions(turn, say, exact ? say("Other places do have it.", "Doosri jagah mil jayega.") : undefined)}` : kept;
}

/** "Keep it under 250", "make it veg", "I need it in 30 minutes": a new limit on an order that is already there. */
export async function refit(turn: Turn, say: Say): Promise<string> {
  const { u, cart, state } = turn;
  const mine = cart.items.filter((i) => !i.for_guest);
  const wrong = mine.find((i) => (u.spice === "hot" && i.spice_level < 3) || (u.spice === "mild" && i.spice_level > 1)
    || (u.diet && u.diet !== "nonveg" && i.veg_type !== "veg" && !(u.diet === "eggetarian" && i.veg_type === "egg")) || (u.size && !i.name.endsWith(`(${u.size})`)));
  const tooMuch = state.budget !== null && cart.total > state.budget, tooSlow = state.maxEta !== null && (cart.eta_minutes ?? 0) > state.maxEta;
  if (!wrong && !tooMuch && !tooSlow && u.size) return say(`This is already the ${u.size.toLowerCase()} one.`, `Yeh pehle se ${u.size} hai.`);
  if (!wrong && !tooMuch && !tooSlow) return u.avoid.length
    ? say(`Noted, nothing with ${u.avoid.map(label).join(" or ")}. Your order is fine as it is.`, `Theek hai, ${u.avoid.map(label).join(" aur ")} bilkul nahi. Aapka order isme pehle se fit hai.`)
    : say("Your order already fits that.", "Aapka order isme pehle se fit hai.");
  const line = wrong ?? (tooMuch && mine.length > 1 ? [...mine].sort((a, b) => b.line_total - a.line_total)[0] : undefined);
  return swap({ ...turn, only: line?.dish_id }, say);
}

/** "Something else", "show me other options": new ideas in the same direction, never the ones already shown. */
export async function alternatives(turn: Turn, say: Say): Promise<string> {
  const { tools, cart, state, user, only } = turn;
  const line = cart.items.find((i) => i.dish_id === (only ?? state.focus)) ?? (cart.items.length === 1 ? cart.items[0] : undefined);
  const limits = { max_price: state.budget ?? undefined, max_eta_minutes: state.maxEta ?? undefined, limit: 20 };
  const shown = [...state.seen, ...state.options.map((o) => o.name), ...cart.items.map((i) => i.name)];
  let found: Option[] = [];
  for (const topic of [state.topic, cart.restaurant && { cuisine: cart.restaurant.cuisine }, {}]) {
    if (!topic) continue;
    const { data } = await tools.call<Search>("search_restaurants", { ...topic, ...limits });
    found = distinct([...found, ...distinct(rank(data.restaurants ?? [], "", user.budget, line?.quantity ?? 1), shown)]).slice(0, 3);
    if (found.length === 3) break;
  }
  if (!found.length) { state.seen = []; return say("Those were all the dishes that fit your limits. Would you like to change one of them?", "Aapki limits mein bas yahi tha. Koi limit badalni hai?"); }
  state.options = found.map((o) => ({ ...o, instead: line?.dish_id }));
  state.seen.push(...found.map((o) => o.name));
  return offerOptions(turn, say, say(`Here are some other ideas: ${listOptions(found)}.`, `Yeh dekho: ${listOptions(found)}.`));
}

/** Facts that answer nearly every question about a dish. */
const facts = (d: { name: string; veg_type: string; allergens: string[]; spice_level: number; price: number }, say: Say) => {
  const kind = { veg: say("vegetarian", "veg"), egg: say("contains egg", "egg wala"), nonveg: say("non-vegetarian", "non-veg") }[d.veg_type];
  const allergens = d.allergens.length ? say(`contains ${d.allergens.map(label).join(", ")}`, `ismein ${d.allergens.map(label).join(", ")} hai`) : say("none of the labelled allergens", "koi labelled allergen nahi");
  return say(`${d.name}: spice ${d.spice_level} of 5, ${kind}, ${allergens}, ${rupees(d.price)} each.`, `${d.name}: teekha ${d.spice_level}/5, ${kind}, ${allergens}, ${rupees(d.price)}.`);
};

/** "Is it gluten free?" deserves a plain answer before the facts. It can only speak for the label. */
function verdict(asked: string[], dishes: { name: string; allergens: string[] }[], say: Say): string {
  if (!asked.length) return "";
  const known = asked.filter(isTracked), unknown = asked.filter((a) => !isTracked(a));
  const hits = known.filter((a) => dishes.some((d) => dishAllergens(d).includes(a))), clear = known.filter((a) => !hits.includes(a));
  return [hits.length && say(`There is ${hits.map(label).join(" and ")} in it.`, `Ismein ${hits.map(label).join(" aur ")} hai.`), clear.length && say(`No ${clear.map(label).join(" or ")} on the label.`, `Label par ${clear.map(label).join(" ya ")} nahi hai.`),
    unknown.length && say(`Menus don't label ${unknown.map(label).join(" or ")}, so I can't be sure about that.`, `Menu mein ${unknown.map(label).join(" ya ")} nahi likha hota, toh pakka nahi keh sakta.`)].filter(Boolean).join(" ") + " ";
}

/** Answers a question about the cart, or about dishes on offer. Null when it is about neither. */
export async function answer(turn: Turn, say: Say): Promise<string | null> {
  const { u, cart, state, tools, user } = turn;
  const about = u.wants.find((w) => isDish(w.query))?.query;
  const named = <T extends { name: string }>(list: T[]) => (about ? list.filter((d) => isKindOf(d.name, about)) : list);
  const picked = state.options[(u.pick ?? 0) - 1];
  const offers = picked ? [picked] : !cart.items.length || (about && !named(cart.items).length) ? named(state.options) : [];
  if (offers.length) {
    state.options = [...state.options]; // still open
    return `${verdict(u.asksAllergens, offers, say)}${offers.map((o) => `${facts(o, say)} ${say(`From ${o.restaurant}, about ${o.eta_minutes} minutes.`, `${o.restaurant} se, lagbhag ${o.eta_minutes} minute.`)}`).join(" ")} ${say("Want one of them?", "Inme se koi chahiye?")}`;
  }
  const lines = named(cart.items);
  if (!lines.length) return null;
  switch (u.asks) {
    case "time": return say(`About ${cart.eta_minutes} minutes from when you order, cooking and delivery together.`, `Order karne ke baad lagbhag ${cart.eta_minutes} minute, pakana aur delivery milakar.`);
    case "price": return `${lines.map((i) => `${i.quantity} ${i.name}: ${rupees(i.line_total)}.`).join(" ")} ${say("There are no extra charges.", "Aur koi charge nahi hai.")}`;
    case "place": {
      const { data } = await tools.call("get_menu", { restaurant_id: cart.restaurant!.id, only_orderable: true });
      const dish = (data.dishes as DishCard[] | undefined)?.find((d) => d.id === lines[0]!.dish_id);
      return say(`It's from ${data.restaurant.name}, a ${data.restaurant.cuisine} place rated ${data.restaurant.rating}, ${data.restaurant.distance_km} km away.${dish ? ` The dish itself is rated ${dish.rating}.` : ""}`, `${data.restaurant.name} se hai, ${data.restaurant.cuisine}, rating ${data.restaurant.rating}, ${data.restaurant.distance_km} km door.${dish ? ` Dish ki rating ${dish.rating} hai.` : ""}`);
    }
    case "safe": {
      const mine = [...new Set([...user.allergens, ...state.avoid])];
      const ok = say(`It fits your ${{ veg: "vegetarian", jain: "Jain", eggetarian: "eggetarian", nonveg: "" }[state.diet ?? user.diet]} diet.`.replace("  ", " "), "Aapki diet ke hisaab se theek hai.");
      return `${mine.length ? verdict(mine, lines, say) : ""}${ok} ${lines.map((i) => facts(i, say)).join(" ")}`;
    }
    case "unlabelled": return `${say("The menus don't say that. Here is what they do say.", "Menu mein yeh nahi likha. Jo likha hai woh yeh hai.")} ${lines.map((i) => facts(i, say)).join(" ")}`;
    default: return `${verdict(u.asksAllergens, lines, say)}${lines.map((i) => facts(i, say)).join(" ")}`;
  }
}
