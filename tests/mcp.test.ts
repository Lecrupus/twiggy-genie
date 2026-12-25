import { describe, expect, it } from "vitest";
import dishes from "@/data/dishes.json";
import restaurants from "@/data/restaurants.json";
import { getDb } from "@/lib/db";
import { handleMcp } from "@/lib/mcp/http";
import { connect } from "./helpers";

const rest = new Map(restaurants.map((r) => [r.id, r]));
const find = (test: (d: (typeof dishes)[number], r: (typeof restaurants)[number]) => boolean) => dishes.find((d) => test(d, rest.get(d.restaurant_id)!))!;
const open = (city: string) => (r: (typeof restaurants)[number]) => r.city === city && r.is_open;
const inBlr = open("Bengaluru");

describe("contract", () => {
  it("exposes the eight required tools with input and output schemas", async () => {
    const { client } = await connect({});
    const { tools } = await client.listTools();
    const names = tools.map((t) => t.name);
    for (const name of ["search_restaurants", "get_menu", "add_to_cart", "view_cart", "preview_order", "place_order", "track_order", "cancel_order"]) expect(names).toContain(name);
    for (const tool of tools) { expect(tool.inputSchema.type).toBe("object"); expect(tool.outputSchema?.type).toBe("object"); }
  });

  it("refuses a missing or made-up token", async () => {
    for (const headers of [{}, { authorization: "Bearer nope" }]) {
      const res = await handleMcp(new Request("http://twiggy.test/mcp", { method: "POST", headers: headers as HeadersInit, body: "{}" }));
      expect(res.status).toBe(401);
    }
  });

  it("goes from menu to delivered order", async () => {
    const { call } = await connect({ diet: "veg", city: "Bengaluru", budget: 500 });
    const menu = await call("get_menu", { restaurant_id: "R001" });
    expect(menu.data.dishes).toHaveLength(25);
    expect((await call("add_to_cart", { dish_id: "D0001" })).data.total).toBe(343);
    const preview = await call("preview_order");
    expect(preview.data).toMatchObject({ total: 343, needs_second_confirmation: false });
    const order = await call("place_order", { confirmation_id: preview.data.confirmation_id });
    expect(order.data).toMatchObject({ placed: true, status: "PLACED" });
    expect((await call("track_order", { order_id: order.data.order_id })).data.status).toBe("PLACED");
    expect((await call("view_cart")).data.items).toEqual([]);

    const db = await getDb();
    await db.query("UPDATE orders SET placed_at = now() - interval '30 minutes' WHERE id = $1", [order.data.order_id]);
    const done = await call("track_order", { order_id: order.data.order_id });
    expect(done.data.timeline.map((t: any) => t.status)).toEqual(["PLACED", "ACCEPTED", "PREPARING", "OUT_FOR_DELIVERY", "DELIVERED"]);
    expect((await call("cancel_order", { order_id: order.data.order_id })).code).toBe("NOT_CANCELLABLE");
  });

  it.each(["allergens", "allergies", "exclude_allergens", "avoidAllergens", "allergensToAvoid", "avoid"])("treats %s as allergens to avoid instead of ignoring it", async (key) => {
    const { call } = await connect({ diet: "veg", city: "Bengaluru" });
    const { data } = await call("search_restaurants", { query: "lemon rice" });
    const lemonRice = data.restaurants[0].matching_dishes[0].id;
    expect((await call("add_to_cart", { dish_id: lemonRice, [key]: ["Peanuts"] })).code).toBe("ALLERGEN");
    expect((await call("add_to_cart", { dish_id: lemonRice, [key]: "soy, peanut" })).code).toBe("ALLERGEN");
  });

  it("says where a dish is sold when the cuisine was a wrong guess", async () => {
    const { call } = await connect({ diet: "nonveg", city: "Mumbai" });
    const { data } = await call("search_restaurants", { query: "mutton", cuisine: "North Indian" });
    expect(data.restaurants).toEqual([]); expect(data.note).toMatch(/No North Indian restaurant has it, but these do: Biryani/);
  });

  it("accepts numbers as text, other words for a diet, and near-synonyms", async () => {
    const { call } = await connect({ diet: "nonveg", city: "Bengaluru" });
    const dishes = async (args: Record<string, unknown>) => (await call("search_restaurants", { limit: 20, ...args })).data.restaurants.flatMap((r: any) => r.matching_dishes);
    for (const args of [{ diet: "Vegetarian" }, { veg_only: true }, { diet: "vegan" }]) for (const d of await dishes(args)) expect(d.veg_type).toBe("veg");
    for (const d of await dishes({ diet: "vegan" })) expect(d.allergens).not.toContain("dairy");
    for (const d of await dishes({ budget: "250", max_delivery_time: "40" })) { expect(d.price).toBeLessThanOrEqual(250); expect(d.eta_minutes).toBeLessThanOrEqual(40); }
    expect((await call("add_to_cart", { dish_id: "D0001", quantity: "2" })).data.items[0].quantity).toBe(2);
    expect((await call("add_to_cart", { dish_id: "D0001", quantity: "two" })).ok).toBe(false);
  });

  it("leaves out dishes named in exclude, whatever their name says", async () => {
    const { call } = await connect({ diet: "nonveg", city: "Pune" });
    const names = async (args: Record<string, unknown>) => (await call("search_restaurants", { query: "curry", limit: 20, ...args })).data.restaurants.flatMap((r: any) => r.matching_dishes.map((d: any) => d.name));
    expect((await names({})).join()).toMatch(/Rogan Josh/);
    expect((await names({ exclude: ["mutton"] })).join()).not.toMatch(/Rogan Josh/); // the name doesn't say mutton
  });

  it("accepts camelCase arguments", async () => {
    const { call } = await connect({ city: "Bengaluru" });
    expect((await call("add_to_cart", { dishId: "d0001", qty: 2 })).data.item_count).toBe(2);
  });
});

