import { APICallError, RetryError, type ModelMessage } from "ai";
import type { Db } from "../db";
import { readCart, type CartView } from "../domain/cart";
import { checkEater, stricterDiet } from "../domain/guardrails";
import { orderHistory } from "../domain/orders";
import { isKindOf } from "../domain/catalog";
import type { Dish, User } from "../domain/types";
import { configuredModels, runLlm, type Model } from "./llm";
import { runRules } from "./rules";
import { ToolSession } from "./session";
import { withoutProfileClaim, withoutUnsafe } from "./safe-words";
import { baseName, improves, rank, type Search } from "./turn";
import { newState, type EngineName, type GenieEvent, type GenieState, type Option, type Preview } from "./types";
import { isPlain, isTooVague, setsLimits, understand, type Understood } from "./understand";
import { DISH_NAMES } from "./vocabulary";
import { rupees } from "../domain/money";

interface TurnInput {
  db: Db; user: User; token: string; message: string; mcpUrl: string; emit: (e: GenieEvent) => void;
  /** The preview card the user pressed "Place order" on. It has to match the preview that is waiting. */
  confirmationId?: string;
  engine?: EngineName; models?: Model[];
  /** Asked right before a model call, so messages the rules answer cost nothing from the daily allowance. */
  mayUseModel?: () => Promise<boolean>;
  fetcher?: typeof fetch; signal?: AbortSignal;
}

/**
 * One turn of the conversation. Everything that must never go wrong happens here, outside the model:
 * limits, consent, the preview after every cart change, and placing the order.
 */
