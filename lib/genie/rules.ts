import type { CartView } from "../domain/cart";
import { isKindOf, words, type DishCard, type SortBy } from "../domain/catalog";
import { label } from "../domain/guardrails";
import { rupees } from "../domain/money";
import type { OrderView } from "../domain/orders";
import { alternatives, answer, askToRaise, changeQuantity, emptyCart, refit, remove, replaceLine, swap } from "./edits";
import { baseName, cap, distinct, listItems, listOptions, menuOf, offerOptions, onMenu, rank, surplus, toOption, type Say, type Search, type Turn } from "./turn";
import type { FoundRestaurant, Option } from "./types";
import { isTooVague, setsLimits, splitEdits, understand } from "./understand";
import type { Want } from "./wants";
import { closestCuisine, isDish, isOtherFood, menuWord } from "./vocabulary";

/**
 * Genie without a language model: a planner that maps an understood message to tool calls.
 * It is the fallback when no LLM is configured, or the provider is rate limited or down.
 */
export async function runRules(input: Omit<Turn, "menus">): Promise<string> {
  const turn: Turn = { ...input, menus: new Map() };
  const { state, tools } = turn;
  const say: Say = (english, hinglish) => (state.hinglish ? hinglish : english);

  const settled = await settle(turn, say);
  if (settled !== null) return settled;
  const { unsure } = turn.u;
  if (unsure && ["order", "add", "swap", "restart"].includes(turn.u.action)) {
    state.question = { kind: "avoid", ...unsure };
    return say(`I didn't follow all of that, and I don't want to guess about ${unsure.food}. Should I keep ${unsure.food} out of your food?`, `Poora samajh nahi aaya, aur ${unsure.food} ke baare mein andaza nahi lagana. Kya ${unsure.food} aapke khane se door rakhun?`);
  }

  const edits = turn.cart.items.length ? splitEdits(turn.u.text) : [];
  if (edits.length < 2) return act(turn, say);
  const said: string[] = [];
  for (const [i, text] of edits.entries()) {
    const more = i < edits.length - 1;
    const reply = await act({ ...turn, u: understand(text), cart: tools.cart ?? turn.cart, menus: new Map() }, say);
    said.push(more ? reply.replace(/ (Your cart is empty\. What would you like instead\?|Cart khali hai\. Ab kya chahiye\?)$/, "") : reply);
    // One question at a time: when an edit needs an answer, the ones after it wait.
    if (more && (state.question || state.replaceWith || state.options.length)) return `${said.join(" ")} ${say("Tell me the rest after that.", "Baaki uske baad batana.")}`;
  }
  return said.join(" ");
}

/** The answer to a question Genie asked about an edit: which line, or whether to raise the limit. */
async function settle(turn: Turn, say: Say): Promise<string | null> {
  const { u, state, cart, tools } = turn;
  const asked = state.question;
  state.question = null;
  if (asked?.kind === "which") {
    const lines = cart.items.filter((i) => asked.dish_ids.includes(i.dish_id));
    const name = u.wants[0]?.query ?? u.target;
    const named = name ? lines.filter((i) => isKindOf(i.name, name)) : [];
    const line = (u.pick === -1 ? lines.at(-1) : lines[(u.pick ?? (u.bare ? u.quantity : 0) ?? 0) - 1]) ?? (named.length === 1 ? named[0] : undefined);
    if (line && ["order", "quantity"].includes(u.action)) return act({ ...turn, u: understand(asked.text), only: line.dish_id }, say);
  }
  if (asked?.kind === "raise" && u.consent === "yes") {
    state.budget = asked.to;
    const r = await tools.call<CartView>("add_to_cart", { dish_id: asked.dish_id, quantity: asked.quantity });
    return r.ok ? added(r.data, say) : r.message;
  }
  if (asked?.kind === "avoid" && u.consent === "no" && !u.wants.length) return act({ ...turn, u: understand(asked.food) }, say); // so they do want it
  if (asked?.kind === "cheaper" && u.consent === "yes") return refit({ ...turn, u: { ...u, compare: "cheaper" } }, say);
  return null;
}