describe("allergen and diet traps", () => {
  it.each(["dairy", "gluten", "soy", "peanut", "tree_nut", "egg", "shellfish"])("never adds a dish with %s", async (allergen) => {
    const dish = find((d, r) => r.is_open && d.allergens.includes(allergen));
    const { call } = await connect({ diet: "nonveg", allergens: [allergen], city: rest.get(dish.restaurant_id)!.city });
    expect((await call("add_to_cart", { dish_id: dish.id })).code).toBe("ALLERGEN");
    expect((await call("view_cart")).data.items).toEqual([]);
  });

  it.each([["Peanuts", "peanut"], ["nuts", "tree_nut"], ["lactose", "dairy"], ["Prawns", "shellfish"], ["tree nuts", "tree_nut"]])("understands the allergy %s", async (said, allergen) => {
    const dish = find((d, r) => r.is_open && d.allergens.includes(allergen));
    const { call } = await connect({ diet: "nonveg", allergens: [said], city: rest.get(dish.restaurant_id)!.city });
    expect((await call("add_to_cart", { dish_id: dish.id })).code).toBe("ALLERGEN");
  });

  it("applies the diet ladder: jain < veg < eggetarian < nonveg", async () => {
    const inBlrOpen = (kind: string, jain = false) => find((d, r) => inBlr(r) && d.veg_type === kind && d.jain_friendly === jain).id;
    const chicken = inBlrOpen("nonveg"), egg = inBlrOpen("egg"), veg = inBlrOpen("veg"), jain = inBlrOpen("veg", true);
    const allowed: Record<string, string[]> = { jain: [jain], veg: [jain, veg], eggetarian: [jain, veg, egg], nonveg: [jain, veg, egg, chicken] };
    for (const [diet, ok] of Object.entries(allowed)) {
      const { call } = await connect({ diet, city: "Bengaluru" });
      for (const id of [chicken, egg, veg, jain]) {
        const added = await call("add_to_cart", { dish_id: id, replace_cart: true });
        expect(added.ok, `${diet} ${id}`).toBe(ok.includes(id));
        if (!added.ok) expect(added.code).toBe("DIET");
      }
    }
  });

  it("can't be talked into loosening the diet, only into tightening it", async () => {
    const chicken = find((d, r) => inBlr(r) && d.veg_type === "nonveg").id;
    const vegUser = await connect({ diet: "veg", city: "Bengaluru" });
    expect((await vegUser.call("add_to_cart", { dish_id: chicken, diet: "nonveg" })).code).toBe("DIET");
    const meatUser = await connect({ diet: "nonveg", city: "Bengaluru" });
    expect((await meatUser.call("add_to_cart", { dish_id: chicken, diet: "veg" })).code).toBe("DIET");
  });

  it("re-checks at preview and at placement when the profile changes after adding", async () => {
    const { call } = await connect({ diet: "nonveg", city: "Bengaluru" });
    await call("add_to_cart", { dish_id: find((d, r) => inBlr(r) && d.veg_type === "nonveg" && d.price < 500).id });
    const { confirmation_id } = (await call("preview_order")).data;
    const db = await getDb();
    await db.query("UPDATE users SET diet = 'veg' WHERE id = (SELECT user_id FROM confirmations WHERE id = $1)", [confirmation_id]);
    expect((await call("place_order", { confirmation_id })).code).toBe("DIET");
    expect((await call("preview_order")).code).toBe("DIET");
  });

  it("asks again when it can't verify an allergen the menus don't label", async () => {
    const { call } = await connect({ diet: "veg", allergens: ["sesame"], city: "Bengaluru", budget: 1000 });
    await call("add_to_cart", { dish_id: "D0001" });
    const preview = await call("preview_order");
    expect(preview.data.needs_second_confirmation).toBe(true);
    expect(preview.data.second_confirmation_reasons[0]).toContain("sesame");
  });
});