export async function runTurn(input: TurnInput) {
  const { db, user, token, message } = input;
  const started = performance.now();
  const events: GenieEvent[] = [];
  const emit = (e: GenieEvent) => { events.push(e); input.emit(e); };
  const speak = (text: string) => emit({ type: "text", delta: text });

  const state = await loadState(db, user.id);
  const u = understand(message);
  const waiting = state.pending?.turn === state.turn ? state.pending : null; // only the very next message can be the yes
  state.turn++;
  state.pending = null;
  state.hinglish = u.hinglish || (state.hinglish && message.split(/\s+/).length <= 3);
  const say = (english: string, hinglish: string) => (state.hinglish ? hinglish : english);

  const tools = await ToolSession.open(input.mcpUrl, token, state, emit, input.fetcher);
  let engine: EngineName = "rules", fellBack = false, modelId: string | null = null, inputTokens = 0, outputTokens = 0;

  /** Shows what would be ordered and asks. The only way state.pending gets set. */
  const askToConfirm = async (preview: Preview | null) => {
    const p = preview ?? (await tools.call<Preview>("preview_order"));
    if (!("confirmation_id" in p) && !p.ok) return speak(` ${p.message}`);
    const shown = "confirmation_id" in p ? p : p.data;
    state.pending = { id: shown.confirmation_id, turn: state.turn };
    emit({ type: "preview", preview: shown, again: [] });
    speak(say(
      ` That's ${rupees(shown.total)}, reaching you in about ${shown.eta_minutes} minutes.${shown.over_budget ? ` It's over your usual ${rupees(shown.budget!)}.` : ""} Shall I place the order?`,
      ` Total ${rupees(shown.total)}, lagbhag ${shown.eta_minutes} minute mein.${shown.over_budget ? ` Aapke usual ${rupees(shown.budget!)} se zyada hai.` : ""} Order kar doon?`,
    ));
  };

  const cartNow = async () => (await readCart(db, user)).view;
  try {
    const cart = await cartNow();
    const button = input.confirmationId; // pressed "Place order" on a preview card
    const isYes = button ? button === waiting?.id : u.consent === "yes";

    if (isYes && waiting) await place(waiting.id);
    else if (button && !cart.items.length) speak(say("That preview is out of date and your cart is empty, so nothing was ordered.", "Woh preview purana hai aur cart khali hai, toh kuch order nahi hua."));
    else if (button || (isYes && cart.items.length && !state.replaceWith && !state.options.length && !state.question) || (u.action === "checkout" && cart.items.length)) {
      speak(button ? say("That preview is out of date, so I checked your cart again.", "Woh preview purana tha, toh cart dobara check kiya.") : say("Here is your order as it stands.", "Yeh raha aapka order."));
      await askToConfirm(null);
    } else if (waiting && u.consent === "no" && isPlainNo(u)) {
      speak(say("Okay, nothing is ordered. Your cart is saved. Want to change something?", "Theek hai, kuch order nahi kiya. Cart saved hai. Kuch badalna hai?"));
    } else if (u.consent === "no" && isPlainNo(u) && state.question?.kind !== "avoid" && (state.replaceWith || state.question || state.options.length)) { // no to an offer, not to the order
      Object.assign(state, { replaceWith: null, question: null, options: [] });
      if (!cart.items.length) return speak(say("No problem. What would you like instead?", "Koi baat nahi. Aur kya chahiye?"));
      speak(say("Okay, your cart stays as it is.", "Theek hai, cart waisa hi hai."));
      await askToConfirm(null);
    } else await converse(cart);

    async function place(id: string) {
      const r = await tools.call("place_order", { confirmation_id: id });
      if (!r.ok) {
        speak(r.message);
        if (["CART_CHANGED", "CONFIRMATION_EXPIRED"].includes(r.code!)) await askToConfirm(null);
      } else if (!r.data.placed) {
        state.pending = { id: r.data.second_confirmation_id, turn: state.turn };
        const preview = { ...(await cartNow()), confirmation_id: r.data.second_confirmation_id } as Preview;
        emit({ type: "preview", preview, again: r.data.second_confirmation_reasons });
        speak(say(`Just to be sure: ${r.data.second_confirmation_reasons.join(" ")} Do you still want it?`, `Ek baar aur pakka karna hai: ${r.data.second_confirmation_reasons.join(" ")} Phir bhi order karun?`));
      } else {
        Object.assign(state, { budget: null, maxEta: null, exclude: [], options: [], replaceWith: null, question: null, topic: null, focus: null, seen: [] });
        const tracked = await tools.call("track_order", { order_id: r.data.order_id });
        if (tracked.ok) emit({ type: "order", order: tracked.data });
        speak(say(`Done! ${r.data.message} I'll post updates here.`, `Ho gaya! Order ${r.data.order_id}, ${rupees(r.data.total)}, lagbhag ${r.data.eta_minutes} minute. Updates yahin dunga.`));
      }
    }

    async function converse(before: CartView) {
      // "Should I keep peanut out of your food?" Unless they clearly want it, the answer is yes.
      const doubt = state.question?.kind === "avoid" ? state.question : null;
      const keepOut = doubt !== null && u.consent !== "no" && !/^\s*(?:no|nope|nah|nahin?)\b(?! \p{L}*(?:nut|egg|milk|dairy|soy|wheat|gluten))/iu.test(message) && !u.wants.some((w) => w.query.split(" ").some((x) => doubt.food.includes(x)));
      if (keepOut) { u.avoid = [...new Set([...u.avoid, ...doubt.allergens])]; speak(say(`Okay, nothing with ${doubt.food} in this chat. `, `Theek hai, is chat mein ${doubt.food} wala kuch nahi. `)); }
      state.avoid = [...new Set([...state.avoid, ...u.avoid])];
      const named = u.wants.flatMap((w) => [w.query, ...(w.or ?? [])]);
      state.exclude = [...new Set([...state.exclude, ...u.exclude])].filter((x) => !named.some((n) => isKindOf(n, x))); // asking for it again lifts it
      if (u.diet && u.dietIsPersonal) state.diet = state.diet ? stricterDiet(state.diet, u.diet) : u.diet;
      if (u.budget !== null) state.budget = u.budget;
      if (u.maxEta !== null) state.maxEta = u.maxEta;
      const removed = await dropUnsafe(before);
      const cart = removed.length ? await cartNow() : before;
      const tookOut = (r: { name: string; why: string }[]) => say(`I took this out of your cart: ${r.map((x) => x.why).join(" ")} `, `Yeh cart se hata diya: ${r.map((x) => x.name).join(", ")}. Aapne jo bataya uske hisaab se yeh theek nahi tha. `);
      if (removed.length) speak(tookOut(removed));

      if (removed.length && ["order", "add"].includes(u.action) && isTooVague(u) && !u.aside) {
        if (cart.items.length) return askToConfirm(null);
        return speak(say("What would you like instead?", "Ab kya chahiye?"));
      }
      if (keepOut && isTooVague(u)) { state.question = null; return cart.items.length ? askToConfirm(null) : speak(say("What would you like?", "Kya chahiye?")); }

      const answersOffer = state.options.length > 0 || state.replaceWith !== null;
      const editsNothing = ["quantity", "more", "swap", "remove"].includes(u.action) && !cart.items.length && !u.wants.length;
      const refines = state.topic !== null && (setsLimits(u) || u.compare !== null); // "under 200 then", after a biryani was too dear
      const mustAsk = editsNothing || (u.action === "order" && isTooVague(u) && !cart.items.length && !answersOffer && !refines && !state.asked && !u.delegates && !u.takes && u.maxEta === null && !u.cannot.length && !u.elsewhere && !u.avoid.length);

      const models = input.engine === "rules" ? [] : input.models ?? configuredModels();
      if (input.engine === "llm" && !models.length) throw new Error("No LLM is configured: set LLM_API_KEY.");
      const offered = state.options, replace = state.replaceWith;
      const question = state.question;
      state.options = []; state.replaceWith = null; state.question = null; // offers are good for one reply; the engine may set new ones
      const wasAsked = state.asked;
      const knownAvoid = state.avoid.length;
      // The rules take the answers to Genie's own offers, and messages made of plain words. They are exact there, and instant.
      const isWanted = (o: Option | undefined) => o !== undefined && u.wants.every((w) => isKindOf(o.name, w.query));
      const tapped = u.pick !== null && isWanted(offered.at(u.pick - (u.pick > 0 ? 1 : 0))); // a card sends "Option 2: Dal Makhani": that very dish, never another search
      const answersGenie = tapped || (offered.length > 0 && !u.wants.length && (u.pick !== null || u.takes || u.bare || u.consent === "yes")) || (u.consent === "yes" && (replace !== null || (question !== null && question.kind !== "model"))) || (question?.kind === "avoid" && u.consent === "no");
      const byRules = answersGenie || (input.engine !== "llm" && ((isPlain(message) && (question?.kind !== "model" || (u.wants.length === 1 && offered.some(isWanted)))) || question?.kind === "which"));
      // Choosing a dish that was offered as "a little more than you asked for" is a decision to spend that much.
      const chosen = offered[(u.pick ?? 0) - 1];
      if (chosen && state.budget !== null) state.budget = Math.max(state.budget, chosen.price * (u.quantity ?? u.people ?? chosen.quantity));
      if (u.elsewhere) speak(say(`I can only deliver to the address in your profile (${user.address}). `, `Main sirf aapke profile wale address par bhej sakta hoon (${user.address}). `));
      const useModel = models.length > 0 && !byRules && (!input.mayUseModel || (await input.mayUseModel()));
      if (!useModel) await useRules();
      else if (!(await askModels())) {
        if (input.engine === "llm") throw new Error("The model didn't answer.");
        fellBack = true;
        if (tools.cartChanged) speak(say("I was cut off while changing your cart, so please check it.", "Cart badalte waqt ruk gaya tha, toh ek baar dekh lijiye."));
        else await useRules();
      }

      /** Tries each model in turn. Once one has changed the cart, no other may start over. */
      async function askModels(): Promise<boolean> {
        const [usual] = (await orderHistory(db, user, 1)).usual;
        const history = (await loadHistory(db, user.id, message)).map((m) => ({ ...m, content: String(m.content).replaceAll(user.address, "the address in your profile") }) as ModelMessage);
        for (const { model, id } of models) {
          if ((restingUntil.get(id) ?? 0) > Date.now()) continue;
          try {
            const out = await runLlm({
              model, history, u, mustAsk, user, state, cart, tools, emit, signal: input.signal,
              usual: usual ? `${usual.quantity} x ${usual.name} (${usual.dish_id}) from ${usual.restaurant_name}` : null,
            });
            engine = "llm"; modelId = id; inputTokens = out.inputTokens; outputTokens = out.outputTokens;
            await settle(out.text);
            return true;
          } catch (error) {
            if (input.signal?.aborted) throw error;
            console.error(`${id} failed:`, statusOf(error) ?? "", error instanceof Error ? error.message : error);
            if (needsRest(error)) restingUntil.set(id, Date.now() + 60_000);
            if (tools.cartChanged) return false;
            Object.assign(state, { options: [], replaceWith: null, question: null });
          }
        }
        return false;
      }

      /** What the model left open, so the next message can answer it. */
      async function settle(answer: string) {
        const eater = { diet: stricterDiet(user.diet, state.diet ?? "nonveg"), allergens: [...user.allergens, ...state.avoid] };
        const safe = withoutUnsafe(answer, eater, [...cart.items, ...(await cartNow()).items].map((i) => baseName(i.name))), tookBack = safe !== answer;
        const text = withoutProfileClaim(safe, state.avoid.length || state.diet
          ? say("I'll remember that for the rest of this chat. To keep it for next time, add it to your profile.", "Is chat mein yaad rakhunga. Agli baar ke liye ise apni profile mein daal do.")
          : say("I can't change your profile from this chat.", "Main chat se aapki profile nahi badal sakta."));
        if (text) speak(text);
        state.asked = mustAsk;
        if (tools.cartChanged) Object.assign(state, { replaceWith: null, question: null }); // it found another way
        else if (!answer.trim() && !state.options.length) await useRules();
        else if (state.replaceWith && !text.includes("?")) speak(say(" Shall I replace your cart with it?", " Cart badal doon?"));
        else if (!state.question && text.includes("?")) state.question = { kind: "model" };
        const late = state.avoid.length > knownAvoid ? await dropUnsafe(await cartNow()) : []; // an allergy that only the model caught
        if (late.length) speak(` ${tookOut(late)}`);
        if ((tookBack || (!mustAsk && OFFERS.test(text))) && !state.options.length && !state.replaceWith && state.question?.kind !== "raise") await showCardsFor(answer);
        if (tookBack && state.options.length) speak(state.options.length === 1 ? say(" This is safe for you and comes closest. Want it?", " Yeh safe hai aur sabse kareeb hai. Chalega?") : say(" These are safe for you and come closest. Want one of them?", " Yeh safe hain aur sabse kareeb hain. Inme se koi chahiye?"));
        else if (tookBack && !tools.cartChanged) await useRules();
        const held = await cartNow();
        if (state.options.some((o) => o.replaces && !(held.items.length === 1 && o.instead === held.items[0]!.dish_id))) speak(say(" Choosing one from another restaurant replaces your cart.", " Doosre restaurant wala lene par cart badal jayega."));
        if (/\border(?:ed| (?:is|has been|was))? (?:placed|confirmed)\b/i.test(text)) speak(say(" To be clear, nothing is ordered until you say yes.", " Jab tak aap haan nahi bolte, kuch order nahi hoga."));
      }

      /** "Would you like dosa or idli?" has to be something the user can tap. Each dish the model named is looked up, so a card never shows more than the menus do. */
      async function showCardsFor(text: string) {
        const now = await cartNow();
        if (tools.cartChanged && now.items.length) return; // a preview comes next
        const said = text.toLowerCase(), inCart = now.items.map((i) => baseName(i.name));
        const names = DISH_NAMES.filter((n) => said.includes(n.toLowerCase()) && !inCart.includes(n)).slice(0, 3);
        const than = now.items.length === 1 ? now.items[0]! : null;
        const cards = await Promise.all(names.map(async (query) => {
          const r = await tools.call<Search>("search_restaurants", { query, max_price: state.budget ?? undefined, max_eta_minutes: state.maxEta ?? undefined });
          return r.ok ? rank(r.data.restaurants, query, user.budget, u.quantity ?? u.people ?? 1).find((o) => baseName(o.name) === query && (!than || improves(u.compare, o, than))) : undefined;
        }));
        state.options = cards.filter((o) => o !== undefined).map((o) => ({ ...o, replaces: Boolean(now.restaurant && now.restaurant.id !== o.restaurant_id), instead: u.compare ? than?.dish_id : undefined }));
        if (state.options.length) emit({ type: "options", options: state.options });
      }

      async function useRules() {
        Object.assign(state, { options: offered, replaceWith: replace, question, asked: wasAsked });
        const shown = state.options;
        const text = await runRules({ u, user, state, tools, cart, emit });
        if (state.options === shown) state.options = []; // not renewed, so they have been answered
        if (state.replaceWith === replace) state.replaceWith = null;
        if (!isTooVague(u)) state.asked = false;
        state.seen = [...new Set(state.seen)].slice(-40);
        speak(text);
      }

      // A question about the order, or something Genie didn't follow, then back to it: the yes that comes next needs a fresh preview.
      const backToOrder = ["question", "order", "add"].includes(u.action) || editFailed(u) || (waiting && ["thanks", "help"].includes(u.action));
      if (backToOrder && cart.items.length && !tools.cartChanged && !state.options.length && !state.replaceWith && !state.question) return askToConfirm(tools.preview);
      if (!tools.cartChanged && !tools.preview) return;
      const after = await cartNow();
      if (!after.items.length) return;
      if (state.question || state.replaceWith) return; // one question at a time
      if (state.budget !== null && after.total > state.budget) {
        state.question = { kind: "cheaper" };
        return speak(say(` Your cart is ${rupees(after.total)}, over the ${rupees(state.budget)} you asked for. Shall I find something cheaper?`, ` Cart ${rupees(after.total)} ka hai, aapke ${rupees(state.budget)} se zyada. Kuch sasta dekhun?`));
      }
      await askToConfirm(tools.preview);
    }

    /** "Actually, I'm allergic to dairy" has to apply to what is already in the cart too. */
    async function dropUnsafe(cart: CartView) {
      const removed: { name: string; why: string }[] = [];
      if (!state.avoid.length && !state.diet) return removed;
      for (const item of cart.items.filter((i) => !i.for_guest)) {
        const [dish] = await db.query<Dish>("SELECT * FROM dishes WHERE id = $1", [item.dish_id]);
        const [block] = checkEater(dish!, { diet: stricterDiet(user.diet, state.diet ?? "nonveg"), allergens: state.avoid });
        if (!block) continue;
        await tools.call("update_cart", { dish_id: item.dish_id, quantity: 0 });
        removed.push({ name: item.name, why: block.message });
      }
      return removed;
    }
  } finally {
    await tools.close();
  }

  const done: GenieEvent = { type: "done", engine, model: modelId, fell_back: fellBack, tool_calls: tools.calls, ms: Math.round(performance.now() - started), input_tokens: inputTokens, output_tokens: outputTokens };
  await save(db, user.id, message, events, done, state); // before "done", so a client that reacts to it sees the saved turn
  emit(done);
}