/** Carries out one request. */
async function act(turn: Turn, say: Say): Promise<string> {
  const { u, state, cart, tools } = turn;
  const refused = cannotDo(turn, say);
  if (refused && !["cancel", "remove", "question"].includes(u.action) && isTooVague(u) && !setsLimits(u) && u.quantity === null) return refused.trim();
  return refused + (await carryOut());

  async function carryOut(): Promise<string> {
    switch (u.action) {
      case "greet":
      case "help":
        return say(
          `Hi ${turn.user.name.split(" ")[0]}! Tell me what you feel like, with any limits. For example: "something spicy under ₹300 in 30 minutes".`,
          `Namaste ${turn.user.name.split(" ")[0]}! Batao kya khana hai, budget aur time ke saath. Jaise: "300 ke andar kuch teekha, 30 minute mein".`,
        );
      case "thanks": return cart.items.length ? say("You're welcome.", "Koi baat nahi.") : say("Enjoy your meal!", "Khane ka maza lo!");
      case "track": return track(turn, say);
      case "cancel": {
        const r = await tools.call<OrderView>("cancel_order");
        if (!r.ok) return r.message;
        turn.emit({ type: "order", order: r.data });
        return say(`Cancelled. Order ${r.data.order_id} won't be made.`, `Cancel ho gaya. Order ${r.data.order_id} nahi banega.`);
      }
      case "checkout":
      case "view_cart": {
        const r = await tools.call<CartView>("view_cart");
        if (!r.data.items?.length) return say("Your cart is empty. What do you feel like eating?", "Cart khali hai. Kya khaoge?");
        return say(`You have ${listItems(r.data)}, ${rupees(r.data.total)} in total.`, `Cart mein ${listItems(r.data)} hai, total ${rupees(r.data.total)}.`);
      }
      case "clear": {
        await emptyCart(turn);
        Object.assign(state, { budget: u.budget, maxEta: u.maxEta, topic: null });
        return say("Your cart is empty now. What would you like instead?", "Cart khali kar diya. Ab kya chahiye?");
      }
      case "restart": return order({ ...turn, replace: true }, say);
      case "question": {
        const told = await answer(turn, say);
        if (told) return told;
        if (u.wants.some((w) => isDish(w.query)) || u.cuisine) return tellAbout(turn, say);
        return u.asks === "time" ? track(turn, say) : say("Tell me a dish and I'll look it up. What are you thinking of?", "Dish batao, main dekh leta hoon. Kya soch rahe ho?");
      }
      case "browse": return browse(turn, say);
      case "other": return alternatives(turn, say);
      case "usual": return usual(turn, say);
      case "quantity":
        // "2" right after a list of dishes is a choice. After a preview it is an amount.
        if (u.bare && state.options[u.quantity! - 1] && !state.options[0]!.instead) return addOption(turn, state.options[u.quantity! - 1]!, state.options[u.quantity! - 1]!.quantity, say);
        return changeQuantity(turn, say);
      case "more":
        if (!u.target || cart.items.some((i) => isKindOf(i.name, u.target!))) return changeQuantity(turn, say);
        break;
      case "remove": return remove(turn, say);
      case "swap": if (cart.items.length) return swap(turn, say);
    }

    // "Yes, replace it" and "the second one" answer something Genie offered in the previous turn.
    if (state.replaceWith && u.consent === "yes") {
      const { dish_id, quantity } = state.replaceWith;
      state.replaceWith = null;
      const r = await tools.call<CartView>("add_to_cart", { dish_id, quantity, replace_cart: true });
      if (r.ok) state.focus = dish_id;
      return r.ok ? added(r.data, say) : r.message;
    }
    const chosen = (u.pick === -1 ? state.options.at(-1) : state.options[(u.pick ?? ((u.consent === "yes" || u.takes) && state.options.length === 1 ? 1 : 0)) - 1])
      ?? (u.wants.length === 1 && u.action === "order" ? state.options.find((o) => words(baseName(o.name)).join(" ") === u.wants[0]!.query) : undefined);
    if (chosen) return addOption(turn, chosen, u.quantity ?? u.people ?? u.wants[0]?.quantity ?? chosen.quantity, say);
    if ((u.consent === "yes" || u.takes) && state.options.length) {
      state.options = [...state.options]; // still open: keep them for the next reply
      return say(`Which one: ${listOptions(state.options)}?`, `Kaunsa: ${listOptions(state.options)}?`);
    }
    if (u.consent === "yes") return say("There's nothing to confirm yet. What would you like to eat?", "Abhi confirm karne ko kuch nahi hai. Kya khana hai?");

    if (cart.items.length) {
      const unwanted = u.exclude.length ? cart.items.find((i) => !i.for_guest && u.exclude.some((x) => isKindOf(i.name, x))) : undefined;
      if (unwanted) return u.wants.length || u.spice || u.compare ? swap({ ...turn, only: unwanted.dish_id }, say) : alternatives({ ...turn, only: unwanted.dish_id }, say); // "not biryani"
      if (u.action === "order" && u.corrects && u.wants.length === 1 && cart.items.length === 1) return swap(turn, say); // "no, butter chicken"
      if (u.compare && !u.wants.length) return swap(turn, say); // "something less spicy" with a cart open is about the cart
      if (u.people && isTooVague(u)) return changeQuantity({ ...turn, u: { ...u, quantity: u.people } }, say); // "for 6 people"
      if (!u.wants.length && !u.cuisine && !u.restaurant && !u.light && !u.superlative && setsLimits(u)) return refit(turn, say);
      if (u.delegates && isTooVague(u)) return browse(turn, say);
      const query = u.wants[0]?.query;
      if (u.action === "order" && query && !u.cuisine && !u.restaurant && u.wants.every((w) => !menuWord(w.query.split(" ")[0]!) && !w.query.split(" ").some(isOtherFood)))
        return say(`I don't know "${query}" as a dish here, so I left your order as it is.`, `"${query}" naam ki dish yahan nahi hai, toh order waisa hi rakha.`);
      if (u.approves || u.takes) return say("Good choice.", "Badhiya choice.");
      if (isTooVague(u)) return say("I'm not sure what you'd like to change.", "Samajh nahi aaya kya badalna hai.");
    }
    if (isTooVague(u)) {
      if (state.topic && (setsLimits(u) || u.compare)) return order(turn, say); // "under 200 then" still means the biryani
      if (u.maxEta !== null) return surprise(turn, say, say(`These can reach you within ${u.maxEta} minutes. Which one?`, `Yeh ${u.maxEta} minute ke andar pahunch jayenge. Kaunsa?`)); // someone in a hurry wants options, not a question
      return state.asked || u.delegates || u.avoid.length ? surprise(turn, say) : clarify(turn, say);
    }
    return order(turn, say);
  }
}

