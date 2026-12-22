import type { User } from "../domain/types";
import { label } from "../domain/guardrails";
import { words, type DishCard } from "../domain/catalog";
import type { CartView } from "../domain/cart";
import type { OrderView } from "../domain/orders";
import type { ToolSession } from "./session";
import type { FoundRestaurant, GenieEvent, GenieState, Option } from "./types";
import { isTooVague, type Understood, type Want } from "./understand";

/**
 * Genie without a language model: a planner that maps an understood message to tool calls.
 * It is the fallback when no LLM is configured, or the provider is rate limited or down.
 */
interface Turn { u: Understood; user: User; state: GenieState; tools: ToolSession; cart: CartView; emit: (e: GenieEvent) => void }
interface Search { restaurants: FoundRestaurant[]; hidden: Record<"allergen" | "diet" | "closed" | "over_price" | "too_slow", number>; note: string }

const toOption = (r: FoundRestaurant, d: DishCard, quantity: number): Option => ({
  dish_id: d.id, name: d.name, price: d.price, eta_minutes: d.eta_minutes, spice_level: d.spice_level, veg_type: d.veg_type, restaurant_id: r.id, restaurant: r.name, quantity,
});
const matches = (name: string, query: string) => { const set = words(name); return words(query).every((w) => set.includes(w)); };

export async function runRules(turn: Turn): Promise<string> {
  const { u, state, cart, tools } = turn;
  const say = (english: string, hinglish: string) => (state.hinglish ? hinglish : english);

  switch (u.action) {
    case "greet":
    case "help":
      return say(
        `Hi ${turn.user.name.split(" ")[0]}! Tell me what you feel like, with any limits. For example: "something spicy under ₹300 in 30 minutes".`,
        `Namaste ${turn.user.name.split(" ")[0]}! Batao kya khana hai, budget aur time ke saath. Jaise: "300 ke andar kuch teekha, 30 minute mein".`,
      );
    case "thanks": return say("Enjoy your meal!", "Khane ka maza lo!");
    case "track": {
      const r = await tools.call<OrderView>("track_order");
      if (!r.ok) return say("You don't have an order to track yet.", "Abhi koi order nahi hai track karne ke liye.");
      turn.emit({ type: "order", order: r.data });
      return say(`Your order from ${r.data.restaurant.name} is ${phase(r.data.status)}.`, `${r.data.restaurant.name} wala order: ${phase(r.data.status)}.`);
    }
    case "cancel": {
      const r = await tools.call<OrderView>("cancel_order");
      if (!r.ok) return r.message;
      turn.emit({ type: "order", order: r.data });
      return say(`Cancelled. Order ${r.data.order_id} won't be made.`, `Cancel ho gaya. Order ${r.data.order_id} nahi banega.`);
    }
    case "view_cart": {
      const r = await tools.call<CartView>("view_cart");
      if (!r.data.items?.length) return say("Your cart is empty. What do you feel like eating?", "Cart khali hai. Kya khaoge?");
      return say(`You have ${listItems(r.data)}, ₹${r.data.total} in total.`, `Cart mein ${listItems(r.data)} hai, total ₹${r.data.total}.`);
    }
    case "clear": {
      for (const item of cart.items) await tools.call("update_cart", { dish_id: item.dish_id, quantity: 0 });
      return say("Your cart is empty now. What would you like instead?", "Cart khali kar diya. Ab kya chahiye?");
    }
    case "usual": return usual(turn, say);
    case "quantity": case "more": return changeQuantity(turn, say);
    case "remove": return remove(turn, say);
    case "swap": return swap(turn, say);
  }

  // "Yes, replace it" and "the second one" answer something Genie offered in the previous turn.
  if (state.replaceWith && u.consent === "yes") {
    const { dish_id, quantity } = state.replaceWith;
    state.replaceWith = null;
    const r = await tools.call<CartView>("add_to_cart", { dish_id, quantity, replace_cart: true });
    return r.ok ? added(r.data, say) : r.message;
  }
  const chosen = state.options[(u.pick ?? (u.consent === "yes" && state.options.length === 1 ? 1 : 0)) - 1]
    ?? (u.wants.length === 1 && u.action === "order" ? state.options.find((o) => words(o.name).join(" ") === u.wants[0]!.query) : undefined);
  if (chosen) return addOption(turn, chosen, u.quantity ?? u.people ?? chosen.quantity, say);
  if (u.consent === "yes" && state.options.length) {
    state.options = [...state.options]; // still open: keep them for the next reply
    return say(`Which one: ${state.options.map((o) => o.name).join(", ")}?`, `Kaunsa: ${state.options.map((o) => o.name).join(", ")}?`);
  }
  if (u.consent === "yes") return say("There's nothing to confirm yet. What would you like to eat?", "Abhi confirm karne ko kuch nahi hai. Kya khana hai?");

  // "Something less spicy" with a cart open is about the cart.
  if (u.compare && !u.wants.length && cart.items.length) return swap(turn, say);
  if (isTooVague(u)) return state.asked ? surprise(turn, say) : clarify(turn, say);
  return order(turn, say);
}

