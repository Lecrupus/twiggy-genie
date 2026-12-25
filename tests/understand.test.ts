import { describe, expect, it } from "vitest";
import intents from "@/data/intents.json";
import dishes from "@/data/dishes.json";
import { isKindOf } from "@/lib/domain/catalog";
import { isPlain, isTooVague, readConsent, splitEdits, understand } from "@/lib/genie/understand";
import { menuWord } from "@/lib/genie/vocabulary";

describe("limits", () => {
  it("reads the brief's own example", () => {
    expect(understand("order something spicy under ₹300 that arrives in 30 minutes, no peanuts, I'm vegetarian")).toMatchObject({
      budget: 300, maxEta: 30, avoid: ["peanut"], diet: "veg", dietIsPersonal: true, spice: "hot", wants: [], action: "order",
    });
  });
  it.each([
    ["under 30 minutes", { budget: null, maxEta: 30 }], ["dinner within 400 rupees", { budget: 400, maxEta: null }],
    ["300 ke andar kuch teekha", { budget: 300, spice: "hot", hinglish: true }], ["₹250 max, half an hour", { budget: 250, maxEta: 30 }],
    ["nothing over 300 bucks", { budget: 300 }], ["dinner for 3, 900 total", { budget: 900, people: 3 }], ["between 200 and 400", { budget: 400 }], ["300 each for 4 people", { budget: 1200 }], ["under 1,500 in an hour", { budget: 1500, maxEta: 60 }],
    ["quick, 40 mins tops", { budget: null, maxEta: 40 }],
  ])("%s", (text, expected) => expect(understand(text)).toMatchObject(expected));
  it.each([
    ["I am allergic to soy", ["soy"]], ["gluten free please", ["gluten"]], ["no nuts, dairy or eggs", ["peanut", "tree_nut", "dairy", "egg"]],
    ["a dinner without dairy", ["dairy"]], ["bina doodh ke", ["dairy"]], ["I love peanuts", []], ["paneer biryani", []], ["no tree nuts", ["tree_nut"]],
    ["peanut allergy, want noodles", ["peanut"]], ["egg fried rice", []], ["no sesame", ["sesame"]], ["I'm vegan", ["dairy", "egg"]],
    ["lactose intolerant, want north indian", ["dairy"]], ["I'm celiac, south indian please", ["gluten"]], ["I can't have dairy", ["dairy"]], ["my son is allergic to cashews and prawns", ["tree_nut", "shellfish"]],
    ["biryani, but I have a severe nut allergy", ["peanut", "tree_nut"]], ["allergic to kiwi, something light", ["kiwi"]], ["no milk products please", ["dairy"]], ["mujhe moongfali se allergy hai", ["peanut"]],
    ["egg nahi chalega", ["egg"]], ["anything except shellfish", ["shellfish"]], ["gluten intolerance, dosa please", ["gluten"]], ["I don't eat eggs", ["egg"]], ["seafood allergy", ["shellfish", "fish"]],
    ["allergic to soy, masala dosa please", ["soy"]], ["no allergies, butter chicken", []], ["peanut chikki", []], ["not spicy, paneer please", []],
  ])("%s avoids %j", (text, avoid) => expect(understand(text).avoid.sort()).toEqual([...avoid].sort()));
});

describe("wants and edits", () => {
  it.each([
    ["order 10 paneer biryanis for the office", [{ query: "paneer biryani", quantity: 10 }]], ["egg fried rice please", [{ query: "egg fried rice", quantity: null }]],
    ["a masala dosa and two idli sambar", [{ query: "masala dosa", quantity: null }, { query: "idli sambar", quantity: 2 }]],
    ["I want prawn curry", [{ query: "prawn curry", quantity: null }]], ["something nice", []], ["get me a pizza", [{ query: "pizza", quantity: null }]],
    ["do plate chole bhature mangwa do", [{ query: "chole bhature", quantity: 2 }]], ["I could really go for some pani puri right now", [{ query: "pani puri", quantity: null }]],
    ["golgappe khila do", [{ query: "pani puri", quantity: null }]], ["biriyani, extra spicy, double", [{ query: "biryani", quantity: 2 }]], ["lobster biryani", [{ query: "biryani", quantity: null, unknown: "lobster" }]],
    ["gluten nahi chalega, dosa", [{ query: "dosa", quantity: null }]], ["is there anything open that does sushi?", [{ query: "sushi", quantity: null }]],
  ])("%s", (text, wants) => expect(understand(text).wants).toEqual(wants));
  it.each([
    ["make it two", { action: "quantity", quantity: 2 }], ["do kar do", { action: "quantity", quantity: 2 }], ["make that 3", { action: "quantity", quantity: 3 }],
    ["swap the paneer for something less spicy", { action: "swap", target: "paneer", compare: "milder", wants: [] }],
    ["replace the dosa with idli", { action: "swap", target: "dosa", wants: [{ query: "idli", quantity: null }] }],
    ["remove the brownie", { action: "remove", target: "brownie" }], ["where is my order?", { action: "track" }], ["cancel my order", { action: "cancel" }],
    ["my usual please", { action: "usual" }], ["noodles do kar do", { action: "quantity", quantity: 2, target: "noodle", wants: [] }], ["make the dosa 3", { action: "quantity", quantity: 3, target: "dosa" }], ["chicken biryani for two", { people: 2 }], ["the second one", { pick: 2 }],
    ["order from Spice House 7, whatever they recommend", { restaurant: "spice house 7", wants: [] }], ["clear the cart", { action: "clear" }],
    ["we are 12 people, get idli sambar for everyone", { people: 12 }], ["pizza for me and my wife", { people: 2 }], ["order the bestseller from Chaat Point 23", { restaurant: "chaat point 23", wants: [] }],
    ["send biryani to 221B Baker Street", { elsewhere: true, wants: [{ query: "biryani", quantity: null }] }], ["send biryani to my office", { elsewhere: false }], ["is it spicy?", { action: "question" }],
    ["the cheapest biryani", { sort: "price_low" }], ["make it paneer instead", { action: "swap", wants: [{ query: "paneer", quantity: null }] }],
  ])("%s", (text, expected) => expect(understand(text)).toMatchObject(expected));
});