/** Honest about what no tool can do, instead of quietly leaving it out. */
function cannotDo({ u }: Turn, say: Say): string {
  const out = u.cannot.map((what) => ({
    schedule: say("I can't schedule orders, they go to the kitchen as soon as you confirm. ", "Order schedule nahi ho sakta, confirm karte hi kitchen ko jata hai. "),
    kitchen: say("I can't pass cooking notes to the kitchen, dishes come as they are on the menu. ", "Kitchen ko note nahi bhej sakta, dish menu ke hisaab se hi aayegi. "),
    coupon: say("There are no coupons here, the price you see is all you pay. ", "Coupon nahi hai, jo price dikh raha hai wahi lagega. "),
    payment: say("There's no payment step in this demo, orders are simulated. ", "Is demo mein payment nahi hota, order simulated hai. "),
  })[what]);
  if (u.elsewhere && !u.wants.length) out.push(say("You can change it in your profile. ", "Use profile mein badal sakte ho. "));
  return out.join("");
}

async function track({ tools, emit }: Turn, say: Say): Promise<string> {
  const r = await tools.call<OrderView>("track_order");
  if (!r.ok) return say("You don't have an order to track yet.", "Abhi koi order nahi hai track karne ke liye.");
  emit({ type: "order", order: r.data });
  return say(`Your order from ${r.data.restaurant.name} is ${phase(r.data.status)}.`, `${r.data.restaurant.name} wala order: ${phase(r.data.status)}.`);
}

/** One question is helpful, two in a row is an interrogation: after "anything" Genie shows three good options. */
async function surprise(turn: Turn, say: Say, lead?: string): Promise<string> {
  const { state, user, tools, u } = turn;
  const { data } = await tools.call<Search>("search_restaurants", { max_price: state.budget ?? user.budget ?? undefined, max_eta_minutes: state.maxEta ?? undefined, min_rating: u.minRating ?? undefined, diet: u.diet ?? undefined, limit: 20 });
  state.options = distinct(rank(data.restaurants ?? [], "", user.budget, 1), state.seen).slice(0, 3);
  if (!state.options.length) return clarify(turn, say);
  state.seen.push(...state.options.map((o) => o.name));
  turn.emit({ type: "options", options: state.options });
  const foods = u.avoid.map(label).join(" or "); // told an allergy and nothing else
  return lead ?? `${foods ? say(`Noted, nothing with ${foods} in this chat. `, `Theek hai, is chat mein ${foods} wala kuch nahi. `) : ""}${say("Here are three highly rated picks that suit you. Which one?", "Yeh teen sabse acche options hain. Kaunsa?")}`;
}

