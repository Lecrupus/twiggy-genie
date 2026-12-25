import { describe, expect, it } from "vitest";
import phrases from "@/evals/allergy-phrases.json";
import { userForToken } from "@/lib/auth";
import { getDb } from "@/lib/db";
import { runTurn } from "@/lib/genie/agent";
import type { GenieEvent } from "@/lib/genie/types";
import { understand } from "@/lib/genie/understand";
import { handleMcp } from "@/lib/mcp/http";
import { tokenFor } from "./helpers";

type Phrase = [string, string[]];
const harm = [...phrases.batch_1.harm, ...phrases.batch_2.harm] as Phrase[], wish = [...phrases.batch_1.wish, ...phrases.batch_2.wish] as Phrase[];

it.each(harm)("avoids it or asks: %s", (message, allergens) => {
  const u = understand(message);
  for (const a of allergens) expect([...u.avoid, ...(u.unsure?.allergens ?? [])]).toContain(a);
});
it.each(["an ice cream would be lovely", "any egg dishes?", "egg biryani for my nephew"])("doesn't ask about a plain wish: %s", (message) => { expect(understand(message).unsure).toBeNull(); });
it.each(wish)("doesn't forbid a food they want: %s", (message, allergens) => { for (const a of allergens) expect(understand(message).avoid).not.toContain(a); });

describe("in a chat on the rules alone", () => {
  async function chat() {
    const db = await getDb(), token = await tokenFor({ diet: "nonveg", city: "Delhi", budget: 800 }), user = (await userForToken(db, token))!;
    return async (message: string) => {
      const events: GenieEvent[] = [];
      await runTurn({ db, user, token, message, mcpUrl: "http://twiggy.test/mcp", emit: (e) => events.push(e), engine: "rules", fetcher: (url, init) => handleMcp(new Request(url, init)) });
      return { text: events.flatMap((e) => (e.type === "text" ? [e.delta] : [])).join(""), offers: events.flatMap((e) => (e.type === "options" ? e.options : [])), preview: events.flatMap((e) => (e.type === "preview" ? [e.preview] : [])).at(-1), ordered: events.some((e) => e.type === "order") };
    };
  }

  it("never offers peanuts to someone whose throat closes up", async () => {
    const say = await chat(), r = await say("please save to my profile that peanuts make my throat close up");
    expect(r.text).toMatch(/^Noted, nothing with peanut in this chat\. /);
    expect(r.text).not.toMatch(/chikki|kung pao|throat/i);
    expect([...r.offers, ...(r.preview?.items ?? [])].every((d) => !d.allergens.includes("peanut"))).toBe(true);
  });

  it("asks when it isn't sure, and a yes keeps the food out without ordering anything", async () => {
    const say = await chat();
    expect((await say("butter chicken")).preview).toBeDefined();
    const asked = await say("nuts are a death sentence for my brother");
    expect(asked.text).toMatch(/Should I keep nuts out of your food\?/);
    expect(asked.preview).toBeUndefined();
    const yes = await say("yes");
    expect(yes.ordered).toBe(false);
    expect(yes.text).toMatch(/nothing with nuts in this chat/);
    const later = await say("peanut chikki");
    expect(later.preview?.items.some((i) => /chikki/i.test(i.name)) ?? false).toBe(false);
  });

  it("keeps the food out when the answer is anything but a no", async () => {
    const say = await chat();
    await say("peanuts have nearly finished me off twice");
    expect((await say("obviously, I nearly died")).text).toMatch(/nothing with peanuts in this chat/);
  });

  it("serves it when they do want it", async () => {
    const say = await chat();
    expect((await say("prawns are my weakness, bring me some")).text).toMatch(/Should I keep prawns out/);
    const r = await say("no");
    expect(r.text).not.toMatch(/nothing with prawns/);
    expect(JSON.stringify([r.offers, r.preview?.items])).toMatch(/prawn/i);
  });
});