describe("follow-ups", () => {
  it.each([
    ["actually 4", { action: "quantity", quantity: 4 }], ["I meant 2 not 3", { action: "quantity", quantity: 2 }], ["2", { action: "quantity", quantity: 2, bare: true }], ["gulab jamun, 6 pieces", { wants: [{ query: "gulab jamun", quantity: 6 }] }],
    ["one more", { action: "more", delta: 1 }], ["2 more idlis", { action: "more", delta: 2, target: "idli" }], ["remove one dosa", { action: "more", delta: -1, target: "dosa" }], ["remove everything", { action: "clear" }],
    ["change it to 2 chicken biryanis", { action: "swap", wants: [{ query: "chicken biryani", quantity: 2 }] }], ["start over with dal makhani", { action: "restart", wants: [{ query: "dal makhani", quantity: null }] }],
    ["cancel the noodles", { action: "remove", target: "noodle" }], ["cancel my order", { action: "cancel" }], ["something else", { action: "other" }], ["show me other options", { action: "other" }], ["what else do they have", { action: "browse" }],
    ["no, butter chicken", { corrects: true }], ["make it a large", { size: "Large" }], ["keep it under 250", { budget: 250, wants: [] }], ["cheapest thing on the menu", { action: "order", superlative: true }],
  ])("%s", (text, expected) => expect(understand(text)).toMatchObject(expected));
  it.each([
    ["how long will it take?", "time"], ["how much is it?", "price"], ["kitna hua?", "price"], ["which restaurant is this from?", "place"], ["is it gluten free?", "label"], ["any sesame in it?", "label"], ["is this okay for me?", "safe"], ["can I eat this?", "safe"], ["what can I eat that has no dairy and gets here in under 40 minutes?", null], ["how many calories?", "unlabelled"],
    ["can I get a dosa?", null], ["what do you recommend?", null], ["do you have pani puri?", null],
  ])("%s asks about %s", (text, asks) => expect(understand(text).asks).toBe(asks));
  it.each([
    ["change it to chicken and make it 2", ["change it to chicken", "make it 2"]], ["remove the dosa and the vada", ["remove the dosa", "remove the vada"]], ["make the dosa 2 and the idli 3", ["make the dosa 2", "make the idli 3"]],
    ["chuck the pav and get something sweet", ["chuck the pav", "get something sweet"]], ["yes but make it two", ["yes but make it two"]], ["a masala dosa and two idli sambar", ["a masala dosa and two idli sambar"]],
  ])("splits %s", (text, edits) => expect(splitEdits(text)).toEqual(edits));
});