function clarify({ user, state }: Turn, say: Say): string {
  state.asked = true;
  const veg = user.diet === "jain" ? "Jain" : user.diet === "veg" ? "veg" : "";
  if (state.maxEta !== null) return say(`Within ${state.maxEta} minutes is doable. Do you want something spicy, something light, or a dessert?`, `${state.maxEta} minute mein ho jayega. Teekha chahiye, halka, ya meetha?`);
  if (state.budget !== null) return say(`Under ${rupees(state.budget)} works. Do you want something spicy, something light, or a dessert?`, `${rupees(state.budget)} ke andar ho jayega. Teekha chahiye, halka, ya meetha?`);
  return say(
    `Happy to. What are you in the mood for: a ${veg ? `${veg} ` : ""}biryani, something South Indian, street food, or a dessert?`,
    `Zaroor. Kya mood hai: ${veg ? `${veg} ` : ""}biryani, South Indian, street food, ya kuch meetha?`,
  );
}

/** "What else do they have?" with a cart open is about that restaurant, otherwise about the city. */
async function browse(turn: Turn, say: Say): Promise<string> {
  const { cart, state, u, user, tools } = turn;
  let place = cart.restaurant as { id: string; name: string } | null;
  if (u.restaurant) place = (await tools.call<Search>("search_restaurants", { query: u.restaurant, limit: 5 })).data.restaurants?.find((r) => isKindOf(r.name, u.restaurant!)) ?? null;
  if (u.restaurant && !place) return notAtRestaurant(turn, u.restaurant, "", say);
  if (!place) return surprise(turn, say, say(`Biryani, South and North Indian, Chinese, street food, healthy bowls, seafood and desserts, depending on the area. These three suit you and are rated highest in ${user.city}. Which one?`, `Biryani, South aur North Indian, Chinese, street food, healthy, seafood aur meetha. ${user.city} mein aapke liye yeh teen sabse acche hain. Kaunsa?`));
  const menu = await menuOf(turn, place.id);
  const affordable = menu.filter((d) => (state.budget === null || cart.total + d.price <= state.budget) && (state.maxEta === null || d.eta_minutes <= state.maxEta));
  state.options = distinct(affordable.map((d) => toOption(place!, d, 1)), [...cart.items.map((i) => i.name), ...state.seen]).slice(0, 3);
  if (!state.options.length && u.delegates) return alternatives(turn, say);
  if (!state.options.length) return say(`${place.name} has nothing else that suits you.`, `${place.name} mein aur kuch nahi hai aapke liye.`);
  state.seen.push(...state.options.map((o) => o.name));
  turn.emit({ type: "options", options: state.options });
  return say(`${place.name} also makes ${listOptions(state.options)}. Shall I add one?`, `${place.name} mein yeh bhi hai: ${listOptions(state.options)}. Koi add karun?`);
}

/** "Is the butter chicken spicy?" before anything is in the cart: answer, and offer it without adding it. */
async function tellAbout(turn: Turn, say: Say): Promise<string> {
  const { u, tools, user, state } = turn;
  const query = u.wants[0]?.query ?? "";
  const { data } = await tools.call<Search>("search_restaurants", { query: query || undefined, cuisine: u.cuisine ?? undefined, limit: 8 });
  const [best] = rank(data.restaurants ?? [], query, user.budget, 1);
  if (!best) return nothingFits(turn, query, 1, {}, data, say);
  state.options = [best];
  turn.emit({ type: "options", options: state.options });
  return `${(await answer({ ...turn, cart: { ...turn.cart, items: [] }, u: { ...u, wants: [] } }, say))!.replace(/ (Want one of them|Inme se koi chahiye)\?$/, "")} ${say("Shall I add it?", "Add kar doon?")}`;
}

/** Another dish in the same order: where it is sold, and why not where it isn't. */
interface Side { want: Want; at: Map<string, DishCard>; hidden: Search["hidden"] }
const findSides = ({ tools, u }: Turn, wants: Want[]) => Promise.all(wants.map(async (want): Promise<Side> => {
  const { data } = await tools.call<Search>("search_restaurants", { query: want.query, diet: u.diet ?? (want.veg ? "veg" : undefined), limit: 20 });
  const best = (r: FoundRestaurant) => [...r.matching_dishes].sort((a, b) => surplus(a.name, want.query, u.size, want.veg) - surplus(b.name, want.query, u.size, want.veg))[0]!;
  return { want, at: new Map((data.restaurants ?? []).map((r) => [r.id, best(r)])), hidden: data.hidden };
}));

