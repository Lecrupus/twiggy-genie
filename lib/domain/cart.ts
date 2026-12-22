import { createHash } from "node:crypto";
import type { Sql } from "../db";
import { TwiggyError } from "../errors";
import { eaterFor, getDish, getRestaurant } from "./catalog";
import { checkDish, checkEater, dishAllergens, label, normaliseAllergens, unverifiable, type Block } from "./guardrails";
import { distanceKm, travelMinutes } from "./places";
import type { Diet, Dish, Eater, Restaurant, User } from "./types";
import { rupees } from "./money";

interface CartRow { user_id: string; restaurant_id: string | null; avoid_allergens: string[]; max_total: number | null; share_code: string | null; share_expires_at: Date | null }
type ItemRow = Dish & { quantity: number; guest_id: string | null; guest_name: string | null; guest_diet: Diet | null; guest_allergens: string[] | null };

/** Creates the cart on first use and locks it, so two parallel tool calls can't interleave. */
export async function lockCart(sql: Sql, userId: string): Promise<CartRow> {
  await sql.query("INSERT INTO carts (user_id) VALUES ($1) ON CONFLICT DO NOTHING", [userId]);
  const [row] = await sql.query<CartRow>("SELECT * FROM carts WHERE user_id = $1 FOR UPDATE", [userId]);
  return row!;
}

/** Reads the cart and re-checks every line against the rules, as if it were being added now. */
export async function readCart(sql: Sql, user: User) {
  const [row] = await sql.query<CartRow>("SELECT * FROM carts WHERE user_id = $1", [user.id]);
  const rows = await sql.query<ItemRow>(
    `SELECT d.*, i.quantity, i.guest_id, g.name AS guest_name, g.diet AS guest_diet, g.allergens AS guest_allergens
     FROM cart_items i JOIN dishes d ON d.id = i.dish_id LEFT JOIN guests g ON g.id = i.guest_id
     WHERE i.user_id = $1 ORDER BY i.added_at, d.id`,
    [user.id],
  );
  const restaurant: Restaurant | null = rows.length && row?.restaurant_id ? await getRestaurant(sql, row.restaurant_id) : null;
  const owner = eaterFor(user, { avoid_allergens: row?.avoid_allergens });
  const travel = restaurant ? travelMinutes(distanceKm(restaurant, user)) : 0;

  const blocks: Block[] = [];
  const items = rows.map((r) => {
    // The rules follow whoever eats the dish: a guest's dish is checked against the guest's own profile.
    const eater: Eater = r.guest_id ? { diet: r.guest_diet!, allergens: r.guest_allergens! } : owner;
    const found = checkDish(r, restaurant!, eater, user.city);
    blocks.push(...found);
    return {
      dish_id: r.id, name: r.name, quantity: r.quantity, price: r.price, line_total: r.price * r.quantity,
      veg_type: r.veg_type, spice_level: r.spice_level, allergens: r.allergens, for_guest: r.guest_name,
      problems: found.map((b) => b.message),
    };
  });
  const total = items.reduce((sum, i) => sum + i.line_total, 0);
  const prep = Math.max(0, ...rows.map((r) => r.prep_minutes)); // the kitchen cooks dishes in parallel
  return {
    blocks, prep, travel, restaurantRow: restaurant, owner, unverified: unverifiable(owner), shareCode: row?.share_code ?? null,
    maxTotal: rows.length ? row?.max_total ?? null : null,
    view: {
      restaurant: restaurant && { id: restaurant.id, name: restaurant.name, cuisine: restaurant.cuisine, is_open: restaurant.is_open },
      items, item_count: items.reduce((n, i) => n + i.quantity, 0), total,
      eta_minutes: rows.length ? prep + travel : null,
      budget: user.budget, over_budget: user.budget !== null && total > user.budget,
      max_total: rows.length ? row?.max_total ?? null : null,
      delivery_address: user.address,
      notices: notices(rows, owner),
    },
  };
}
export type Cart = Awaited<ReturnType<typeof readCart>>;
export type CartView = Cart["view"];

function notices(rows: ItemRow[], owner: Eater): string[] {
  const out = rows
    .filter((r) => r.guest_id && checkEater(r, owner).some((b) => b.code === "ALLERGEN"))
    .map((r) => `${r.guest_name}'s ${r.name} contains ${dishAllergens(r).filter((a) => owner.allergens.includes(a)).map(label).join(", ")}, which you avoid. Keep it apart from your food.`);
  const unknown = unverifiable(owner);
  if (rows.length && unknown.length) out.push(`Menus don't label ${unknown.map(label).join(", ")}. Check with the restaurant before you order.`);
  return out;
}

/** Fingerprint of everything the user agreed to. Any change to it makes an earlier confirmation worthless. */
export function cartHash(cart: Cart, user: User): string {
  const { items, total, restaurant } = cart.view;
  const agreed = [restaurant?.id, total, user.address, items.map((i) => [i.dish_id, i.quantity, i.price, i.for_guest]).sort()];
  return createHash("sha256").update(JSON.stringify(agreed)).digest("hex");
}