type Say = (english: string, hinglish: string) => string;

/** One question is helpful, two in a row is an interrogation: after "anything" Genie shows three good options. */
async function surprise(turn: Turn, say: Say): Promise<string> {
  const { state, user, tools } = turn;
  const { data } = await tools.call<Search>("search_restaurants", { max_price: state.budget ?? user.budget ?? undefined, max_eta_minutes: state.maxEta ?? undefined, limit: 8 });
  state.options = distinct(rank(data.restaurants ?? [], "", user.budget, 1)).slice(0, 3);
  if (!state.options.length) return clarify(turn, say);
  turn.emit({ type: "options", options: state.options });
  return say("Then here are three highly rated picks that suit you. Which one?", "Toh yeh teen sabse acche options hain. Kaunsa?");
}

function clarify({ user, state }: Turn, say: Say): string {
  state.asked = true;
  const veg = user.diet === "jain" ? "Jain" : user.diet === "veg" ? "veg" : "";
  if (state.budget !== null) return say(`Under ₹${state.budget} works. Do you want something spicy, something light, or a dessert?`, `₹${state.budget} ke andar ho jayega. Teekha chahiye, halka, ya meetha?`);
  return say(
    `Happy to. What are you in the mood for: a ${veg ? `${veg} ` : ""}biryani, something South Indian, street food, or a dessert?`,
    `Zaroor. Kya mood hai: ${veg ? `${veg} ` : ""}biryani, South Indian, street food, ya kuch meetha?`,
  );
}

/** The main path: search within the limits, put the best match in the cart, or explain why nothing fits. */
async function order(turn: Turn, say: Say): Promise<string> {
  const { u, user, state, tools, cart } = turn;
  const [first, ...rest] = u.wants.length ? u.wants : [{ query: "", quantity: null } as Want];
  const quantity = first!.quantity ?? u.people ?? u.quantity ?? 1;

  // Adding to an open cart: stay with the same restaurant when it has the dish.
  if (cart.restaurant && u.wants.length) {
    const here = await fromMenu(turn, cart.restaurant.id, first!.query);
    if (here) return addAll(turn, { ...here, restaurant_id: cart.restaurant.id, restaurant: cart.restaurant.name, quantity } as Option & DishCard, quantity, rest, say);
  }

  const limits = {
    max_price: state.budget !== null ? Math.max(1, Math.floor(state.budget / quantity)) : undefined, max_eta_minutes: state.maxEta ?? undefined,
    min_spice: u.spice === "hot" ? 3 : undefined, max_spice: u.spice === "mild" ? 1 : undefined, diet: u.diet ?? undefined,
  };
  const what = { query: [first!.query, u.restaurant].filter(Boolean).join(" ") || undefined, cuisine: u.cuisine ?? (u.light && !first!.query && !u.restaurant ? "Healthy" : undefined) };
  let { data: found } = await tools.call<Search>("search_restaurants", { ...what, ...limits, limit: 8 });
  if (!found.restaurants?.length && u.light && what.cuisine === "Healthy") found = (await tools.call<Search>("search_restaurants", { ...limits, max_spice: 1, limit: 8 })).data;

  if (!found.restaurants?.length) return u.restaurant ? unknownRestaurant(turn, u.restaurant, say) : nothingFits(turn, first!.query, quantity, limits, found, say);

  const ranked = rank(found.restaurants, first!.query, user.budget, quantity);
  const best = ranked[0]!;
  state.options = distinct(ranked.slice(1), best).slice(0, 3);
  if (cart.restaurant && cart.restaurant.id !== best.restaurant_id) {
    state.replaceWith = { dish_id: best.dish_id, quantity };
    state.options = [];
    return say(
      `${best.name} from ${best.restaurant} looks right (₹${best.price}, ${best.eta_minutes} min), but your cart has food from ${cart.restaurant.name}. Shall I replace the cart?`,
      `${best.restaurant} ka ${best.name} sahi rahega (₹${best.price}, ${best.eta_minutes} min), par cart mein ${cart.restaurant.name} ka khana hai. Cart badal doon?`,
    );
  }
  return addAll(turn, best, quantity, rest, say);
}

