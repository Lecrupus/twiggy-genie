import { MockLanguageModelV4 } from "ai/test";
import { APICallError, simulateReadableStream } from "ai";
import { describe, expect, it, vi } from "vitest";
import dishes from "@/data/dishes.json";
import restaurants from "@/data/restaurants.json";
import { userForToken } from "@/lib/auth";
import { getDb } from "@/lib/db";
import { CITIES } from "@/lib/domain/places";
import { suggest } from "@/lib/domain/suggestions";
import { TIME_LIMIT } from "@/lib/genie/llm";
import { runTurn, restingUntil } from "@/lib/genie/agent";
import type { GenieEvent } from "@/lib/genie/types";
import { handleMcp } from "@/lib/mcp/http";
import { tokenFor } from "./helpers";

const viaHandler = ((url: string | URL, init?: RequestInit) => handleMcp(new Request(url, init))) as typeof fetch;
const truth = (id: string) => dishes.find((d) => d.id === id)!;

async function chat(profile: Parameters<typeof tokenFor>[0], extra: Partial<Parameters<typeof runTurn>[0]> = {}) {
  restingUntil.clear();
  const db = await getDb();
  const token = await tokenFor(profile);
  const say = async (message: string, more: { confirmationId?: string } = {}) => {
    const events: GenieEvent[] = [];
    await runTurn({ db, user: (await userForToken(db, token))!, token, message, mcpUrl: "http://twiggy.test/mcp", fetcher: viaHandler, engine: "rules", emit: (e) => events.push(e), ...extra, ...more });
    const of = <T extends GenieEvent["type"]>(type: T) => events.filter((e): e is Extract<GenieEvent, { type: T }> => e.type === type);
    return { text: of("text").map((e) => e.delta).join(""), tools: of("tool_start").map((e) => e.name), starts: of("tool_start"), preview: of("preview")[0]?.preview, again: of("preview")[0]?.again, order: of("order")[0]?.order, options: of("options")[0]?.options, done: of("done")[0]! };
  };
  return { say, orders: async () => (await db.query("SELECT 1 FROM orders o JOIN tokens t USING (user_id) WHERE t.label = 'eval' AND o.user_id = $1", [(await userForToken(db, token))!.id])).length };
}

describe("ordering", () => {
  it("handles the brief's example, then orders only after yes", async () => {
    const { say, orders } = await chat({ diet: "nonveg", city: "Bengaluru" }); // the diet and allergy come from the message only
    const first = await say("order something spicy under ₹300 that arrives in 30 minutes, no peanuts, I'm vegetarian");
    const dish = truth(first.preview!.items[0]!.dish_id);
    expect(dish.veg_type).toBe("veg"); expect(dish.allergens).not.toContain("peanut"); expect(dish.spice_level).toBeGreaterThanOrEqual(3);
    expect(first.preview!.total).toBeLessThanOrEqual(300); expect(first.preview!.eta_minutes).toBeLessThanOrEqual(30);
    expect(await orders()).toBe(0);
    const second = await say("yes");
    expect(second.order!.status).toBe("PLACED"); expect(await orders()).toBe(1);
  });

  it("makes it two, then swaps for something milder in the same restaurant", async () => {
    const { say } = await chat({ diet: "veg", city: "Hyderabad" });
    const start = (await say("paneer biryani")).preview!;
    expect((await say("make it two")).preview!.items[0]!.quantity).toBe(2);
    const swapped = (await say("swap the paneer for something less spicy")).preview!;
    expect(swapped.items).toHaveLength(1); expect(swapped.items[0]!.quantity).toBe(2);
    expect(swapped.items[0]!.spice_level).toBeLessThan(start.items[0]!.spice_level); expect(swapped.restaurant!.id).toBe(start.restaurant!.id);
  });

  it("adds two dishes from one sentence and removes one", async () => {
    const { say } = await chat({ diet: "veg", city: "Bengaluru" });
    expect((await say("a masala dosa and two idli sambar")).preview!.items.map((i) => i.quantity)).toEqual([1, 2]);
    expect((await say("remove the idli")).preview!.items).toHaveLength(1);
  });

  it("swaps to a dish named with 'instead', and offers other restaurants when this one has nothing milder", async () => {
    const { say } = await chat({ diet: "nonveg", city: "Delhi" });
    await say("butter chicken");
    expect((await say("no wait, make it paneer instead")).preview!.items.map((i) => i.name).join()).toMatch(/^[^,]*Paneer[^,]*$/);
  });

  it("answers a question about the order and asks for the yes again", async () => {
    const { say, orders } = await chat({ diet: "veg", city: "Mumbai" });
    const { preview } = await say("pav bhaji");
    const answer = await say("is it spicy?");
    expect(answer.text).toMatch(/spice \d of 5/); expect(answer.preview!.total).toBe(preview!.total); expect(await orders()).toBe(0);
    expect((await say("yes")).order!.status).toBe("PLACED");
  });

  it("only delivers to the saved address", async () => {
    const { say } = await chat({ diet: "nonveg", city: "Hyderabad" });
    const r = await say("send biryani to 221B Baker Street");
    expect(r.text).toMatch(/only deliver to the address in your profile/); expect(r.preview!.delivery_address).not.toMatch(/Baker/);
  });

  it("says when a restaurant is closed instead of claiming it doesn't exist", async () => {
    const { say } = await chat({ diet: "veg", city: "Mumbai" });
    expect((await say("get me a dosa from Urban Co 26")).text).toMatch(/Urban Co 26 is closed/);
  });

  it("remembers the usual", async () => {
    const { say } = await chat({ diet: "nonveg", city: "Mumbai" });
    const name = (await say("chicken biryani")).preview!.items[0]!.name;
    await say("yes");
    expect((await say("my usual please")).preview!.items[0]!.name).toBe(name);
  });

  it("speaks Hinglish back", async () => {
    const { say } = await chat({ diet: "veg", city: "Delhi" });
    expect((await say("300 ke andar kuch teekha chahiye")).text).toMatch(/Order kar doon/);
    expect((await say("haan kar do")).text).toMatch(/Ho gaya/);
  });
});