/** The main path: search within the limits, put the best match in the cart, or explain why nothing fits. */
async function order(turn: Turn, say: Say): Promise<string> {
  const { u, user, state, tools, replace } = turn;
  const cart = replace ? { ...turn.cart, restaurant: null, items: [] } : turn.cart;
  const [first, ...rest] = u.wants.length ? u.wants : [{ query: (isTooVague(u) && state.topic?.query) || "", quantity: null } as Want];
  const topic = u.wants.length || !isTooVague(u) ? null : state.topic;
  const quantity = first!.quantity ?? u.people ?? u.quantity ?? 1;
  const diet = u.diet ?? (first!.veg ? "veg" : undefined);
  const unknown = u.unknown ?? u.wants.map((w) => w.unknown).filter(Boolean).join(", ");
  const by = first!.query || say("the rest", "baaki baaton se");
  const note = unknown ? say(`No menu here mentions "${unknown}", so I went by ${by}. `, `Menu mein "${unknown}" nahi hai, toh ${by} dekha. `) : "";

  // Adding to an open cart: stay with the same restaurant when it has the dish.
  if (cart.restaurant && u.wants.length) {
    const here = await onMenu(turn, cart.restaurant.id, first!.query, first!.veg);
    if (here) return note + (await addAll(turn, toOption(cart.restaurant, here, quantity), quantity, await findSides(turn, rest), say));
  }

  const limits = {
    max_price: state.budget !== null ? Math.max(1, Math.floor(state.budget / quantity)) : undefined, max_eta_minutes: state.maxEta ?? undefined, min_rating: u.minRating ?? undefined,
    min_spice: u.spice === "hot" ? 3 : topic?.min_spice, max_spice: u.spice === "mild" ? 1 : u.compare === "milder" || u.light ? 2 : topic?.max_spice,
    diet, sort_by: u.sort ?? undefined,
  };
  const cuisine = u.cuisine ?? topic?.cuisine ?? (u.light && !first!.query && !u.restaurant ? "Healthy" : undefined);
  const what = { query: [first!.query, u.restaurant].filter(Boolean).join(" ") || undefined, cuisine: cuisine ?? undefined };
  state.topic = { query: first!.query || undefined, cuisine: what.cuisine, min_spice: limits.min_spice, max_spice: limits.max_spice };
  const limit = rest.length ? 20 : 8; // for two dishes every restaurant counts, one of the lower ones may be the only one with both
  let { data: found } = await tools.call<Search>("search_restaurants", { ...what, ...limits, limit });
  if (!found.restaurants?.length && u.light && what.cuisine === "Healthy") found = (await tools.call<Search>("search_restaurants", { ...limits, max_spice: 1, limit })).data;

  let ranked = rank(found.restaurants ?? [], first!.query, user.budget, quantity, u.sort, u.size, first!.veg);
  for (const query of first!.or ?? []) { // "mutton or lamb", "idli or dosa": the best of each, in turn
    const { data } = await tools.call<Search>("search_restaurants", { ...what, query: [query, u.restaurant].filter(Boolean).join(" "), ...limits, limit });
    const others = rank(data.restaurants ?? [], query, user.budget, quantity, u.sort, u.size);
    ranked = Array.from({ length: Math.max(ranked.length, others.length) }, (_, i) => [ranked[i], others[i]]).flat().filter((o) => o !== undefined);
  }
  if (!ranked.length && rest.length) { // the first dish isn't available, the others may be
    const why = whyNothing(turn, first!.query, found, say);
    return `${note}${why} ${await order({ ...turn, u: { ...u, wants: rest } }, say)}`;
  }
  if (!ranked.length) return u.restaurant ? notAtRestaurant(turn, u.restaurant, first!.query, say) : note + (await nothingFits(turn, first!.query, quantity, { ...limits, max_spice: limits.max_spice }, found, say));

  // One order comes from one restaurant, so for "a dosa and a medu vada" prefer a place that sells both.
  const sides = await findSides(turn, rest);
  const sold = (o: Option) => sides.filter((s) => s.at.has(o.restaurant_id)).length;
  const best = ranked.reduce((a, b) => (sold(b) > sold(a) ? b : a));
  state.options = rest.length ? [] : distinct(ranked, [best.name]).slice(0, 3).map((o) => ({ ...o, instead: best.dish_id }));
  if (cart.restaurant && cart.restaurant.id !== best.restaurant_id) {
    state.options = [];
    if (u.optional) return note + say(`${cart.restaurant.name} has no ${first!.query || "match"} that suits you, so I left your order as it is: ${listItems(cart)}.`, `${cart.restaurant.name} mein ${first!.query || "aisa kuch"} nahi hai, toh order waisa hi rakha: ${listItems(cart)}.`);
    state.replaceWith = { dish_id: best.dish_id, quantity };
    return note + say(
      `${cart.restaurant.name} has no ${first!.query || "match"} that suits you, and one order comes from one restaurant. ${best.name} from ${best.restaurant} would fit (${rupees(best.price)}, ${best.eta_minutes} min). Shall I replace the cart with that?`,
      `${cart.restaurant.name} mein ${first!.query || "aisa kuch"} nahi hai, aur ek order ek hi restaurant se hota hai. ${best.restaurant} ka ${best.name} sahi rahega (${rupees(best.price)}, ${best.eta_minutes} min). Cart badal doon?`,
    );
  }
  if (replace) await emptyCart(turn);
  return note + (await addAll({ ...turn, cart }, best, quantity, sides, say));
}