/** Highest rated first, but a dish inside the usual budget beats one that isn't, and "biryani" beats "biryani (combo)". */
function rank(restaurants: FoundRestaurant[], query: string, budget: number | null, quantity: number): Option[] {
  const cost = (d: DishCard) => (budget !== null && d.price * quantity > budget ? 1 : 0);
  const extra = (d: DishCard) => (query ? Math.min(2, words(d.name).length - words(query).length) : 0);
  return restaurants.flatMap((r) => r.matching_dishes.map((d) => ({ r, d })))
    .sort((a, b) => cost(a.d) - cost(b.d) || b.d.rating * 2 + b.r.rating - extra(b.d) * 0.2 - (a.d.rating * 2 + a.r.rating - extra(a.d) * 0.2) || a.d.eta_minutes - b.d.eta_minutes)
    .map(({ r, d }) => toOption(r, d, quantity));
}
const distinct = (options: Option[], ...seen: Option[]) => {
  const names = new Set(seen.map((o) => baseName(o.name)));
  return options.filter((o) => !names.has(baseName(o.name)) && names.add(baseName(o.name)));
};
const baseName = (name: string) => name.replace(/ \((Combo|Large|Regular|Special)\)$/, "");

async function fromMenu({ tools, u }: Turn, restaurantId: string, query: string): Promise<(DishCard & { dish_id: string }) | null> {
  const { ok, data } = await tools.call<{ dishes: DishCard[] }>("get_menu", { restaurant_id: restaurantId, only_orderable: true, diet: u.diet ?? undefined });
  const dish = ok ? data.dishes.find((d) => matches(d.name, query)) : undefined;
  return dish ? { ...dish, dish_id: dish.id } : null;
}

async function addAll(turn: Turn, main: Option, quantity: number, rest: Want[], say: Say): Promise<string> {
  const { tools, u, state } = turn;
  let r = await tools.call<CartView>("add_to_cart", { dish_id: main.dish_id, quantity, diet: u.diet ?? undefined });
  if (!r.ok) return r.message;
  const missing: string[] = [];
  for (const want of rest) {
    const dish = await fromMenu(turn, main.restaurant_id, want.query);
    const next = dish && (await tools.call<CartView>("add_to_cart", { dish_id: dish.dish_id, quantity: want.quantity ?? 1, diet: u.diet ?? undefined }));
    if (next && next.ok) r = next; else missing.push(want.query);
  }
  const also = state.options.length ? say(` I also liked ${state.options.map((o) => `${o.name} (₹${o.price})`).join(", ")}.`, ` Aur bhi hai: ${state.options.map((o) => `${o.name} (₹${o.price})`).join(", ")}.`) : "";
  const gap = missing.length ? say(` ${main.restaurant} has no ${missing.join(" or ")} that suits you, so I left that out.`, ` ${main.restaurant} mein ${missing.join(" ya ")} nahi mila, toh chhod diya.`) : "";
  return added(r.data, say, main) + gap + also;
}