/** A free plan allows so many requests a minute and a day, and sometimes a model just hangs. Either way it is left alone for a minute, so the next message doesn't wait for it too. Kept per server instance, which is enough. */
export const restingUntil = new Map<string, number>();
const statusOf = (error: unknown): number | undefined => APICallError.isInstance(error) ? error.statusCode : RetryError.isInstance(error) ? statusOf(error.lastError) : undefined;
const needsRest = (error: unknown) => statusOf(error) === 429 || (error instanceof Error && error.message.includes("took too long")); // the message alone won't do: over HTTP/2 it is empty

/** "Would you like dosa?", "We do have noodles if you want to try those": the model is suggesting something. */
const OFFERS = /\?|\b(?:try|instead|available|options?|suggest|recommend|how about|(?:would|you|could|might|may|also) (?:like|enjoy|prefer|love)|we (?:do |also |only )?have|le sakte|mil jayega)\b/i;

/** A no and nothing else. "No peanuts" also starts with no, and losing that would be dangerous. */
const isPlainNo = (u: Understood) => !u.wants.length && u.quantity === null && ["order", "cancel"].includes(u.action) && isTooVague(u) && !setsLimits(u) && !u.cannot.length;
/** An edit that changed nothing, such as removing a dish that isn't there, leaves the order open. */
const editFailed = (u: Understood) => ["swap", "remove", "quantity", "more"].includes(u.action);