export interface AddInput { dish_id: string; quantity?: number; avoid_allergens?: string[]; diet?: Diet; max_total?: number; replace_cart?: boolean }

export async function addToCart(sql: Sql, user: User, input: AddInput, guest?: { id: string } & Eater) {
  const quantity = input.quantity ?? 1;
  const { dish, restaurant } = await getDish(sql, input.dish_id);
  const row = await lockCart(sql, user.id);
  const eater = guest ?? eaterFor(user, { diet: input.diet, avoid_allergens: [...row.avoid_allergens, ...(input.avoid_allergens ?? [])] });

  const [block] = checkDish(dish, restaurant, eater, user.city);
  if (block) throw new TwiggyError(block.code, `${block.message} Nothing was added.`, "Offer the user a different dish. This rule can't be overridden.");

  let current = await readCart(sql, user);
  if (current.view.restaurant && current.view.restaurant.id !== restaurant.id) {
    if (!input.replace_cart)
      throw new TwiggyError("DIFFERENT_RESTAURANT", `The cart already has items from ${current.view.restaurant.name}. One order can come from one restaurant only.`, "Ask the user, then call again with replace_cart: true to start a new cart.");
    await clearCart(sql, user.id);
    current = await readCart(sql, user);
  }
  const cap = input.max_total ?? current.maxTotal;
  const newTotal = current.view.total + dish.price * quantity;
  if (cap !== null && newTotal > cap)
    throw new TwiggyError("OVER_LIMIT", `That would make the total ${rupees(newTotal)}, above the ${rupees(cap)} limit for this order. Nothing was added.`, "Offer something cheaper, or ask the user whether to raise the limit.");

  await sql.query("UPDATE carts SET restaurant_id = $2, avoid_allergens = $3, max_total = $4 WHERE user_id = $1", [
    user.id, restaurant.id, normaliseAllergens([...(current.view.items.length ? row.avoid_allergens : []), ...(input.avoid_allergens ?? [])]), cap,
  ]);
  const existing = await sql.query<{ quantity: number }>(
    "SELECT quantity FROM cart_items WHERE user_id = $1 AND dish_id = $2 AND guest_id IS NOT DISTINCT FROM $3::uuid", [user.id, dish.id, guest?.id ?? null],
  );
  if ((existing[0]?.quantity ?? 0) + quantity > 50) throw new TwiggyError("INVALID_INPUT", "The most you can order of one dish is 50.");
  await sql.query(
    `INSERT INTO cart_items (user_id, dish_id, guest_id, quantity) VALUES ($1, $2, $3, $4)
     ON CONFLICT (user_id, dish_id, guest_id) DO UPDATE SET quantity = cart_items.quantity + EXCLUDED.quantity`,
    [user.id, dish.id, guest?.id ?? null, quantity],
  );
  return (await readCart(sql, user)).view;
}

/** Sets an exact quantity. Zero removes the line. */
export async function setQuantity(sql: Sql, user: User, dishId: string, quantity: number, guestId: string | null = null) {
  await lockCart(sql, user.id);
  const before = await readCart(sql, user);
  const id = dishId.trim().toUpperCase();
  const params = [user.id, id, guestId];
  const [line] = await sql.query<{ quantity: number }>("SELECT quantity FROM cart_items WHERE user_id = $1 AND dish_id = $2 AND guest_id IS NOT DISTINCT FROM $3::uuid", params);
  if (!line) throw new TwiggyError("NOT_FOUND", `${dishId} isn't in the cart.`, "Call view_cart to see what is.");
  if (quantity === 0) {
    await sql.query("DELETE FROM cart_items WHERE user_id = $1 AND dish_id = $2 AND guest_id IS NOT DISTINCT FROM $3::uuid", params);
  } else {
    const price = before.view.items.find((i) => i.dish_id === id)!.price;
    const newTotal = before.view.total + (quantity - line.quantity) * price;
    if (before.maxTotal !== null && quantity > line.quantity && newTotal > before.maxTotal)
      throw new TwiggyError("OVER_LIMIT", `That would make the total ${rupees(newTotal)}, above the ${rupees(before.maxTotal)} limit for this order. Nothing was changed.`, "Ask the user whether to raise the limit or pick something cheaper.");
    await sql.query("UPDATE cart_items SET quantity = $4 WHERE user_id = $1 AND dish_id = $2 AND guest_id IS NOT DISTINCT FROM $3::uuid", [...params, quantity]);
  }
  const after = await readCart(sql, user);
  if (!after.view.items.length) await clearCart(sql, user.id);
  return after.view;
}

/** Empties the cart and ends any group link, along with the limits that were set for that order. */
export async function clearCart(sql: Sql, userId: string) {
  await sql.query("DELETE FROM cart_items WHERE user_id = $1", [userId]);
  await sql.query("DELETE FROM guests WHERE host_id = $1", [userId]);
  await sql.query("UPDATE carts SET restaurant_id = NULL, avoid_allergens = '{}', max_total = NULL, share_code = NULL, share_expires_at = NULL WHERE user_id = $1", [userId]);
}
