/**
 * The order-status simulator. Status is computed from the clock instead of being written by a background job:
 * nothing to schedule, nothing to lose on restart, and every reader sees the same answer.
 *
 * PLACED lasts 10 s and ACCEPTED until 60 s, which leaves a real minute to cancel. After that one simulated
 * minute of cooking or riding takes SIM_SECONDS_PER_MINUTE real seconds.
 */
export const STATUSES = ["PLACED", "ACCEPTED", "PREPARING", "OUT_FOR_DELIVERY", "DELIVERED", "CANCELLED"] as const;
export type OrderStatus = (typeof STATUSES)[number];

const ACCEPT_AFTER_S = 10;
const PREPARE_AFTER_S = 60;
const perMinute = () => Number(process.env.SIM_SECONDS_PER_MINUTE ?? 4);

export interface Timed { placed_at: Date; cancelled_at: Date | null; prep_minutes: number; travel_minutes: number }

export function schedule(order: Timed): { status: OrderStatus; at: Date }[] {
  const at = (seconds: number) => new Date(order.placed_at.getTime() + seconds * 1000);
  const out = PREPARE_AFTER_S + order.prep_minutes * perMinute();
  return [
    { status: "PLACED", at: at(0) },
    { status: "ACCEPTED", at: at(ACCEPT_AFTER_S) },
    { status: "PREPARING", at: at(PREPARE_AFTER_S) },
    { status: "OUT_FOR_DELIVERY", at: at(out) },
    { status: "DELIVERED", at: at(out + order.travel_minutes * perMinute()) },
  ];
}

/** Steps that have happened by `now`, oldest first. The last one is the current status. */
export function timeline(order: Timed, now = new Date()): { status: OrderStatus; at: Date }[] {
  const end = order.cancelled_at ?? now;
  const done = schedule(order).filter((step) => step.at <= end);
  if (!done.length) done.push({ status: "PLACED", at: order.placed_at }); // database clock slightly ahead of ours
  return order.cancelled_at ? [...done, { status: "CANCELLED", at: order.cancelled_at }] : done;
}

export const statusAt = (order: Timed, now = new Date()): OrderStatus => timeline(order, now).at(-1)!.status;
export const isCancellable = (status: OrderStatus) => status === "PLACED" || status === "ACCEPTED";
export const isFinal = (status: OrderStatus) => status === "DELIVERED" || status === "CANCELLED";