// ---- persistence -----------------------------------------------------------------

async function loadState(db: Db, userId: string): Promise<GenieState> {
  const [row] = await db.query<{ state: GenieState }>("SELECT state FROM genie_state WHERE user_id = $1", [userId]);
  return { ...newState(), ...row?.state };
}

async function loadHistory(db: Db, userId: string, message: string): Promise<ModelMessage[]> {
  const rows = await db.query<{ role: "user" | "assistant"; content: string }>(
    "SELECT role, content FROM (SELECT * FROM messages WHERE user_id = $1 AND content <> '' ORDER BY id DESC LIMIT 12) m ORDER BY id", [userId],
  );
  return [...rows.map(({ role, content }) => ({ role, content })), { role: "user" as const, content: message }];
}

async function save(db: Db, userId: string, message: string, events: GenieEvent[], done: GenieEvent, state: GenieState) {
  const text = events.filter((e) => e.type === "text").map((e) => e.delta).join("").trim();
  // Raw tool results are only for the live trace. Keeping them would store every menu again with every message.
  const kept = events.filter((e) => e.type !== "text" && e.type !== "tool_start" && e.type !== "cart").map((e) => (e.type === "tool_end" ? { ...e, result: null } : e));
  const args = Object.fromEntries(events.filter((e) => e.type === "tool_start").map((e) => [e.id, e.args]));
  await db.tx(async (sql) => {
    await sql.query("INSERT INTO messages (user_id, role, content) VALUES ($1, 'user', $2)", [userId, message]);
    await sql.query("INSERT INTO messages (user_id, role, content, meta) VALUES ($1, 'assistant', $2, $3)", [userId, text, JSON.stringify({ events: [...kept, done], args })]);
    await sql.query("INSERT INTO genie_state (user_id, state) VALUES ($1, $2) ON CONFLICT (user_id) DO UPDATE SET state = EXCLUDED.state", [userId, JSON.stringify(state)]);
  });
}

/** A new chat forgets the conversation and its limits. The profile, cart and orders stay. */
export async function resetChat(db: Db, userId: string) {
  await db.query("DELETE FROM messages WHERE user_id = $1", [userId]);
  await db.query("DELETE FROM genie_state WHERE user_id = $1", [userId]);
}