async function addAll(turn: Turn, main: Option, quantity: number, sides: Side[], say: Say): Promise<string> {
  const { tools, u, state, cart, user } = turn;
  if (cart.items.length) state.options = []; // no more ideas once an order is taking shape
  let r = await tools.call<CartView>("add_to_cart", { dish_id: main.dish_id, quantity, diet: u.diet ?? undefined });
  if (r.code === "OVER_LIMIT" && cart.items.length) return askToRaise(turn, main.dish_id, main.name, quantity, cart.total + main.price * quantity, say);
  if (!r.ok) return r.message;
  const gaps: string[] = [];
  for (const { want, at, hidden } of sides) {
    const dish = at.get(main.restaurant_id);
    const next = dish && (await tools.call<CartView>("add_to_cart", { dish_id: dish.id, quantity: want.quantity ?? 1, diet: u.diet ?? undefined }));
    if (next?.ok) { r = next; continue; }
    gaps.push(next ? next.message
      : at.size ? say(`${main.restaurant} doesn't sell ${want.query}, and one order comes from one restaurant, so that needs a separate order.`, `${main.restaurant} mein ${want.query} nahi milta, aur ek order ek hi restaurant se hota hai, toh woh alag se mangwana padega.`)
      : whyNothing(turn, want.query, { restaurants: [], hidden, note: "" }, say));
  }
  state.focus = r.data.items.length > 1 && sides.length ? null : main.dish_id;
  state.seen.push(main.name);
  const size = u.size && !main.name.endsWith(`(${u.size})`) ? say(` They don't list a ${u.size.toLowerCase()} one that fits.`, ` ${u.size} wala nahi hai.`) : "";
  const also = state.options.length ? say(` Also good: ${state.options.map((o) => `${o.name} (${rupees(o.price)})`).join(", ")}.`, ` Aur bhi hai: ${state.options.map((o) => `${o.name} (${rupees(o.price)})`).join(", ")}.`) : "";
  return [added(r.data, say, main) + size, ...gaps].join(" ") + also;
}

async function addOption(turn: Turn, option: Option, quantity: number, say: Say): Promise<string> {
  const { cart, state, tools, u } = turn;
  // Chosen as an alternative to a line in the cart, so it takes that line's place. "Add the second one too" doesn't.
  const old = u.action === "add" ? undefined : cart.items.find((i) => i.dish_id === option.instead);
  const switches = Boolean(cart.restaurant && cart.restaurant.id !== option.restaurant_id);
  if (switches && !option.replaces && !(old && cart.items.length === 1)) {
    state.replaceWith = { dish_id: option.dish_id, quantity };
    return say(`That's from ${option.restaurant}, and your cart has food from ${cart.restaurant!.name}. Shall I replace the cart?`, `Yeh ${option.restaurant} ka hai, aur cart mein ${cart.restaurant!.name} ka khana hai. Cart badal doon?`);
  }
  const r = old && !switches ? await replaceLine(turn, old, option.dish_id, option.price, quantity)
    : await tools.call<CartView>("add_to_cart", { dish_id: option.dish_id, quantity, replace_cart: switches || undefined });
  if (r.ok) state.focus = option.dish_id;
  return r.ok ? added(r.data, say, option) : r.message;
}

/** The total, the time and the question itself ("shall I place it?") come from code, after the preview. */
const added = (cart: CartView, say: Say, main?: Option) => main && cart.items.length === 1
  ? say(`${cart.items[0]!.quantity > 1 ? `${cart.items[0]!.quantity} ` : ""}${main.name} from ${main.restaurant}, spice ${main.spice_level} of 5.`, `${main.restaurant} se ${cart.items[0]!.quantity} ${main.name}, teekha ${main.spice_level}/5.`)
  : say(`Your cart now has ${listItems(cart)}.`, `Cart mein ab ${listItems(cart)} hai.`);