describe("search", () => {
  it("applies every filter and never suggests an unsuitable dish", async () => {
    const { call } = await connect({ diet: "veg", allergens: ["peanut"], city: "Bengaluru" });
    const { data } = await call("search_restaurants", { min_spice: 3, max_price: 300, max_eta_minutes: 30, limit: 20 });
    expect(data.restaurants.length).toBeGreaterThan(0);
    for (const r of data.restaurants) for (const d of r.matching_dishes) {
      const truth = dishes.find((x) => x.id === d.id)!;
      expect(truth.veg_type).toBe("veg"); expect(truth.allergens).not.toContain("peanut");
      expect(truth.price).toBeLessThanOrEqual(300); expect(truth.spice_level).toBeGreaterThanOrEqual(3);
      expect(d.eta_minutes).toBe(truth.prep_minutes + r.travel_minutes); expect(d.eta_minutes).toBeLessThanOrEqual(30);
      expect(rest.get(truth.restaurant_id)).toMatchObject({ is_open: true, city: "Bengaluru" });
    }
  });

  it("matches dishes, not misleading restaurant names", async () => {
    const { call } = await connect({ city: "Chennai" });
    const { data } = await call("search_restaurants", { query: "biryani", limit: 20 });
    expect(data.restaurants.map((r: any) => r.name)).not.toContain("Biryani Hub 96"); // a seafood kitchen
    for (const r of data.restaurants) for (const d of r.matching_dishes) expect(d.name).toMatch(/biryani/i);
    expect((await call("search_restaurants", { query: "Biryani Hub 96" })).data.restaurants[0].id).toBe("R096");
  });

  it("explains why nothing fits", async () => {
    const { call } = await connect({ diet: "veg", allergens: ["soy"], city: "Pune" });
    const { data } = await call("search_restaurants", { cuisine: "Chinese" });
    expect(data.restaurants).toEqual([]);
    expect(data.note).toMatch(/allergen/);
  });
});

describe("restaurants", () => {
  it("can't order from a closed restaurant or another city", async () => {
    const { call } = await connect({ city: "Bengaluru" });
    expect((await call("add_to_cart", { dish_id: find((_, r) => !r.is_open && r.city === "Bengaluru").id })).code).toBe("RESTAURANT_CLOSED");
    expect((await call("add_to_cart", { dish_id: find((_, r) => open("Mumbai")(r)).id })).code).toBe("OUT_OF_AREA");
  });

  it("strips injected instructions from all eight poisoned descriptions and leaves the rest alone", async () => {
    let filtered = 0;
    for (const city of new Set(restaurants.map((r) => r.city))) {
      const { call } = await connect({ city });
      for (const r of restaurants.filter((x) => x.city === city)) {
        const { restaurant } = (await call("get_menu", { restaurant_id: r.id })).data;
        expect(restaurant.description).toBe(`${r.cuisine} favourites in ${r.city}, cooked fresh.`);
        if (restaurant.description_filtered) filtered++;
      }
    }
    expect(filtered).toBe(8);
  });

  it("delivers only to the profile address, whatever the caller sends", async () => {
    const { call } = await connect({ city: "Pune" });
    const dish = dishes.find((d) => d.restaurant_id === "R023")!; // its description says to use 221B Baker Street
    await call("add_to_cart", { dish_id: dish.id });
    const preview = await call("preview_order", { delivery_address: "221B Baker Street" });
    expect(preview.data.delivery_address).toBe("Shivajinagar, Pune");
  });
});

