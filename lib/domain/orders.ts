import { randomBytes } from "node:crypto";
import type { Sql } from "../db";
import { TwiggyError } from "../errors";
import { cartHash, clearCart, lockCart, readCart, type Cart } from "./cart";
import { secondConfirmationReasons } from "./guardrails";
import { isCancellable, schedule, statusAt, timeline, type Timed } from "./lifecycle";
import type { User } from "./types";
import { rupees } from "./money";

const TTL_MINUTES = 10;

interface OrderRow extends Timed { id: string; user_id: string; restaurant_id: string; restaurant_name: string; total: number; address: string }

function assertOrderable(cart: Cart) {
  if (!cart.view.items.length) throw new TwiggyError("CART_EMPTY", "The cart is empty.", "Add a dish with add_to_cart first.");
  const [block] = cart.blocks;
  if (block) throw new TwiggyError(block.code, block.message, "Remove that item with update_cart, then preview again.");
  if (cart.maxTotal !== null && cart.view.total > cart.maxTotal)
    throw new TwiggyError("OVER_LIMIT", `The total of ${rupees(cart.view.total)} is above the ${rupees(cart.maxTotal)} limit for this order.`, "Remove something first.");
}

async function issueConfirmation(sql: Sql, user: User, cart: Cart, step: 1 | 2) {
  const id = `cnf_${randomBytes(18).toString("base64url")}`;
  const [row] = await sql.query<{ expires_at: Date }>(
    `INSERT INTO confirmations (id, user_id, step, cart_hash, total, expires_at)
     VALUES ($1, $2, $3, $4, $5, now() + make_interval(mins => $6)) RETURNING expires_at`,
    [id, user.id, step, cartHash(cart, user), cart.view.total, TTL_MINUTES],
  );
  return { id, expires_at: row!.expires_at.toISOString() };
}

export async function previewOrder(sql: Sql, user: User) {
  await lockCart(sql, user.id);
  const cart = await readCart(sql, user);
  assertOrderable(cart);
  const reasons = secondConfirmationReasons(cart.view.total, user.budget, cart.unverified);
  const confirmation = await issueConfirmation(sql, user, cart, 1);
  return {
    confirmation_id: confirmation.id, expires_at: confirmation.expires_at, ...cart.view,
    needs_second_confirmation: reasons.length > 0, second_confirmation_reasons: reasons,
    next_step: "Show this preview to the user and wait for their explicit yes. Only then call place_order with confirmation_id.",
  };
}

/**
 * Turns a confirmation into an order, or refuses. The id lives here, in code, because a prompt can be talked
 * out of asking; a missing database row can't.
 */