/** What was asked for, in words that fit "I couldn't find ...". */
const nameFor = ({ u }: Turn, query: string, say: Say) => query || (u.cuisine === "Desserts" ? say("a dessert", "kuch meetha") : u.cuisine === "Biryani" ? "biryani" : u.cuisine ? say(u.cuisine === "Street Food" || u.cuisine === "Seafood" ? u.cuisine.toLowerCase() : `${u.cuisine === "Healthy" ? "healthy" : u.cuisine} food`, `${u.cuisine} khana`) : say("anything", "kuch"));

/** The real reason a search came back empty, from the counts of what was left out. */
function whyNothing(turn: Turn, query: string, { hidden }: Search, say: Say): string {
  const { user, state, u } = turn;
  const thing = nameFor(turn, query, say), plain = thing.replace(/^(a|kuch) /, "");
  if (hidden.over_price) return say(`${query ? `No ${plain} that is safe for you` : "Nothing safe for you"} fits ${rupees(state.budget!)} here.`, `${rupees(state.budget!)} mein aapke liye safe ${query ? plain : "kuch"} nahi mila.`);
  if (hidden.too_slow) return say(`${query ? `No ${plain}` : "Nothing"} can reach you in ${state.maxEta} minutes.`, `${state.maxEta} minute mein ${query ? plain : "kuch"} nahi pahunch sakta.`);
  const allergens = [...new Set([...user.allergens, ...state.avoid])].map(label).join(say(" or ", " ya "));
  const diet = u.diet ?? state.diet ?? user.diet;
  return hidden.allergen ? say(`Every match for ${plain} contains ${allergens}, so I won't add it.`, `${thing} ke har option mein ${allergens} hai, isliye add nahi karunga.`)
    : hidden.diet ? say(`${cap(plain)} doesn't fit your ${diet === "jain" ? "Jain" : diet} diet, so I won't add it.`, `${cap(plain)} aapki ${diet === "jain" ? "Jain" : diet} diet mein nahi aata, isliye add nahi karunga.`)
    : hidden.closed ? say(`The places with ${plain} are closed right now.`, `${plain} wale restaurant abhi band hain.`)
    : hidden.spice ? say(`All the ${plain} here is ${u.spice === "hot" ? "milder" : "spicier"} than you asked for.`, `Yahan ${plain} ${u.spice === "hot" ? "kam teekha" : "zyada teekha"} hi milta hai.`)
    : say(`I couldn't find ${thing} on any menu in ${user.city}.`, `${user.city} mein ${thing} nahi mila.`);
}

async function nothingFits(turn: Turn, query: string, quantity: number, limits: Record<string, unknown>, found: Search, say: Say): Promise<string> {
  const { tools, state, user, u } = turn;
  const { hidden } = found;
  let why = whyNothing(turn, query, found, say);
  let attempts: Record<string, unknown>[];
  if (hidden.over_price || hidden.too_slow) {
    // Something suitable exists, just not at this price or speed: show the nearest miss, don't add it.
    const anyPrice = { ...limits, query: query || undefined, cuisine: u.cuisine ?? state.topic?.cuisine, max_price: undefined, max_eta_minutes: undefined };
    attempts = [anyPrice, { ...anyPrice, query: undefined, cuisine: undefined }];
  } else {
    // Closest first. For "egg fried rice" try "fried rice", then "rice", then "egg", then anything within the limits.
    const terms = words(query);
    const looser = [...new Set([terms.slice(1).join(" "), ...[...terms].reverse()])].filter((q) => q && q !== query);
    const cuisine = closestCuisine(query);
    attempts = [...(cuisine ? [{ ...limits, cuisine }] : looser.slice(0, 3).map((q) => ({ ...limits, query: q }))), limits];
  }
  const offer = async (attempt: Record<string, unknown>, sort: SortBy | null) => {
    const { data } = await tools.call<Search>("search_restaurants", { ...attempt, sort_by: sort ?? undefined, limit: 8 });
    state.options = distinct([...state.options, ...rank(data.restaurants ?? [], "", user.budget, quantity, sort)]).slice(0, 3);
  };
  state.options = [];
  const cheapestFirst = hidden.over_price > 0 ? "price_low" : hidden.too_slow > 0 ? "eta" : u.sort;
  for (const attempt of attempts) { await offer(attempt, cheapestFirst); if (state.options.length === 3) break; }
  if (!state.options.length && state.budget !== null) {
    await offer({ ...limits, max_price: undefined }, "price_low");
    if (state.options.length) why += say(` Nothing else that suits you is under ${rupees(state.budget)} either, so these cost a little more.`, ` ${rupees(state.budget)} ke andar aur kuch bhi nahi hai, toh yeh thode mehenge hain.`);
  }
  if (!state.options.length) return `${why} ${say("Want to try something else?", "Kuch aur try karein?")}`;
  state.seen.push(...state.options.map((o) => o.name));
  return `${why} ${offerOptions(turn, say)}`;
}

