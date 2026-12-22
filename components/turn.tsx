"use client";
import type { OrderView } from "@/lib/domain/orders";
import type { GenieEvent, Option, Preview } from "@/lib/genie/types";
import { CheckIcon, FoodMark, RefusedIcon } from "./icons";
import { rupees } from "@/lib/domain/money";

type ToolStart = Extract<GenieEvent, { type: "tool_start" }>;
type ToolEnd = Extract<GenieEvent, { type: "tool_end" }>;
export type Step = ToolStart & { end?: ToolEnd };

/** Everything one assistant message shows, built up from events while they stream in. */
export interface Turn {
  key: string; role: "user" | "assistant" | "update"; text: string; steps: Step[]; options?: Option[]; preview?: Preview; again: string[]; orderId?: string;
  done?: Extract<GenieEvent, { type: "done" }>; failed?: string;
}
export const newTurn = (role: Turn["role"], text = "", key: string = crypto.randomUUID()): Turn => ({ key, role, text, steps: [], again: [] });

export function applyEvent(turn: Turn, e: GenieEvent): Turn {
  switch (e.type) {
    case "text": return { ...turn, text: turn.text + e.delta };
    case "tool_start": return { ...turn, steps: [...turn.steps, e] };
    case "tool_end": return { ...turn, steps: turn.steps.map((s) => (s.id === e.id ? { ...s, end: e } : s)) };
    case "options": return { ...turn, options: e.options };
    case "preview": return { ...turn, preview: e.preview, again: e.again };
    case "order": return { ...turn, orderId: e.order.order_id };
    case "error": return { ...turn, failed: e.message };
    case "done": return { ...turn, done: e };
    default: return turn;
  }
}

/** Rebuilds a turn from what the server stored. */
export function restoreTurn(row: { id: number; role: "user" | "assistant"; content: string; meta: { events?: GenieEvent[]; args?: Record<string, Record<string, unknown>> } }): Turn {
  let turn = newTurn(row.role, row.content, `m${row.id}`);
  for (const e of row.meta.events ?? []) {
    if (e.type === "tool_end") turn = applyEvent(turn, { type: "tool_start", id: e.id, name: e.name, args: row.meta.args?.[e.id] ?? {} });
    turn = applyEvent(turn, e);
  }
  return turn;
}

// ---- tool trace ------------------------------------------------------------------

const VERBS: Record<string, string> = {
  search_restaurants: "Searched restaurants", get_menu: "Read the menu", add_to_cart: "Added to cart", update_cart: "Changed the cart", view_cart: "Checked the cart",
  preview_order: "Previewed the order", place_order: "Placed the order", track_order: "Checked the order", cancel_order: "Cancelled the order", get_order_history: "Looked at past orders",
};
const HIDE = new Set(["limit", "confirmation_id", "restaurant_id", "dish_id", "order_id", "only_orderable", "replace_cart"]);
const describeArg = ([key, value]: [string, unknown]) => {
  const v = Array.isArray(value) ? value.map((x) => String(x).replace("_", " ")).join(", ") : String(value);
  return ({ query: `"${v}"`, cuisine: v, diet: v, avoid_allergens: `no ${v}`, max_price: `up to ${rupees(Number(v))}`, max_total: `limit ${rupees(Number(v))}`, max_eta_minutes: `within ${v} min`, min_spice: `spice ${v}+`, max_spice: `spice up to ${v}`, quantity: `× ${v}`, min_rating: `rated ${v}+` } as Record<string, string>)[key] ?? `${key} ${v}`;
};

/** Every MCP call, live. Once the conversation has moved on it folds into its one-line total. */
export function Trace({ steps, done, latest }: { steps: Step[]; done?: Turn["done"]; latest: boolean }) {
  if (!steps.length) return null;
  const total = done && `${steps.length} MCP ${steps.length === 1 ? "call" : "calls"}, ${(done.ms / 1000).toFixed(done.ms < 1000 ? 2 : 1)} s, ${done.engine === "llm" ? done.model : "rule-based planner"}`;
  return (
    <details className="trace" key={String(latest)} open={latest}>
      <summary>{total ?? "Working"}</summary>
      <ol>
        {steps.map((s) => {
          const state = !s.end ? "running" : s.end.ok ? "ok" : "refused";
          const args = Object.entries(s.args).filter(([k]) => !HIDE.has(k)).map(describeArg).join(", ");
          return (
            <li key={s.id} className={`step step-${state}`}>
              <span className="step-icon">{state === "running" ? <span className="pulse" /> : state === "ok" ? <CheckIcon /> : <RefusedIcon />}</span>
              <details>
                <summary>
                  <span><span className="step-verb">{state === "refused" ? "Refused: " : ""}{s.end?.summary.startsWith("Not ordered yet") ? "Held the order" : VERBS[s.name] ?? s.name}</span>{args && ` ${args}`}{s.end && <span className="step-result"> {s.end.summary}</span>}</span>
                  {s.end && <span className="step-ms">{s.end.ms} ms</span>}
                </summary>
                <pre>{`${s.name}(${JSON.stringify(s.args, null, 2)})`}{s.end?.result ? `\n\n${JSON.stringify(s.end.result, null, 2).slice(0, 6000)}` : ""}</pre>
              </details>
            </li>
          );
        })}
      </ol>
    </details>
  );
}