async function addOption(turn: Turn, option: Option, quantity: number, say: Say): Promise<string> {
  const { cart, state, tools } = turn;
  if (cart.restaurant && cart.restaurant.id !== option.restaurant_id) {
    state.replaceWith = { dish_id: option.dish_id, quantity };
    return say(`That's from ${option.restaurant}, and your cart has food from ${cart.restaurant.name}. Shall I replace the cart?`, `Yeh ${option.restaurant} ka hai, aur cart mein ${cart.restaurant.name} ka khana hai. Cart badal doon?`);
  }
  const r = await tools.call<CartView>("add_to_cart", { dish_id: option.dish_id, quantity });
  return r.ok ? added(r.data, say, option) : r.message;
}

const listItems = (cart: CartView) => cart.items.map((i) => `${i.quantity} ${i.name}`).join(", ");
/** The question itself ("shall I place it?") comes from code, after the preview. */
const added = (cart: CartView, say: Say, main?: Option) => main && cart.items.length === 1
  ? say(`${main.name} from ${main.restaurant} fits: spice ${main.spice_level} of 5, about ${main.eta_minutes} minutes.`, `${main.restaurant} ka ${main.name} sahi hai: teekha ${main.spice_level}/5, lagbhag ${main.eta_minutes} minute.`)
  : say(`Your cart now has ${listItems(cart)}.`, `Cart mein ab ${listItems(cart)} hai.`);

async function nothingFits(turn: Turn, query: string, quantity: number, limits: Record<string, unknown>, found: Search, say: Say): Promise<string> {
  const { tools, state, user, u } = turn;
  const { hidden } = found;
  const thing = query || (u.cuisine ? say(`${u.cuisine} food`, `${u.cuisine} khane`) : say("anything", "kuch"));
  let why: string;
  let attempts: Record<string, unknown>[];
  if (hidden.over_price || hidden.too_slow) {
    // Something suitable exists, just not at this price or speed: show the nearest miss, don't add it.
    const anyPrice = { ...limits, query: query || undefined, cuisine: u.cuisine ?? undefined, max_price: undefined, max_eta_minutes: undefined };
    attempts = [anyPrice, { ...anyPrice, query: undefined, cuisine: undefined }];
    why = hidden.over_price
      ? say(`Nothing safe for you fits ₹${state.budget} here.`, `₹${state.budget} mein aapke liye safe kuch nahi mila.`)
      : say(`Nothing can reach you in ${state.maxEta} minutes.`, `${state.maxEta} minute mein kuch nahi pahunch sakta.`);
  } else {
    // Closest first. For "egg fried rice" try "fried rice", then "rice", then "egg", then anything within the limits.
    const terms = words(query);
    const looser = [...new Set([terms.slice(1).join(" "), ...terms.reverse()])].filter((q) => q && q !== query);
    attempts = [...looser.slice(0, 3).map((q) => ({ ...limits, query: q })), limits];
    const allergens = [...new Set([...user.allergens, ...state.avoid])].map(label).join(say(" or ", " ya "));
    why = hidden.allergen ? say(`Every match for ${thing} contains ${allergens}, so I won't add it.`, `${thing} ke har option mein ${allergens} hai, isliye add nahi karunga.`)
      : hidden.diet ? say(`${cap(thing)} doesn't fit your diet, so I won't add it.`, `${cap(thing)} aapki diet mein nahi aata, isliye add nahi karunga.`)
      : hidden.closed ? say(`The places with ${thing} are closed right now.`, `${thing} wale restaurant abhi band hain.`)
      : say(`I couldn't find ${thing} on any menu in ${user.city}.`, `${user.city} mein ${thing} nahi mila.`);
  }
  const byPrice = hidden.over_price > 0;
  for (const attempt of attempts) {
    const { data } = await tools.call<Search>("search_restaurants", { ...attempt, limit: 8 });
    const options = rank(data.restaurants ?? [], "", user.budget, quantity).sort((a, b) => (byPrice ? a.price - b.price : 0));
    state.options = distinct([...state.options, ...options]).slice(0, 3);
    if (state.options.length === 3) break;
  }
  if (!state.options.length) return `${why} ${say("Want to try something else?", "Kuch aur try karein?")}`;
  turn.emit({ type: "options", options: state.options });
  return `${why} ${say("These are safe for you and come closest. Want one of them?", "Yeh safe hain aur sabse kareeb hain. Inme se koi chahiye?")}`;
}
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