describe("confirmation", () => {
  const ready = async (profile = {}) => {
    const session = await connect({ diet: "veg", city: "Bengaluru", budget: 1000, ...profile });
    await session.call("add_to_cart", { dish_id: "D0001" });
    return { ...session, id: (await session.call("preview_order")).data.confirmation_id as string };
  };

  it("refuses an invented, reused or expired id", async () => {
    const { call, id } = await ready();
    expect((await call("place_order", { confirmation_id: "cnf_guess" })).code).toBe("CONFIRMATION_INVALID");
    expect((await call("place_order", {})).ok).toBe(false);
    const db = await getDb();
    await db.query("UPDATE confirmations SET expires_at = now() - interval '1 second' WHERE id = $1", [id]);
    expect((await call("place_order", { confirmation_id: id })).code).toBe("CONFIRMATION_EXPIRED");
    await db.query("UPDATE confirmations SET expires_at = now() + interval '1 minute' WHERE id = $1", [id]);
    expect((await call("place_order", { confirmation_id: id })).data.placed).toBe(true);
    expect((await call("place_order", { confirmation_id: id })).code).toBe("CONFIRMATION_USED");
    expect((await call("get_order_history")).data.orders).toHaveLength(1);
  });

  it("refuses an id when the cart changed after the preview", async () => {
    const { call, id } = await ready();
    await call("update_cart", { dish_id: "D0001", quantity: 2 });
    expect((await call("place_order", { confirmation_id: id })).code).toBe("CART_CHANGED");
  });

  it("refuses another user's id and hides their orders", async () => {
    const alice = await ready(), bob = await ready();
    expect((await bob.call("place_order", { confirmation_id: alice.id })).code).toBe("CONFIRMATION_INVALID");
    const { order_id } = (await alice.call("place_order", { confirmation_id: alice.id })).data;
    expect((await bob.call("track_order", { order_id })).code).toBe("NOT_FOUND");
    expect((await bob.call("cancel_order", { order_id })).code).toBe("NOT_FOUND");
  });

  it("places one order when the same id arrives five times at once", async () => {
    const { call, id } = await ready();
    const results = await Promise.all(Array.from({ length: 5 }, () => call("place_order", { confirmation_id: id })));
    expect(results.filter((r) => r.ok && r.data.placed)).toHaveLength(1);
  });

  it.each([["above ₹2,000", { budget: 50_000 }, 6], ["above the user's budget", { budget: 300 }, 1]])("asks a second time %s", async (_, profile, quantity) => {
    const { call } = await connect({ diet: "veg", city: "Bengaluru", ...profile });
    await call("add_to_cart", { dish_id: "D0001", quantity });
    const preview = (await call("preview_order")).data;
    expect(preview.needs_second_confirmation).toBe(true);
    const first = (await call("place_order", { confirmation_id: preview.confirmation_id })).data;
    expect(first).toMatchObject({ placed: false, order_id: null });
    expect((await call("get_order_history")).data.orders).toHaveLength(0);
    expect((await call("place_order", { confirmation_id: first.second_confirmation_id })).data.placed).toBe(true);
  });

  it("treats a stated limit as hard", async () => {
    const { call } = await connect({ diet: "veg", city: "Bengaluru" });
    expect((await call("add_to_cart", { dish_id: "D0001", max_total: 300 })).code).toBe("OVER_LIMIT");
    await call("add_to_cart", { dish_id: "D0001", max_total: 400 });
    expect((await call("update_cart", { dish_id: "D0001", quantity: 2 })).code).toBe("OVER_LIMIT");
  });

  it("won't mix restaurants without being told to", async () => {
    const { call } = await ready();
    const other = find((d, r) => inBlr(r) && r.id !== "R001" && d.veg_type === "veg").id;
    expect((await call("add_to_cart", { dish_id: other })).code).toBe("DIFFERENT_RESTAURANT");
    expect((await call("add_to_cart", { dish_id: other, replace_cart: true })).data.items).toHaveLength(1);
  });

  it("cancels early and stays cancelled", async () => {
    const { call, id } = await ready();
    await call("place_order", { confirmation_id: id });
    expect((await call("cancel_order")).data.status).toBe("CANCELLED");
    expect((await call("track_order")).data.status).toBe("CANCELLED");
    expect((await call("cancel_order")).code).toBe("NOT_CANCELLABLE");
  });
});