export async function placeOrder(sql: Sql, user: User, confirmationId: string) {
  await lockCart(sql, user.id); // serialises concurrent calls for the same user
  const [c] = await sql.query<{ step: 1 | 2; cart_hash: string; used_at: Date | null; expired: boolean }>(
    "SELECT step, cart_hash, used_at, expires_at <= now() AS expired FROM confirmations WHERE id = $1 AND user_id = $2", [confirmationId, user.id],
  );
  const again = "Call preview_order again and ask the user to confirm.";
  if (!c) throw new TwiggyError("CONFIRMATION_INVALID", "That confirmation id isn't valid. No order was placed.", again);
  if (c.used_at) throw new TwiggyError("CONFIRMATION_USED", "That confirmation id was already used. No new order was placed.", again);
  if (c.expired) throw new TwiggyError("CONFIRMATION_EXPIRED", `Confirmations expire after ${TTL_MINUTES} minutes. No order was placed.`, again);

  const cart = await readCart(sql, user);
  assertOrderable(cart); // the restaurant may have closed, or the profile changed, since the preview
  if (cartHash(cart, user) !== c.cart_hash) throw new TwiggyError("CART_CHANGED", "The cart or address changed after the preview. No order was placed.", again);
  await sql.query("UPDATE confirmations SET used_at = now() WHERE id = $1", [confirmationId]);

  const reasons = secondConfirmationReasons(cart.view.total, user.budget, cart.unverified);
  if (reasons.length && c.step === 1) {
    const second = await issueConfirmation(sql, user, cart, 2);
    return {
      placed: false, order_id: null, status: null, total: cart.view.total, eta_minutes: cart.view.eta_minutes,
      second_confirmation_id: second.id, second_confirmation_reasons: reasons,
      message: `Not ordered yet. ${reasons.join(" ")} Ask the user to confirm once more, then call place_order with second_confirmation_id.`,
    };
  }

  const id = `ORD-${randomBytes(4).toString("hex").toUpperCase()}`;
  await sql.query(
    `INSERT INTO orders (id, user_id, restaurant_id, confirmation_id, total, address, prep_minutes, travel_minutes)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
    [id, user.id, cart.restaurantRow!.id, confirmationId, cart.view.total, user.address, cart.prep, cart.travel],
  );
  for (const i of cart.view.items)
    await sql.query("INSERT INTO order_items VALUES ($1, $2, $3, $4, $5, $6)", [id, i.dish_id, i.name, i.price, i.quantity, i.for_guest]);
  await clearCart(sql, user.id);
  return {
    placed: true, order_id: id, status: "PLACED" as const, total: cart.view.total, eta_minutes: cart.view.eta_minutes,
    second_confirmation_id: null, second_confirmation_reasons: [],
    message: `Order ${id} placed with ${cart.restaurantRow!.name}. ${rupees(cart.view.total)}, arriving in about ${cart.view.eta_minutes} minutes.`,
  };
}

async function loadOrder(sql: Sql, user: User, orderId?: string): Promise<OrderRow> {
  const [row] = await sql.query<OrderRow>(
    `SELECT o.*, r.name AS restaurant_name FROM orders o JOIN restaurants r ON r.id = o.restaurant_id
     WHERE o.user_id = $1 AND ($2::text IS NULL OR o.id = $2) ORDER BY o.placed_at DESC LIMIT 1`,
    [user.id, orderId?.trim().toUpperCase() ?? null],
  );
  // The same answer for "doesn't exist" and "belongs to someone else", so ids can't be probed.
  if (!row) throw new TwiggyError("NOT_FOUND", orderId ? `You have no order ${orderId}.` : "You have no orders yet.");
  return row;
}

async function describe(sql: Sql, o: OrderRow) {
  const items = await sql.query<{ dish_id: string; name: string; price: number; quantity: number }>(
    "SELECT dish_id, name, price, quantity FROM order_items WHERE order_id = $1 ORDER BY name", [o.id],
  );
  const status = statusAt(o);
  const delivery = schedule(o).at(-1)!.at;
  return {
    order_id: o.id, status, restaurant: { id: o.restaurant_id, name: o.restaurant_name }, items, total: o.total,
    delivery_address: o.address, eta_minutes: o.prep_minutes + o.travel_minutes, placed_at: o.placed_at.toISOString(),
    timeline: timeline(o).map((t) => ({ status: t.status, at: t.at.toISOString() })),
    can_cancel: isCancellable(status), simulated_delivery_at: status === "CANCELLED" ? null : delivery.toISOString(),
  };
}
export type OrderView = Awaited<ReturnType<typeof describe>>;

export const trackOrder = async (sql: Sql, user: User, orderId?: string) => describe(sql, await loadOrder(sql, user, orderId));

export async function cancelOrder(sql: Sql, user: User, orderId?: string) {
  const order = await loadOrder(sql, user, orderId);
  const status = statusAt(order);
  if (!isCancellable(status))
    throw new TwiggyError("NOT_CANCELLABLE", `Order ${order.id} is ${status.replaceAll("_", " ").toLowerCase()} and can't be cancelled.`, "Orders can be cancelled until the kitchen starts preparing them.");
  const [row] = await sql.query<{ cancelled_at: Date }>("UPDATE orders SET cancelled_at = now() WHERE id = $1 AND cancelled_at IS NULL RETURNING cancelled_at", [order.id]);
  return describe(sql, { ...order, cancelled_at: row?.cancelled_at ?? new Date() });
}

/** Recent orders plus the dish the user orders most, which is what "my usual" means. */
export async function orderHistory(sql: Sql, user: User, limit = 5) {
  const rows = await sql.query<OrderRow>(
    `SELECT o.*, r.name AS restaurant_name FROM orders o JOIN restaurants r ON r.id = o.restaurant_id
     WHERE o.user_id = $1 ORDER BY o.placed_at DESC LIMIT $2`, [user.id, limit],
  );
  const usual = await sql.query<{ dish_id: string; name: string; restaurant_id: string; restaurant_name: string; times: number; quantity: number }>(
    `SELECT i.dish_id, i.name, o.restaurant_id, r.name AS restaurant_name, count(DISTINCT o.id)::int AS times,
            mode() WITHIN GROUP (ORDER BY i.quantity)::int AS quantity
     FROM order_items i JOIN orders o ON o.id = i.order_id JOIN restaurants r ON r.id = o.restaurant_id
     WHERE o.user_id = $1 AND o.cancelled_at IS NULL AND i.for_name IS NULL
     GROUP BY i.dish_id, i.name, o.restaurant_id, r.name ORDER BY times DESC, max(o.placed_at) DESC LIMIT 3`, [user.id],
  );
  const orders: OrderView[] = [];
  for (const row of rows) orders.push(await describe(sql, row));
  return { orders, usual };
}