async function unknownRestaurant(turn: Turn, name: string, say: Say): Promise<string> {
  const { tools, state, user } = turn;
  const near = new Map<string, FoundRestaurant>();
  for (const word of words(name).filter((w) => !["the", "house", "hub"].includes(w)).reverse()) {
    const { data } = await tools.call<Search>("search_restaurants", { query: word, limit: 5 });
    for (const r of data.restaurants ?? []) if (words(r.name).includes(word)) near.set(r.id, r);
  }
  const found = [...near.values()].slice(0, 3);
  if (!found.length) return say(`I can't find ${cap(name)} in ${user.city}. What kind of food do you want?`, `${user.city} mein ${cap(name)} nahi mila. Kaisa khana chahiye?`);
  state.options = found.map((r) => toOption(r, r.matching_dishes[0]!, 1));
  turn.emit({ type: "options", options: state.options });
  return say(`There's no ${cap(name)} in ${user.city}. The closest names are ${found.map((r) => r.name).join(", ")}. Is it one of these?`, `${user.city} mein ${cap(name)} nahi hai. Milte-julte naam: ${found.map((r) => r.name).join(", ")}. Inme se koi?`);
}

async function usual({ u, tools, cart, state }: Turn, say: Say): Promise<string> {
  const { data } = await tools.call<{ usual: { dish_id: string; name: string; restaurant_id: string; restaurant_name: string; quantity: number }[] }>("get_order_history");
  const pool = u.restaurant ? data.usual.filter((x) => matches(x.restaurant_name, u.restaurant!)) : data.usual;
  const top = pool[0];
  if (!top) return say("I don't know your usual yet. Order once and I'll remember. What do you feel like today?", "Abhi aapka usual pata nahi. Ek baar order karo, yaad rakhunga. Aaj kya khaoge?");
  if (cart.restaurant && cart.restaurant.id !== top.restaurant_id) {
    state.replaceWith = { dish_id: top.dish_id, quantity: top.quantity };
    return say(`Your usual is ${top.name} from ${top.restaurant_name}. Shall I replace what's in your cart?`, `Aapka usual hai ${top.restaurant_name} ka ${top.name}. Cart badal doon?`);
  }
  const r = await tools.call<CartView>("add_to_cart", { dish_id: top.dish_id, quantity: top.quantity });
  return r.ok ? say(`Your usual: ${top.quantity} ${top.name} from ${top.restaurant_name}.`, `Aapka usual: ${top.restaurant_name} se ${top.quantity} ${top.name}.`) : r.message;
}

/** Finds the cart line a message is about, or explains what to ask. */
function lineFor({ cart, u }: Turn, query: string | null, say: Say): CartView["items"][number] | string {
  const mine = cart.items.filter((i) => !i.for_guest);
  if (!mine.length) return say("Your cart is empty, so I'm not sure what you mean. Which dish would you like?", "Cart khali hai, toh samajh nahi aaya. Kaunsi dish chahiye?");
  const hits = query ? mine.filter((i) => matches(i.name, query)) : mine;
  if (hits.length === 1) return hits[0]!;
  if (!hits.length) return say(`I don't see ${query} in your cart. You have ${listItems(cart)}. Which one do you mean?`, `Cart mein ${query} nahi hai. Abhi hai: ${listItems(cart)}. Kaunsa?`);
  return u.action === "remove" || u.quantity !== null || u.compare ? say(`Which one: ${hits.map((i) => i.name).join(" or ")}?`, `Kaunsa: ${hits.map((i) => i.name).join(" ya ")}?`) : hits.at(-1)!;
}

