"use client";
import { useEffect, useRef, useState } from "react";
import type { CartView } from "@/lib/domain/cart";
import { api } from "./api";
import { CloseIcon, FoodMark, MinusIcon, PeopleIcon, PlusIcon } from "./icons";
import { rupees } from "@/lib/domain/money";

interface Props { cart: CartView; busy: boolean; open: boolean; confirmable: boolean; onClose: () => void; onCart: (cart: CartView) => void; onOrder: () => void; shared: string | null; onShared: (code: string | null) => void }

/** The live cart. It changes when Genie, the user or a friend in a group order changes it. */
export function CartPanel({ cart, busy, open, confirmable, onClose, onCart, onOrder, shared, onShared }: Props) {
  const [error, setError] = useState("");
  const [copied, setCopied] = useState(false);
  const close = useRef<HTMLButtonElement>(null);
  useEffect(() => { if (open) close.current?.focus(); }, [open]);
  const [origin, setOrigin] = useState(""); // unknown while the server renders
  useEffect(() => setOrigin(location.origin), []);
  const link = shared && `${origin}/g/${shared}`;

  async function run(work: () => Promise<unknown>) {
    setError("");
    try { await work(); } catch (e) { setError((e as Error).message); }
  }
  const change = (dish_id: string, quantity: number, guest: string | null) => run(async () => {
    const next = await api<CartView>("/api/cart/items", "PATCH", { dish_id, quantity, guest });
    onCart(next);
    if (!next.items.length) onShared(null);
  });
  const share = () => run(async () => onShared((await api<{ code: string }>("/api/group", "POST")).code));
  const copy = () => run(async () => { await navigator.clipboard.writeText(link!); setCopied(true); setTimeout(() => setCopied(false), 2000); });

  return (
    <aside className={`cart ${open ? "cart-open" : ""}`} aria-label="Cart">
      <Veins />
      <header className="cart-head">
        <h2>{cart.restaurant?.name ?? "Your cart"}</h2>
        {cart.restaurant && <p>{cart.restaurant.cuisine}, about {cart.eta_minutes} min</p>}
        <button type="button" ref={close} className="icon-button cart-close" onClick={onClose} aria-label="Close cart"><CloseIcon /></button>
      </header>

      {cart.items.length === 0 ? (
        <p className="cart-empty">Dishes you ask for land here. You can change quantities by hand, or tell Genie &ldquo;make it two&rdquo;.</p>
      ) : (
        <>
          <ul className="cart-items">
            {cart.items.map((i) => (
              <li key={`${i.dish_id}${i.for_guest}`}>
                <FoodMark type={i.veg_type} />
                <div className="cart-name"><p>{i.name}</p><p className="cart-sub">{rupees(i.price)}{i.for_guest && `, for ${i.for_guest}`}</p></div>
                <div className="stepper" role="group" aria-label={`Quantity of ${i.name}`}>
                  <button type="button" disabled={busy} onClick={() => change(i.dish_id, i.quantity - 1, i.for_guest)} aria-label={i.quantity === 1 ? `Remove ${i.name}` : `One less ${i.name}`}><MinusIcon /></button>
                  <span aria-live="polite">{i.quantity}</span>
                  <button type="button" disabled={busy} onClick={() => change(i.dish_id, i.quantity + 1, i.for_guest)} aria-label={`One more ${i.name}`}><PlusIcon /></button>
                </div>
              </li>
            ))}
          </ul>
          {[...cart.notices, ...cart.items.flatMap((i) => i.problems)].map((n) => <p key={n} className="cart-notice">{n}</p>)}
          <div className="cart-foot">
            {error && <p className="cart-notice" role="alert">{error}</p>}
            <p className="cart-total"><span>Total</span><strong>{rupees(cart.total)}</strong></p>
            {cart.budget !== null && <p className="cart-sub">{cart.over_budget ? `${rupees(cart.total - cart.budget)} over your usual ${rupees(cart.budget)}` : `${rupees(cart.budget - cart.total)} left of your usual ${rupees(cart.budget)}`}</p>}
            <button type="button" className="button button-primary" disabled={busy} onClick={onOrder}>{confirmable ? `Place order, ${rupees(cart.total)}` : "Review order"}</button>
            {link ? (
              <div className="share"><p>Friends can add their own dishes for the next 3 hours:</p><button type="button" className="share-link" onClick={copy}><span>{link.replace(/^https?:\/\//, "")}</span><strong>{copied ? "Copied" : "Copy link"}</strong></button></div>
            ) : <button type="button" className="button button-leaf" disabled={busy} onClick={share}><PeopleIcon /> Order with friends</button>}
          </div>
        </>
      )}
    </aside>
  );
}

/** The leaf itself: a midrib down the right edge with side veins running off it. */
const Veins = () => (
  <svg className="veins" viewBox="0 0 380 900" preserveAspectRatio="xMaxYMin slice" aria-hidden="true">
    <path d="M352 0C346 300 350 600 340 900" strokeWidth="5" />
    {Array.from({ length: 34 }, (_, i) => <path key={i} d={`M${351 - i * 0.3} ${i * 30 - 60}C${250} ${i * 30 - 40} ${110} ${i * 30 - 5} -10 ${i * 30 + 62}`} strokeWidth="1" />)}
  </svg>
);
