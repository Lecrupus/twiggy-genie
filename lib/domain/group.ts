import { createHash, randomBytes } from "node:crypto";
import { z } from "zod";
import type { Db, Sql } from "../db";
import { TwiggyError } from "../errors";
import { addToCart, lockCart, readCart, setQuantity } from "./cart";
import { getMenu } from "./catalog";
import { normaliseAllergens, normaliseDiet } from "./guardrails";
import type { Diet, User } from "./types";

/**
 * Group orders. The host shares a link; friends join without an account and add dishes to the host's cart.
 * A friend's dish is checked against the friend's own diet and allergens, and only the host can order.
 */
const HOURS = 3;
const hash = (text: string) => createHash("sha256").update(text).digest("hex");

export async function shareCart(sql: Sql, user: User) {
  const row = await lockCart(sql, user.id);
  const cart = await readCart(sql, user);
  if (!cart.view.restaurant) throw new TwiggyError("CART_EMPTY", "Add one dish first, so your friends know which restaurant it is.");
  if (row.share_code && row.share_expires_at && row.share_expires_at > new Date()) return { code: row.share_code };
  const code = randomBytes(9).toString("base64url");
  await sql.query("UPDATE carts SET share_code = $2, share_expires_at = now() + make_interval(hours => $3) WHERE user_id = $1", [user.id, code, HOURS]);
  return { code };
}

async function hostFor(sql: Sql, code: string): Promise<User> {
  const [host] = await sql.query<User>("SELECT u.* FROM carts c JOIN users u ON u.id = c.user_id WHERE c.share_code = $1 AND c.share_expires_at > now()", [code]);
  if (!host) throw new TwiggyError("NOT_FOUND", "This group order has ended. Ask your friend for a new link.");
  return host;
}

export const joinInput = z.object({
  // The name appears in the host's cart and in tool results, so it can't carry a sentence.
  name: z.string().trim().regex(/^[\p{L}\p{M} .'-]{1,24}$/u, "Use letters only, 24 at most"),
  diet: z.string().transform((d) => normaliseDiet(d) ?? "nonveg"),
  allergens: z.array(z.string().max(40)).max(20).default([]).transform(normaliseAllergens),
});

export async function joinGroup(sql: Sql, code: string, input: z.infer<typeof joinInput>) {
  const host = await hostFor(sql, code);
  const [taken] = await sql.query("SELECT 1 FROM guests WHERE host_id = $1 AND lower(name) = lower($2)", [host.id, input.name]);
  if (taken || input.name.toLowerCase() === host.name.toLowerCase()) throw new TwiggyError("INVALID_INPUT", "Someone in this group already has that name.");
  const token = randomBytes(24).toString("base64url");
  await sql.query("INSERT INTO guests (host_id, share_code, token_hash, name, diet, allergens) VALUES ($1, $2, $3, $4, $5, $6)", [host.id, code, hash(token), input.name, input.diet, input.allergens]);
  return { guest_token: token };
}

interface Guest { id: string; name: string; diet: Diet; allergens: string[] }
async function guestFor(sql: Sql, code: string, token: string | null): Promise<Guest | null> {
  const [guest] = token ? await sql.query<Guest>("SELECT id, name, diet, allergens FROM guests WHERE share_code = $1 AND token_hash = $2", [code, hash(token)]) : [];
  return guest ?? null;
}

/** What a friend sees: first name, restaurant, menu and items. Never the host's address, budget or allergies. */
export async function groupView(db: Db, code: string, token: string | null) {
  const host = await hostFor(db, code);
  const { view } = await readCart(db, host);
  const guest = await guestFor(db, code, token);
  const menu = guest && view.restaurant ? await getMenu(db, { ...host, diet: guest.diet, allergens: guest.allergens }, view.restaurant.id) : null;
  return {
    host: host.name.split(" ")[0]!, restaurant: view.restaurant, guest: guest && { name: guest.name, diet: guest.diet, allergens: guest.allergens },
    items: view.items.map(({ dish_id, name, quantity, price, for_guest, veg_type }) => ({ dish_id, name, quantity, price, for_guest, veg_type })), total: view.total, dishes: menu?.dishes ?? [],
  };
}

export async function setGuestItem(sql: Sql, code: string, token: string | null, dishId: string, quantity: number) {
  const host = await hostFor(sql, code);
  const guest = await guestFor(sql, code, token);
  if (!guest) throw new TwiggyError("UNAUTHENTICATED", "Join the group first.");
  const cart = await readCart(sql, host);
  const mine = cart.view.items.find((i) => i.dish_id === dishId && i.for_guest === guest.name);
  if (mine) await setQuantity(sql, host, dishId, quantity, guest.id);
  else if (quantity > 0) await addToCart(sql, host, { dish_id: dishId, quantity }, guest);
}