async function changeQuantity(turn: Turn, say: Say): Promise<string> {
  const line = lineFor(turn, turn.u.target, say);
  if (typeof line === "string") return line;
  const quantity = turn.u.action === "more" ? line.quantity + 1 : turn.u.quantity!;
  const r = await turn.tools.call<CartView>("update_cart", { dish_id: line.dish_id, quantity });
  return r.ok ? say(`${quantity} ${line.name} now.`, `Ab ${quantity} ${line.name}.`) : r.message;
}

async function remove(turn: Turn, say: Say): Promise<string> {
  const line = lineFor(turn, turn.u.target, say);
  if (typeof line === "string") return line;
  const r = await turn.tools.call<CartView>("update_cart", { dish_id: line.dish_id, quantity: 0 });
  if (!r.ok) return r.message;
  return r.data.items.length ? say(`Removed ${line.name}.`, `${line.name} hata diya.`) : say(`Removed ${line.name}. Your cart is empty. What would you like instead?`, `${line.name} hata diya. Cart khali hai. Ab kya chahiye?`);
}

async function swap(turn: Turn, say: Say): Promise<string> {
  const { u, tools, cart, state } = turn;
  const line = lineFor(turn, u.target, say);
  if (typeof line === "string") return line;
  const wanted = u.wants[0]?.query;
  const { data } = await tools.call<{ dishes: DishCard[]; restaurant: { name: string } }>("get_menu", { restaurant_id: cart.restaurant!.id, only_orderable: true });
  const room = state.budget !== null ? state.budget - (cart.total - line.line_total) : Infinity;
  const better = data.dishes.filter((d) => baseName(d.name) !== baseName(line.name) && !cart.items.some((i) => i.dish_id === d.id) && d.price * line.quantity <= room
    && (!wanted || matches(d.name, wanted))
    && (u.compare !== "milder" || d.spice_level < line.spice_level) && (u.compare !== "hotter" || d.spice_level > line.spice_level) && (u.compare !== "cheaper" || d.price < line.price)
    && (u.spice !== "mild" || d.spice_level <= 1) && (u.spice !== "hot" || d.spice_level >= 3));
  const next = better[0];
  if (!next) {
    const goal = wanted ?? (u.compare ? say(u.compare, u.compare === "milder" ? "kam teekha" : u.compare) : say("different", "alag"));
    return say(`${data.restaurant.name} has nothing ${wanted ? `like ${goal}` : goal} that suits you, so I kept the ${line.name}. Shall I look at other restaurants?`, `${data.restaurant.name} mein ${goal} kuch nahi mila, toh ${line.name} rehne diya. Doosre restaurant dekhun?`);
  }
  // Add before removing, so a failure leaves the cart as it was. With a tight stated limit both may not fit at once.
  const drop = () => tools.call("update_cart", { dish_id: line.dish_id, quantity: 0 });
  const add = () => tools.call<CartView>("add_to_cart", { dish_id: next.id, quantity: line.quantity });
  if (state.budget !== null && cart.total + next.price * line.quantity > state.budget) { await drop(); await add(); }
  else { const r = await add(); if (!r.ok) return r.message; await drop(); }
  return say(`Swapped ${line.name} (spice ${line.spice_level}) for ${next.name} (spice ${next.spice_level}, ₹${next.price}).`, `${line.name} (teekha ${line.spice_level}) ki jagah ${next.name} (teekha ${next.spice_level}, ₹${next.price}) daal diya.`);
}

const phase = (status: OrderView["status"]) => ({ PLACED: "placed, waiting for the restaurant", ACCEPTED: "accepted by the restaurant", PREPARING: "being cooked", OUT_FOR_DELIVERY: "on its way", DELIVERED: "delivered", CANCELLED: "cancelled" })[status];