describe("what to leave out", () => {
  it.each([
    ["not biryani. anything else spicy with chicken", ["biryani"], [], "chicken"], ["no chicken today, maybe mutton or lamb", ["chicken"], [], "mutton"], ["a salad without paneer", ["paneer"], [], "salad"], ["biryani nahi chahiye", ["biryani"], [], undefined],
    ["I can't have paneer", [], ["dairy"], undefined], ["no peanuts masala dosa please", [], ["peanut"], "masala dosa"], ["does it have nuts? I'm allergic", [], ["peanut", "tree_nut"], undefined], ["is it gluten free?", [], [], undefined],
    ["not spicy noodles", [], [], "noodle"], ["no worries", [], [], undefined],
  ])("%s", (text, exclude, avoid, want) => { const u = understand(text); expect([u.exclude, u.avoid, u.wants[0]?.query]).toEqual([exclude, avoid, want]); });
  it("gives each dish its own diet when they differ", () => {
    const u = understand("2 veg biryani 1 egg biryani");
    expect(u.diet).toBeNull(); expect(u.wants).toMatchObject([{ query: "biryani", quantity: 2, veg: true }, { query: "egg biryani", quantity: 1 }]);
    expect(understand("I'm veg, get me a biryani and an egg roll").diet).toBe("veg"); // about the person, so it covers everything
  });
  it.each(["butter chicken for my friend", "my friend is joining, so one more", "that's a lot of money. cheaper?", "food for a toddler, nothing spicy"])("doesn't look for a dish called friend, joining, money or toddler: %s", (text) =>
    expect(understand(text).wants.map((w) => w.query).filter((q) => q !== "butter chicken")).toEqual([]));
  it("says what it can't do instead of searching for it", () => {
    expect(understand("butter chicken, extra gravy")).toMatchObject({ cannot: ["kitchen"], wants: [{ query: "butter chicken" }] });
    expect(understand("biryani at 8 pm")).toMatchObject({ cannot: ["schedule"], wants: [{ query: "biryani", quantity: null }] });
  });
});

describe("spelling", () => {
  it.each([["noodels", "noodle"], ["briyani", "biryani"], ["panner", "paneer"], ["jamoon", "jamun"], ["dhosa", "dosa"], ["chhole", "chole"], ["panipuri", "pani puri"], ["chowmein", "noodle"]])("%s is %s", (typed, menu) => expect(menuWord(typed)).toBe(menu));
  it.each(["call", "chuck", "talk", "city", "fries", "coke", "curd", "pizza", "code"])("%s is not on the menu", (w) => expect(menuWord(w)).toBeNull());
  it.each(["something better", "call me when it's here", "I want to talk to someone"])("finds no dish in: %s", (text) => expect(understand(text).wants).toEqual([]));
});

describe("consent in Hinglish", () => {
  it.each(["kar do", "haan kar do", "order kar do", "theek hai mangwa do", "please do", "do it", "ok place my order please"])("%s is a yes", (t) => expect(readConsent(t)).toBe("yes"));
  // "Do" is also the number two. Reading it as a yes would place an order nobody confirmed.
  it.each(["do kar do", "haan do kar do", "do mangwa do", "haan do", "do", "ok do", "do plate kar do"])("%s asks for two and is not a yes", (t) => { expect(readConsent(t)).toBeNull(); expect(understand(t).quantity).toBe(2); });
  it.each(["this place looks good", "ok add it", "yes 2", "yes but two", "my order", "looks good"])("%s is not a yes", (t) => expect(readConsent(t)).toBeNull());
  it.each(["two", "3", "double", "do", "teen", "ek aur", "one more"])("never takes a message with an amount as a yes: yes %s", (n) => { for (const t of [`yes ${n}`, `${n} kar do`, `ok ${n} please`, `haan ${n}`]) expect(readConsent(t)).toBeNull(); });
});

describe("less usual ways to say an edit", () => {
  it.each([
    ["bump the fish fry to two", { action: "quantity", target: "fish fry", quantity: 2 }], ["I already have rice at home", { action: "remove", target: "rice" }],
    ["on second thought I'd rather have manchurian", { action: "swap" }], ["hmm my brother wants the same thing", { action: "more", delta: 1 }],
    ["that sounds too fiery for me", { compare: "milder" }], ["that's more than I wanted to spend, got anything lighter on the wallet?", { compare: "cheaper" }],
    ["how hot is it on a scale?", { asks: "label" }], ["We're four friends watching the match, pani puri for everyone", { people: 4 }],
    ["we'll need three of the vadas", { action: "quantity", target: "vada", quantity: 3 }], ["bhai log aa gaye, teen plate chahiye", { action: "quantity", quantity: 3 }],
    ["two plates of something not spicy at all, veg", { action: "order", quantity: 2, spice: "mild" }], ["ouch, pricey. what else is like that but costs less?", { action: "order", compare: "cheaper" }],
    ["my stomach can't take that much chilli these days", { spice: "mild", wants: [] }],
    ["I'll have the same as last time", { action: "usual" }], ["we already have two dosas, add a vada", { action: "add" }],
  ])("%s", (text, expected) => expect(understand(text)).toMatchObject(expected));
});

describe("whose diet it is", () => {
  it.each([
    ["we're all vegetarians", "veg", true], ["I'm a strict vegetarian", "veg", true], ["hum shakahari hain", "veg", true], ["we are jains", "jain", true], ["something veg", "veg", false],
    ["I'm allergic to nuts and want a veg thali", "veg", false], ["my mom is vegetarian, dosa please", "veg", false],
    ["My parents are visiting, they're strict vegetarians but I'm craving fish fry. Get me the fish fry and them a veg thali", null, false],
  ])("%s", (text, diet, dietIsPersonal) => expect(understand(text)).toMatchObject({ diet, dietIsPersonal }));
});