// ---- cards -----------------------------------------------------------------------

export function Options({ options, active, onPick }: { options: Option[]; active: boolean; onPick: (index: number) => void }) {
  return (
    <ul className="options">
      {options.map((o, i) => (
        <li key={o.dish_id}>
          <button type="button" disabled={!active} onClick={() => onPick(i)}>
            <span className="option-name"><FoodMark type={o.veg_type} /> {o.name}</span>
            <span className="option-meta">{o.restaurant}, {o.eta_minutes} min, spice {o.spice_level} of 5</span>
            <span className="option-price">{rupees(o.price)}</span>
          </button>
        </li>
      ))}
    </ul>
  );
}

export function PreviewCard({ preview, again, state, onConfirm, onReview, onChange }: { preview: Preview; again: string[]; state: "active" | "changed" | "ordered" | "old"; onConfirm: () => void; onReview: () => void; onChange: () => void }) {
  return (
    <section className={`card preview preview-${state}`} aria-label="Order preview">
      <header><h3>{preview.restaurant?.name}</h3><p>{preview.delivery_address}, about {preview.eta_minutes} min</p></header>
      <ul className="lines">
        {preview.items.map((i) => (
          <li key={`${i.dish_id}${i.for_guest}`}><FoodMark type={i.veg_type} /><span>{i.quantity} {i.name}{i.for_guest && <em> for {i.for_guest}</em>}</span><span className="num">{rupees(i.line_total)}</span></li>
        ))}
        <li className="total"><span /><span>Total, taxes included</span><span className="num">{rupees(preview.total)}</span></li>
      </ul>
      {[...again, ...preview.notices].map((n) => <p key={n} className="notice">{n}</p>)}
      {state === "active" ? (
        <div className="card-actions">
          <button type="button" className="button button-primary" onClick={onConfirm}>{again.length ? `Yes, still order for ${rupees(preview.total)}` : `Place order, ${rupees(preview.total)}`}</button>
          <button type="button" className="button button-quiet" onClick={onChange}>Change something</button>
        </div>
      ) : state === "changed" ? (
        <><p className="card-state">Your cart has changed since this preview.</p><div className="card-actions"><button type="button" className="button button-primary" onClick={onReview}>Review order again</button></div></>
      ) : <p className="card-state">{state === "ordered" ? "Ordered" : "Not ordered. Replaced by a later message."}</p>}
    </section>
  );
}

const PHASES = ["PLACED", "ACCEPTED", "PREPARING", "OUT_FOR_DELIVERY", "DELIVERED"] as const;
const PHASE_NAMES: Record<OrderView["status"], string> = { PLACED: "Placed", ACCEPTED: "Accepted", PREPARING: "Cooking", OUT_FOR_DELIVERY: "On its way", DELIVERED: "Delivered", CANCELLED: "Cancelled" };
export const updateText = (o: OrderView) => ({
  PLACED: `Waiting for ${o.restaurant.name} to accept.`, ACCEPTED: `${o.restaurant.name} accepted your order. You can still cancel.`, PREPARING: `${o.restaurant.name} is cooking.`,
  OUT_FOR_DELIVERY: "Your food is on its way.", DELIVERED: "Delivered. Enjoy your meal!", CANCELLED: "The order was cancelled.",
})[o.status];

export function OrderCard({ order, onCancel }: { order: OrderView; onCancel: () => void }) {
  const at = PHASES.indexOf(order.status as (typeof PHASES)[number]);
  return (
    <section className="card order" aria-label={`Order ${order.order_id}`}>
      <header><h3>{PHASE_NAMES[order.status]}</h3><p>{order.restaurant.name}, {order.order_id}</p></header>
      {order.status !== "CANCELLED" && (
        <ol className="phases">
          {PHASES.map((p, i) => <li key={p} className={i < at ? "past" : i === at ? "now" : ""} aria-current={i === at ? "step" : undefined}><span>{PHASE_NAMES[p]}</span></li>)}
        </ol>
      )}
      <ul className="lines">{order.items.map((i) => <li key={i.dish_id + i.quantity}><span /><span>{i.quantity} {i.name}</span><span className="num">{rupees(i.price * i.quantity)}</span></li>)}</ul>
      {order.can_cancel && <div className="card-actions"><button type="button" className="button button-quiet" onClick={onCancel}>Cancel order</button></div>}
    </section>
  );
}