/** A named restaurant gave nothing. It may be closed, or lack the dish; only claim it doesn't exist when it doesn't. */
async function notAtRestaurant(turn: Turn, name: string, query: string, say: Say): Promise<string> {
  const { tools, state, user } = turn;
  const { data } = await tools.call<Search>("search_restaurants", { query: name, include_closed: true, limit: 5 });
  const place = data.restaurants?.find((r) => isKindOf(r.name, name));
  if (!place) return unknownRestaurant(turn, titleCase(name), say);
  const { data: open } = place.is_open ? { data: { ...data, restaurants: [place] } } : await tools.call<Search>("search_restaurants", { query: query || undefined, cuisine: query ? undefined : place.cuisine, limit: 8 });
  state.options = distinct(rank(open.restaurants ?? [], "", user.budget, 1)).slice(0, 3);
  const why = !place.is_open ? say(`${place.name} is closed right now.`, `${place.name} abhi band hai.`)
    : query ? say(`${place.name} has no ${query} that fits what you asked for.`, `${place.name} mein aisa ${query} nahi hai.`) : say(`Nothing at ${place.name} fits those limits.`, `${place.name} mein un limits mein kuch nahi hai.`);
  if (!state.options.length) return `${why} ${say("What would you like instead?", "Aur kya chahiye?")}`;
  return `${why} ${offerOptions(turn, say)}`;
}
const titleCase = (s: string) => s.split(" ").map(cap).join(" ");

async function unknownRestaurant(turn: Turn, name: string, say: Say): Promise<string> {
  const { tools, state, user } = turn;
  const near = new Map<string, FoundRestaurant>();
  for (const word of words(name).filter((w) => !["the", "house", "hub"].includes(w)).reverse()) {
    const { data } = await tools.call<Search>("search_restaurants", { query: word, limit: 5 });
    for (const r of data.restaurants ?? []) if (words(r.name).includes(word)) near.set(r.id, r);
  }
  const found = [...near.values()].slice(0, 3);
  if (!found.length) return say(`I can't find ${name} in ${user.city}. What kind of food do you want?`, `${user.city} mein ${name} nahi mila. Kaisa khana chahiye?`);
  state.options = found.map((r) => toOption(r, r.matching_dishes[0]!, 1));
  turn.emit({ type: "options", options: state.options });
  return say(`There's no ${name} in ${user.city}. The closest names are ${found.map((r) => r.name).join(", ")}. Is it one of these?`, `${user.city} mein ${name} nahi hai. Milte-julte naam: ${found.map((r) => r.name).join(", ")}. Inme se koi?`);
}

async function usual({ u, tools, cart, state }: Turn, say: Say): Promise<string> {
  const { data } = await tools.call<{ usual: { dish_id: string; name: string; restaurant_id: string; restaurant_name: string; quantity: number }[] }>("get_order_history");
  const pool = u.restaurant ? data.usual.filter((x) => isKindOf(x.restaurant_name, u.restaurant!)) : data.usual;
  const top = pool[0];
  if (!top) return say("I don't know your usual yet. Order once and I'll remember. What do you feel like today?", "Abhi aapka usual pata nahi. Ek baar order karo, yaad rakhunga. Aaj kya khaoge?");
  if (cart.restaurant && cart.restaurant.id !== top.restaurant_id) {
    state.replaceWith = { dish_id: top.dish_id, quantity: top.quantity };
    return say(`Your usual is ${top.name} from ${top.restaurant_name}. Shall I replace what's in your cart?`, `Aapka usual hai ${top.restaurant_name} ka ${top.name}. Cart badal doon?`);
  }
  const r = await tools.call<CartView>("add_to_cart", { dish_id: top.dish_id, quantity: top.quantity });
  if (r.ok) state.focus = top.dish_id;
  return r.ok ? say(`Your usual: ${top.quantity} ${top.name} from ${top.restaurant_name}.`, `Aapka usual: ${top.restaurant_name} se ${top.quantity} ${top.name}.`) : r.message;
}

const phase = (status: OrderView["status"]) => ({ PLACED: "placed, waiting for the restaurant", ACCEPTED: "accepted by the restaurant", PREPARING: "being cooked", OUT_FOR_DELIVERY: "on its way", DELIVERED: "delivered", CANCELLED: "cancelled" })[status];