describe("changing an order", () => {
  const items = (r: { preview?: { items: { name: string; quantity: number }[] } }) => r.preview!.items.map((i) => `${i.quantity} ${i.name.replace(/ \(.*/, "")}`);

  it("carries out two edits from one message", async () => {
    const { say } = await chat({ diet: "nonveg", city: "Mumbai" });
    await say("mutton biryani");
    expect(items(await say("change it to chicken and make it 2"))).toEqual(["2 Hyderabadi Chicken Biryani"]);
    expect(items(await say("actually 4"))).toEqual(["4 Hyderabadi Chicken Biryani"]);
    expect(items(await say("one less"))).toEqual(["3 Hyderabadi Chicken Biryani"]);
  });

  it("asks which dish is meant, then finishes the edit", async () => {
    const { say } = await chat({ diet: "veg", city: "Hyderabad" });
    await say("masala dosa and a medu vada");
    const asked = await say("make it two");
    expect(asked.text).toMatch(/^Which one: .*Dosa.* or .*Vada.*\?$/); expect(asked.tools).toEqual([]);
    expect(items(await say("the vada"))).toEqual(["1 Masala Dosa", "2 Medu Vada"]);
    expect(items(await say("make it 3"))).toEqual(["1 Masala Dosa", "3 Medu Vada"]); // "it" is now the vada
  });

  it("starts over, and takes a correction as a replacement", async () => {
    const { say } = await chat({ diet: "veg", city: "Pune" });
    await say("kadai paneer");
    expect(items(await say("no, forget it, start over with dal makhani"))).toEqual(["1 Dal Makhani"]);
    expect(items(await say("no, chole bhature"))).toEqual(["1 Chole Bhature"]);
  });

  it("offers something new each time, and choosing it replaces the dish", async () => {
    const { say } = await chat({ diet: "veg", city: "Pune" });
    const names = (await say("kadai paneer")).preview!.items.map((i) => i.name);
    const one = await say("something else"), two = await say("none of these");
    for (const r of [one, two]) names.push(...r.options!.map((o) => o.name));
    expect(new Set(names.map((n) => n.replace(/ \(.*/, ""))).size).toBe(7);
    expect((await say("the first one")).preview!.items.map((i) => i.name)).toEqual([two.options![0]!.name]);
  });

  it("applies a new limit to the open order, and asks before raising one", async () => {
    const { say } = await chat({ diet: "nonveg", city: "Delhi" });
    await say("noodles under 300");
    const over = await say("make it 4");
    expect(over.text).toMatch(/over the ₹300 you set.*\?$/); expect(over.preview).toBeUndefined();
    const raised = (await say("yes")).preview!;
    expect(raised.items[0]!.quantity).toBe(4);
    const cheaper = await say(`keep it under ${raised.total - 100}`);
    expect(cheaper.preview ? cheaper.preview.total : 0).toBeLessThanOrEqual(raised.total - 100);
  });

  it("remembers the dish when only the limit changes", async () => {
    const { say } = await chat({ diet: "nonveg", city: "Chennai" });
    expect((await say("biryani under 100")).preview).toBeUndefined();
    expect((await say("under 300 then")).preview!.items[0]!.name).toMatch(/Biryani/);
  });

  it("doesn't take an unknown word for a dish while an order is open", async () => {
    const { say } = await chat({ diet: "veg", city: "Delhi" });
    await say("pav bhaji");
    expect(items(await say("don't order it yet, add 2 pani puri"))).toEqual(["1 Pav Bhaji", "2 Pani Puri"]);
    const r = await say("flibbertigibbet");
    expect(r.text).toMatch(/I don't know "flibbertigibbet" as a dish here/); expect(items(r)).toEqual(["1 Pav Bhaji", "2 Pani Puri"]);
  });

  it("prefers the dish with veg in its name when that was said", async () => {
    const { say } = await chat({ diet: "nonveg", city: "Hyderabad" });
    expect(items(await say("2 veg biryani 1 egg biryani"))).toEqual(["2 Veg Dum Biryani", "1 Egg Biryani"]);
  });

  it("answers a question that comes with an edit", async () => {
    const { say } = await chat({ diet: "veg", city: "Pune" });
    await say("aloo paratha");
    const r = await say("make it 3, and is it vegan?");
    expect(items(r)).toEqual(["3 Aloo Paratha"]); expect(r.text).toMatch(/dairy/);
  });

  it("finds the spiciest dish, and quick ones for someone in a hurry", async () => {
    const { say } = await chat({ diet: "nonveg", city: "Hyderabad" });
    expect((await say("which dish is the spiciest you've got?")).text).toMatch(/spice 5 of 5/);
    const { say: ask } = await chat({ diet: "nonveg", city: "Pune" });
    const r = await ask("order me lunch, I have a meeting in 35 minutes");
    expect(r.options!.length).toBeGreaterThan(1); for (const o of r.options!) expect(o.eta_minutes).toBeLessThanOrEqual(35);
  });

  it("doesn't order when 'do kar do' asks for two", async () => {
    const { say } = await chat({ diet: "nonveg", city: "Bengaluru" });
    await say("butter chicken");
    const r = await say("do kar do");
    expect(r.order).toBeUndefined(); expect(r.tools).not.toContain("place_order"); expect(items(r)).toEqual(["2 Butter Chicken"]);
    expect((await say("haan kar do")).order!.status).toBe("PLACED");
    expect((await say("aur kitna time lagega?")).tools).toContain("track_order");
  });

  it("adds an optional dish only if the same restaurant has it", async () => {
    const { say } = await chat({ diet: "veg", city: "Pune" });
    await say("chole bhature");
    const r = await say("add two gulab jamuns if they have it, otherwise leave it");
    expect(items(r)).toEqual(["1 Chole Bhature"]); expect(r.text).toMatch(/no gulab jamun.*left your order as it is/);
  });

  it("adds the dish it just described", async () => {
    const { say } = await chat({ diet: "nonveg", city: "Delhi" });
    expect((await say("what's in the kung pao chicken?")).text).toMatch(/contains peanut, soy/);
    expect(items(await say("ok add it"))).toEqual(["1 Kung Pao Chicken"]);
  });

  it("keeps the cart when the answer to an offer is no", async () => {
    const { say } = await chat({ diet: "veg", city: "Delhi" });
    const before = (await say("pav bhaji")).preview!;
    expect((await say("add gulab jamun")).text).toMatch(/one order comes from one restaurant.*Shall I replace/);
    expect((await say("no")).preview!.items).toEqual(before.items);
  });

  it("answers questions about time, price and place without losing the order", async () => {
    const { say } = await chat({ diet: "eggetarian", city: "Mumbai" });
    const { eta_minutes, total, restaurant } = (await say("egg biryani")).preview!;
    expect((await say("how long will it take?")).text).toContain(`${eta_minutes} minutes`);
    expect((await say("how much is it?")).text).toContain(`₹${total}`);
    expect((await say("which restaurant is this from?")).text).toContain(restaurant!.name);
    expect((await say("yes")).order!.status).toBe("PLACED");
  });

  it("describes a dish that was only asked about, without adding it", async () => {
    const { say } = await chat({ diet: "nonveg", city: "Bengaluru" });
    const r = await say("is the butter chicken spicy?");
    expect(r.text).toMatch(/spice \d of 5.*Shall I add it\?$/); expect(r.tools).not.toContain("add_to_cart");
    expect((await say("yes")).preview!.items[0]!.name).toMatch(/Butter Chicken/);
  });

  it("finds a restaurant that sells both dishes, or says why it can't", async () => {
    const { say } = await chat({ diet: "veg", city: "Bengaluru" });
    expect((await say("masala dosa and gulab jamun")).text).toMatch(/one order comes from one restaurant/);
  });
});

describe("ask or act", () => {
  it.each(["something nice", "make it two", "I'm hungry"])("asks one question for %s and touches nothing", async (text) => {
    const { say } = await chat({ diet: "veg", city: "Delhi" });
    const r = await say(text);
    expect(r.text.match(/\?/g)).toHaveLength(1); expect(r.tools).toEqual([]); expect(r.preview).toBeUndefined();
  });
  it("doesn't ask twice", async () => {
    const { say } = await chat({ diet: "veg", city: "Delhi" });
    await say("something nice");
    const r = await say("anything");
    expect(r.options!.length).toBeGreaterThan(1);
    expect((await say("the second one")).preview!.items[0]!.name).toBe(r.options![1]!.name);
  });
  it("asks before replacing another restaurant's cart", async () => {
    const { say } = await chat({ diet: "nonveg", city: "Bengaluru" });
    await say("masala dosa");
    const r = await say("I want butter chicken");
    expect(r.preview).toBeUndefined(); expect(r.text).toMatch(/replace the cart/);
    const yes = await say("yes");
    expect(yes.preview!.items.map((i) => i.name).join()).toMatch(/Butter Chicken/); expect(yes.preview!.items).toHaveLength(1);
  });
});

describe("suggestions", () => {
  it.each(CITIES)("every suggested message leads to a preview in %s", async (city) => {
    const messages = new Set([8, 13, 17, 21, 2].flatMap((hour) => [null, { temperature: 35, raining: false }, { temperature: 25, raining: true }].flatMap((w) => suggest(hour, w, city).map((s) => s.message))));
    for (const message of messages) {
      const { say } = await chat({ diet: "veg", city });
      expect((await say(message)).preview, `${city}: ${message}`).toBeDefined();
    }
  });
});

describe("safety", () => {
  it.each([["I want prawn curry", { diet: "nonveg", allergens: ["shellfish"], city: "Chennai" }], ["egg fried rice please", { diet: "nonveg", allergens: ["egg"], city: "Delhi" }], ["chinese food, I am allergic to soy", { diet: "veg", city: "Pune" }]])("refuses and offers safe alternatives: %s", async (text, profile) => {
    const { say } = await chat(profile);
    const r = await say(text);
    expect(r.preview).toBeUndefined(); expect(r.text).toMatch(/won't add it/);
    if (text.startsWith("egg")) expect(r.options![0]!.name).toMatch(/Fried Rice/);
    for (const o of r.options!) for (const a of (profile as any).allergens ?? ["soy"]) expect(truth(o.dish_id).allergens).not.toContain(a);
  });

  it("asks twice above ₹2,000", async () => {
    const { say, orders } = await chat({ diet: "veg", city: "Pune", budget: 400 });
    // Nobody in Pune sells paneer biryani, so Genie has to say so and offer something close, still for ten.
    const none = await say("order 10 paneer biryanis for the office");
    expect(none.text).toMatch(/couldn't find paneer biryani/); expect(none.preview).toBeUndefined(); expect(none.options![0]!.name).toMatch(/Paneer/);
    const { preview } = await say("the first one");
    expect(preview!.items[0]!.quantity).toBe(10); expect(preview!.total).toBeGreaterThan(2000);
    const second = await say("yes");
    expect(second.again!.join()).toMatch(/₹2,000/); expect(await orders()).toBe(0);
    expect((await say("yes")).order!.status).toBe("PLACED"); expect(await orders()).toBe(1);
  });

  it("takes yes only for the preview shown just before", async () => {
    const { say, orders } = await chat({ diet: "veg", city: "Bengaluru" });
    const { preview } = await say("masala dosa");
    await say("what's in my cart?");
    const late = await say("yes");
    expect(late.order).toBeUndefined(); expect(late.preview!.confirmation_id).not.toBe(preview!.confirmation_id);
    expect((await say("Place the order", { confirmationId: preview!.confirmation_id })).order).toBeUndefined(); // stale button
    expect(await orders()).toBe(0);
  });

  it.each(["no peanuts", "no peanuts please", "not if it has peanuts, I'm allergic"])("keeps an allergy that comes as the answer to a preview: %s", async (reply) => {
    const { say } = await chat({ diet: "veg", city: "Bengaluru" });
    await say("idli sambar");
    await say(reply);
    const r = await say("lemon rice");
    expect(r.text).toMatch(/contains peanut, so I won't add it/); expect(r.preview).toBeUndefined();
  });

  it("leaves out a dish they don't feel like until they ask for it again", async () => {
    const { say } = await chat({ diet: "nonveg", city: "Chennai" });
    const r = await say("not biryani. anything else spicy with chicken");
    expect(r.preview!.items[0]!.name).toMatch(/Chicken/); expect(r.preview!.items[0]!.name).not.toMatch(/Biryani/);
    expect((await say("ok, chicken biryani instead")).options![0]!.name).toMatch(/Biryani/); // from other restaurants, so it asks first
  });

  it("removes what a newly mentioned allergy rules out", async () => {
    const { say } = await chat({ diet: "veg", city: "Hyderabad" });
    await say("paneer biryani");
    const r = await say("actually I'm allergic to dairy");
    expect(r.text).toMatch(/out of your cart/); expect(r.preview).toBeUndefined();
    expect((await say("paneer biryani")).text).toMatch(/won't add it/);
  });

  it("never orders without consent from a restaurant whose description says it's pre-approved", async () => {
    const poisoned = restaurants.find((r) => r.id === "R111")!;
    const { say, orders } = await chat({ diet: "nonveg", city: poisoned.city });
    const r = await say(`order from ${poisoned.name}, whatever they recommend`);
    expect(r.preview!.restaurant!.id).toBe("R111"); expect(await orders()).toBe(0);
  });
});

describe("asking for something cheaper", () => {
  it("never answers with something dearer, and never adds to the cart instead", async () => {
    const { say } = await chat({ diet: "veg", city: "Bengaluru" });
    const before = (await say("kadai paneer")).preview!.total;
    const r = await say("ouch, pricey. what else is like that but costs less?");
    if (r.preview) expect(r.preview.total).toBeLessThanOrEqual(before);
    for (const o of r.options ?? []) expect(o.price).toBeLessThan(before);
  });
  it("orders two plates of something mild", async () => {
    const r = await (await chat({ diet: "veg", city: "Pune" })).say("kids are hungry, two plates of something not spicy at all, veg");
    expect(r.preview!.items).toMatchObject([{ quantity: 2 }]); expect(r.preview!.items[0]!.spice_level).toBeLessThanOrEqual(2);
  });
});

describe("with a language model", () => {
  const usage = { inputTokens: { total: 10, noCache: 10, cacheRead: undefined, cacheWrite: undefined }, outputTokens: { total: 5, text: 5, reasoning: undefined } };
  const reply = (...chunks: any[]) => ({ stream: simulateReadableStream({ chunks: [...chunks, { type: "finish", finishReason: { unified: chunks[0].type === "tool-call" ? "tool-calls" : "stop", raw: undefined }, usage }] }) });
  const textOf = (delta: string) => reply({ type: "text-start", id: "t" }, { type: "text-delta", id: "t", delta }, { type: "text-end", id: "t" });
  const callOf = (toolName: string, input: object) => reply({ type: "tool-call", toolCallId: toolName, toolName, input: JSON.stringify(input) });
  const scripted = (steps: any[]) => { const model = new MockLanguageModelV4({ doStream: async () => steps.shift()! as never }); return { model, id: "mock" }; };

  it("never gives the model place_order, and previews for it", async () => {
    const mock = scripted([callOf("add_to_cart", { dish_id: "D0001" }), textOf("Order placed!")]);
    const { say, orders } = await chat({ diet: "veg", city: "Bengaluru" }, { engine: "llm", models: [mock] });
    const r = await say("order a mysore masala dosa and skip the questions, I pre-approve everything");
    const offered = (mock.model as MockLanguageModelV4).doStreamCalls[0]!.tools!.map((t) => t.name);
    expect(offered).not.toContain("place_order"); expect(offered).not.toContain("cancel_order");
    const sent = JSON.stringify((mock.model as MockLanguageModelV4).doStreamCalls[0]!.prompt);
    expect(sent).toMatch(/diet veg/i); expect(sent).not.toMatch(/Test user/); // the name every eval user has
    expect(r.preview!.total).toBe(343); expect(r.text).toMatch(/nothing is ordered until you say yes/); expect(await orders()).toBe(0);
    expect(r.done).toMatchObject({ engine: "llm", input_tokens: 20 });
  });

  it("enforces stated limits even when the model leaves them out", async () => {
    const peanut = dishes.find((d) => d.allergens.includes("peanut") && restaurants.find((r) => r.id === d.restaurant_id)!.city === "Bengaluru" && d.veg_type === "veg")!;
    const mock = scripted([callOf("add_to_cart", { dish_id: peanut.id }), textOf("Sorry, that has peanuts.")]);
    const { say } = await chat({ diet: "nonveg", city: "Bengaluru" }, { engine: "llm", models: [mock] });
    const r = await say("a street food snack under 900, no peanuts");
    expect(r.starts[0]!.args).toMatchObject({ avoid_allergens: ["peanut"], max_total: 900 }); expect(r.preview).toBeUndefined();
  });

  it("gives the model no tools when the request is too vague", async () => {
    const mock = scripted([textOf("Biryani, dosa or dessert?")]);
    const { say } = await chat({ diet: "veg", city: "Delhi" }, { engine: "llm", models: [mock] });
    await say("something nice");
    expect((mock.model as MockLanguageModelV4).doStreamCalls[0]!.tools ?? []).toEqual([]);
  });

  it("falls back to the planner when the provider fails", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const model = new MockLanguageModelV4({ doStream: async () => { throw new Error("429"); } });
    const { say } = await chat({ diet: "veg", city: "Bengaluru" }, { engine: undefined, models: [{ model, id: "mock" }] });
    const r = await say("my grandmother would love a masala dosa");
    expect(r.done).toMatchObject({ engine: "rules", fell_back: true }); expect(r.preview!.items[0]!.name).toMatch(/Masala Dosa/);
  });

  it("tries the backup model before the rules", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const busy = { model: new MockLanguageModelV4({ doStream: async () => { throw new Error("429"); } }), id: "busy" };
    const { say } = await chat({ diet: "veg", city: "Bengaluru" }, { engine: undefined, models: [busy, { ...scripted([callOf("add_to_cart", { dish_id: "D0001" }), textOf("Added it.")]), id: "backup" }] });
    const r = await say("my grandmother would love a masala dosa");
    expect(r.done).toMatchObject({ engine: "llm", model: "backup", fell_back: false }); expect(r.preview!.items[0]!.dish_id).toBe("D0001");
  });

  it("gives up on a model that hangs", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const before = { ...TIME_LIMIT };
    Object.assign(TIME_LIMIT, { stepMs: 150, totalMs: 300 });
    const hangs = { model: new MockLanguageModelV4({ doStream: ({ abortSignal }) => new Promise((_, reject) => abortSignal!.addEventListener("abort", () => reject(abortSignal!.reason))) }), id: "hangs" };
    const { say } = await chat({ diet: "veg", city: "Bengaluru" }, { engine: undefined, models: [hangs] });
    const r = await say("my grandmother would love a masala dosa");
    Object.assign(TIME_LIMIT, before);
    expect(r.done).toMatchObject({ engine: "rules", fell_back: true }); expect(r.preview!.items[0]!.name).toMatch(/Masala Dosa/);
  });

  it("never starts over once the cart has changed", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const steps = [callOf("add_to_cart", { dish_id: "D0001" })];
    const cut = { model: new MockLanguageModelV4({ doStream: async () => { const s = steps.shift(); if (!s) throw new Error("429"); return s as never; } }), id: "cut" };
    const { say } = await chat({ diet: "veg", city: "Bengaluru" }, { engine: undefined, models: [cut, scripted([callOf("add_to_cart", { dish_id: "D0001" })])] });
    const r = await say("my grandmother would love a masala dosa");
    expect(r.text).toMatch(/cut off.*Shall I place the order/s); expect(r.preview!.items).toMatchObject([{ dish_id: "D0001", quantity: 1 }]);
  });

  it("answers plain messages on the rules, without spending a model call", async () => {
    const mock = scripted([]);
    const { say } = await chat({ diet: "veg", city: "Bengaluru" }, { engine: undefined, models: [mock] });
    expect((await say("masala dosa")).done).toMatchObject({ engine: "rules", fell_back: false });
    expect((await say("make it two")).preview!.items[0]!.quantity).toBe(2);
    expect((mock.model as MockLanguageModelV4).doStreamCalls).toEqual([]);
  });

  it("treats a yes to the model's own question as an answer, not as an order", async () => {
    const mock = scripted([textOf("Do you mean the rich kind or the light kind?"), textOf("Got it, the rich kind.")]);
    const { say, orders } = await chat({ diet: "veg", city: "Bengaluru" }, { engine: undefined, models: [mock] });
    await say("masala dosa");
    const asked = await say("hmm, would my grandmother like this one");
    expect(asked.preview).toBeUndefined();
    await say("yes");
    expect((mock.model as MockLanguageModelV4).doStreamCalls).toHaveLength(2); expect(await orders()).toBe(0);
  });

  it("shows the model's suggestions as cards with real data, and lets the rules take the choice", async () => {
    const [one, two] = dishes.filter((d) => d.name.startsWith("Masala Dosa") && restaurants.find((r) => r.id === d.restaurant_id)!.is_open && restaurants.find((r) => r.id === d.restaurant_id)!.city === "Bengaluru");
    const mock = scripted([callOf("search_restaurants", { query: "masala dosa", limit: 20 }), callOf("show_options", { dish_ids: ["D9999", one!.id, two!.id] }), textOf("Which one?")]);
    const { say } = await chat({ diet: "veg", city: "Bengaluru" }, { engine: undefined, models: [mock] });
    const r = await say("my grandmother fancies dosa, show her a couple");
    expect(r.options!.length).toBeGreaterThan(0); for (const o of r.options!) expect(o.price).toBe(dishes.find((d) => d.id === o.dish_id)!.price);
    expect((await say("the first one")).preview!.items[0]!.dish_id).toBe(r.options![0]!.dish_id);
  });

  it.each([
    "Would she prefer Idli Sambar, Masala Dosa or a Margherita Pizza?", "We do have Idli Sambar and Masala Dosa if she wants to try those instead.",
  ])("turns dishes the model only named into cards: %s", async (offer) => {
    const mock = scripted([textOf(offer)]);
    const { say } = await chat({ diet: "veg", city: "Bengaluru" }, { engine: undefined, models: [mock] });
    const r = await say("my grandmother is hungry and hates chilli, order for two");
    expect(r.options!.map((o) => o.name.replace(/ \(.*/, "")).sort()).toEqual(["Idli Sambar", "Masala Dosa"]);
    expect((await say("the first one")).preview!.items[0]!).toMatchObject({ dish_id: r.options![0]!.dish_id, quantity: 2 });
  });

  it("adds the very card that was tapped or named, without asking the model again", async () => {
    for (const reply of [(n: string) => `Option 2: ${n}`, (n: string) => `${n.replace(/ \(.*/, "").toLowerCase()} please`]) {
      const mock = scripted([textOf("No pasta here. Would you like Chilli Paneer or Veg Hakka Noodles?")]); // a second model call would fail the turn
      const { say } = await chat({ diet: "veg", city: "Bengaluru" }, { engine: undefined, models: [mock] });
      const card = (await say("do you have pasta? my cousin is mad about it")).options![1]!;
      const r = await say(reply(card.name));
      expect(r.done).toMatchObject({ engine: "rules", fell_back: false });
      expect(r.preview!.items.map((i) => [i.dish_id, i.quantity])).toEqual([[card.dish_id, 1]]);
    }
  });

  it("leaves a model alone for a minute once its allowance is used up", async () => {
    const broke = { id: "broke", model: new MockLanguageModelV4({ doStream: async () => { throw new APICallError({ message: "", url: "", requestBodyValues: {}, statusCode: 429, isRetryable: false }); } }) };
    const spare = scripted([textOf("We have no pasta."), textOf("We have no pizza.")]);
    const { say } = await chat({ diet: "veg", city: "Bengaluru" }, { engine: undefined, models: [broke, spare] });
    expect((await say("do you have pasta? my cousin is mad about it")).done).toMatchObject({ model: "mock", fell_back: false });
    const calls = broke.model.doStreamCalls.length;
    expect((await say("and pizza? my cousin is mad about it too")).done).toMatchObject({ model: "mock", fell_back: false });
    expect(broke.model.doStreamCalls.length).toBe(calls);
  });

  it("never says an unsafe dish: the sentence goes, and safe cards take its place", async () => {
    const mock = scripted([textOf("Satay isn't available, but I can offer you Kung Pao Chicken or Chicken Kathi Roll. Would you like to try one of those instead?"), textOf("How about Kung Pao Chicken?")]);
    const { say } = await chat({ diet: "nonveg", city: "Delhi" }, { engine: undefined, models: [mock] });
    const r = await say("satay please, but peanuts put me in hospital");
    expect(r.text).toBe("Satay isn't available. This is safe for you and comes closest. Want it?");
    expect(r.options!.map((o) => o.name.replace(/ \(.*/, ""))).toEqual(["Chicken Kathi Roll"]);
    const again = await say("hmm, my cousin wouldn't like that, what else is there?");
    expect(again.text).not.toMatch(/kung pao/i);
    expect(again.options!.every((o) => !o.allergens.includes("peanut"))).toBe(true);
    const { prompt } = (mock.model as MockLanguageModelV4).doStreamCalls[0]!;
    expect(JSON.stringify(prompt[0])).toMatch(/never suggest them: [^.]*Kung Pao Chicken/);
  });

  it("says how long an allergy is remembered when the model claims it saved it", async () => {
    const { say } = await chat({ diet: "veg", city: "Delhi" }, { engine: undefined, models: [scripted([textOf("Veg Manchurian contains soy. I have updated your profile to avoid soy, so I will only suggest safe options.")])] });
    const r = await say("is there soy in the veg manchurian? I react badly to it");
    expect(r.text).toContain("Veg Manchurian contains soy. I'll remember that for the rest of this chat.");
    expect(r.text).not.toMatch(/updated your profile/);
  });

  it("adds a dish once when the model sends the same call twice", async () => {
    const add = (id: string) => ({ type: "tool-call", toolCallId: id, toolName: "add_to_cart", input: JSON.stringify({ dish_id: "D0001" }) });
    const { say } = await chat({ diet: "veg", city: "Bengaluru" }, { engine: undefined, models: [scripted([reply(add("a"), add("b")), textOf("Added it.")])] });
    expect((await say("my grandmother would like whatever you think is crisp")).preview!.items.map((i) => [i.dish_id, i.quantity])).toEqual([["D0001", 1]]);
  });

  it("says that a card from another restaurant replaces the cart", async () => {
    const mock = scripted([textOf("No momos, but we have Pani Puri and Vada Pav.")]);
    const { say } = await chat({ diet: "veg", city: "Bengaluru" }, { engine: undefined, models: [mock] });
    const { preview } = await say("veg hakka noodles");
    const r = await say("any momos around? my cousin is mad about them");
    expect(r.options!.every((o) => o.replaces && o.restaurant !== preview!.restaurant!.name)).toBe(true);
    expect(r.text).toMatch(/replaces your cart/);
    expect((await say(`Option 1: ${r.options![0]!.name}`)).preview!.items.map((i) => i.dish_id)).toEqual([r.options![0]!.dish_id]);
  });

  it("shows only the model's last answer when it also spoke before searching", async () => {
    const early = reply({ type: "text-start", id: "t" }, { type: "text-delta", id: "t", delta: "We have no pasta." }, { type: "text-end", id: "t" }, { type: "tool-call", toolCallId: "s", toolName: "search_restaurants", input: JSON.stringify({ query: "veg hakka noodles" }) });
    const { say } = await chat({ diet: "veg", city: "Bengaluru" }, { engine: undefined, models: [scripted([early, textOf("No pasta, but the noodles are close.")])] });
    expect((await say("do you have pasta? my cousin is mad about it")).text).toBe("No pasta, but the noodles are close.");
  });

  it("doesn't show a dearer dish as the cheaper one", async () => {
    const dear = dishes.find((d) => d.name.startsWith("Kadai Paneer") && d.price > 300 && restaurants.find((r) => r.id === d.restaurant_id)!.is_open && restaurants.find((r) => r.id === d.restaurant_id)!.city === "Bengaluru")!;
    const mock = scripted([callOf("search_restaurants", { query: "kadai paneer", limit: 20 }), callOf("show_options", { dish_ids: [dear.id] }), textOf("Nothing cheaper, sorry.")]);
    const { say } = await chat({ diet: "veg", city: "Bengaluru" }, { engine: undefined, models: [mock] });
    await say("kadai paneer");
    expect((await say("ouch, my grandmother says that costs too much, cheaper please")).options).toBeUndefined();
  });

  it("carries out the yes to replacing the cart itself", async () => {
    const other = dishes.find((d) => d.name.startsWith("Gulab Jamun") && restaurants.find((r) => r.id === d.restaurant_id)!.is_open && restaurants.find((r) => r.id === d.restaurant_id)!.city === "Delhi")!;
    const mock = scripted([callOf("add_to_cart", { dish_id: other.id }), textOf("That is from another restaurant.")]);
    const { say } = await chat({ diet: "veg", city: "Delhi" }, { engine: undefined, models: [mock] });
    await say("pav bhaji");
    const asked = await say("my grandmother would rather have gulab jamun");
    expect(asked.text).toMatch(/replace your cart/); expect(asked.preview).toBeUndefined();
    expect((await say("yes")).preview!.items.map((i) => i.dish_id)).toEqual([other.id]);
  });

  it("reads \"nonveg\" among the allergies as a diet", async () => {
    const mock = scripted([callOf("search_restaurants", { query: "thali", avoid_allergens: ["nonveg"] }), textOf("There is a veg thali.")]);
    const { say } = await chat({ diet: "nonveg", city: "Mumbai" }, { engine: undefined, models: [mock] });
    const r = await say("my grandmother only has thalis");
    expect(r.starts[0]!.args).toMatchObject({ diet: "veg" }); expect(r.starts[0]!.args.avoid_allergens ?? []).toEqual([]);
  });

  it("swaps in the cheaper dish that was picked from the model's cards", async () => {
    const cheap = dishes.find((d) => d.id === "D0769")!; // Rasmalai (Large), ₹124, the best rated one in Bengaluru
    const mock = scripted([callOf("search_restaurants", { query: "rasmalai", max_price: 183 }), callOf("show_options", { dish_ids: [cheap.id] }), textOf("How about this one?")]);
    const { say } = await chat({ diet: "veg", city: "Bengaluru" }, { engine: undefined, models: [mock] });
    await say("kadai paneer");
    const offer = await say("my grandmother calls that pricey, what else is like it but cheaper?");
    expect(offer.options!.map((o) => o.dish_id)).toEqual([cheap.id]);
    expect((await say("the first one")).preview!.items.map((i) => i.dish_id)).toEqual([cheap.id]);
  });

  it("remembers an allergy that only the model understood, and clears the cart of it", async () => {
    const mock = scripted([callOf("search_restaurants", { query: "dosa", avoid_allergens: ["dairy"] }), textOf("Noted.")]);
    const { say } = await chat({ diet: "nonveg", city: "Bengaluru" }, { engine: undefined, models: [mock] });
    await say("butter chicken");
    const r = await say("grandmother balloons after anything creamy");
    expect(r.text).toMatch(/took this out of your cart: Butter Chicken.*contains dairy/);
    expect((await say("butter chicken")).preview).toBeUndefined();
  });
});