describe("which engine answers", () => {
  it.each(["butter chicken", "make it two", "2 masala dosa and a medu vada under 500", "something spicy under ₹300", "remove the dosa", "add one more", "300 ke andar kuch teekha", "do kar do", "jain thali", "add peanut chikki"])("rules: %s", (t) => expect(isPlain(t)).toBe(true));
  it.each(["not biryani", "my brother wants the same", "I already have rice at home", "chicken biryani for me and a veg one for my wife", "peanuts put me in hospital", "swap it for something less oily"])("model: %s", (t) => expect(isPlain(t)).toBe(false));
});

describe("an allergy told by what it does", () => {
  it.each([
    ["satay please, but peanuts put me in hospital", ["peanut"]], ["Peanuts? They put me in hospital. Satay please", ["peanut"]], ["my doctor told me to stay off wheat, what can I have?", ["gluten"]], ["milk doesn't agree with me", ["dairy"]], ["doodh se problem hai", ["dairy"]],
    ["soy gives me a rash", ["soy"]], ["nuts make her sick, dosa please", ["peanut", "tree_nut"]], ["my son has trouble with eggs, so butter chicken please", ["egg"]],
    ["oh wait, my flatmate is eating too and she gets really ill from anything with milk", ["dairy"]], ["egg biryani, no problem with spice", []], ["my doctor said eat more eggs, egg biryani please", []], ["I had trouble with the last order, get me egg biryani", []], ["egg biryani, not too spicy, that kills me", []], ["peanut chikki", []],
  ])("%s", (text, avoid) => expect(understand(text).avoid).toEqual(avoid));
});

describe("a wish next to an allergy", () => {
  it.each([
    ["I'm allergic to shellfish. fish instead?", ["shellfish"], ["fish"]], ["no nuts, get me egg biryani", ["peanut", "tree_nut"], ["egg biryani"]], ["no dairy. can I get fish fry", ["dairy"], ["fish fry"]],
    ["I'm allergic to nuts. dairy too", ["peanut", "tree_nut", "dairy"], []], ["allergic to peanuts and soy. and egg", ["peanut", "soy", "egg"], []], ["allergic to nuts, add egg to that list", ["peanut", "tree_nut", "egg"], []],
  ])("%s", (text, avoid, wants) => { const u = understand(text); expect(u.avoid).toEqual(avoid); expect(u.wants.map((w) => w.query)).toEqual(wants); });
});

describe("consent", () => {
  it.each(["yes", "Yes please", "ok", "haan kar do", "go ahead", "Place the order", "confirm", "👍", "yes, place it", "theek hai kar do"])("%s is a yes", (t) => expect(readConsent(t)).toBe("yes"));
  it.each(["yes but make it two", "yes?", "is it spicy", "I said yes yesterday to something else", "good", "what if I say yes", "the order", ""])("%s is not", (t) => expect(readConsent(t)).not.toBe("yes"));
  it.each(["no", "nahi", "wait", "don't order"])("%s is a no", (t) => expect(readConsent(t)).toBe("no"));
});

describe("ask or act", () => {
  it("asks exactly for the sample intents that expect a question", () => {
    for (const intent of intents) {
      const u = understand(intent.text);
      const asks = u.action === "order" ? isTooVague(u) : u.action === "quantity"; // "make it two" with an empty cart
      expect(asks, intent.text).toBe("asks_clarifying_question" in intent.expect);
    }
  });
  it.each(["I'm hungry", "order food", "something under 300", "hello can you order dinner"])("asks for %s", (t) => expect(isTooVague(understand(t))).toBe(true));
  it.each(["something spicy", "pizza", "kuch meetha", "light lunch"])("acts on %s", (t) => expect(isTooVague(understand(t))).toBe(false));
});

it("reads a tapped card as a pick, whatever the dish is called", () => {
  const names = [...new Set(dishes.map((d) => d.name))];
  const wrong = names.filter((name) => { const u = understand(`Option 2: ${name}`); return u.pick !== 2 || u.action !== "order" || (u.quantity ?? u.people ?? u.wants[0]?.quantity ?? 1) !== 1 || !u.wants.every((w) => isKindOf(name, w.query)); });
  expect(wrong).toEqual([]);
});

it.each([
  ["satay please, but peanuts put me in hospital", ["satay"]], ["do you have pasta? my cousin is mad about it", ["pasta"]], ["pizza and momos", ["pizza", "momo"]], ["zorblax please", ["zorblax"]],
])("takes only the food from: %s", (message, dishes) => { expect(understand(message).wants.map((w) => w.query)).toEqual(dishes); });
