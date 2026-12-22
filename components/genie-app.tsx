"use client";
import { useCallback, useEffect, useRef, useState, type KeyboardEvent } from "react";
import type { CartView } from "@/lib/domain/cart";
import type { OrderView } from "@/lib/domain/orders";
import type { Suggestion } from "@/lib/domain/suggestions";
import type { User } from "@/lib/domain/types";
import type { GenieEvent } from "@/lib/genie/types";
import { api, askGenie } from "./api";
import { CartPanel } from "./cart-panel";
import { ConnectDialog, ProfileDialog } from "./dialogs";
import { Logo, MicIcon, PinIcon, PlugIcon, SendIcon, SpeakerIcon, StopIcon } from "./icons";
import { applyEvent, newTurn, Options, OrderCard, PreviewCard, restoreTurn, Trace, updateText, type Turn } from "./turn";
import { speak, useVoiceInput } from "./voice";
import { rupees } from "@/lib/domain/money";

interface Props { user: User; cart: CartView; shareCode: string | null; latestOrder: OrderView | null; suggestions: Suggestion[]; history: Parameters<typeof restoreTurn>[0][] }
const FINAL = ["DELIVERED", "CANCELLED"];

export function GenieApp(initial: Props) {
  const [user, setUser] = useState(initial.user);
  const [cart, setCart] = useState(initial.cart);
  const [shared, setShared] = useState(initial.shareCode);
  const [orders, setOrders] = useState<Record<string, OrderView>>(initial.latestOrder ? { [initial.latestOrder.order_id]: initial.latestOrder } : {});
  const [turns, setTurns] = useState<Turn[]>(() => initial.history.map(restoreTurn));
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const [dialog, setDialog] = useState<"profile" | "connect" | null>(null);
  const [cartOpen, setCartOpen] = useState(false);
  const [suggestions, setSuggestions] = useState(initial.suggestions);
  const composer = useRef<HTMLTextAreaElement>(null);
  const end = useRef<HTMLDivElement>(null);
  const cartBar = useRef<HTMLButtonElement>(null);

  // Only the last message can still be acted on: the server accepts a yes for the latest preview only.
  const lastReply = turns.findLast((t) => t.role !== "update");
  const active = !busy && lastReply?.role === "assistant" ? lastReply : null;
  const waiting = active?.preview && active.preview.total === cart.total && active.preview.item_count === cart.item_count ? active.preview : null;

  const hasItems = cart.item_count > 0;

  const send = useCallback(async (message: string, options: { confirmationId?: string; aloud?: boolean } = {}) => {
    const text = message.trim();
    if (!text) return;
    const reply = newTurn("assistant");
    setTurns((all) => [...all, newTurn("user", text), reply]);
    setDraft(""); setBusy(true); setCartOpen(false);
    let spoken = "";
    const update = (change: (t: Turn) => Turn) => setTurns((all) => all.map((t) => (t.key === reply.key ? change(t) : t)));
    const onEvent = (e: GenieEvent) => {
      if (e.type === "text") spoken += e.delta;
      if (e.type === "cart") setCart(e.cart);
      if (e.type === "order") setOrders((all) => ({ ...all, [e.order.order_id]: e.order }));
      update((t) => applyEvent(t, e));
    };
    try {
      await askGenie({ message: text, confirmation_id: options.confirmationId }, onEvent);
      if (options.aloud) speak(spoken);
    } catch (error) { update((t) => ({ ...t, failed: (error as Error).message })); }
    // The stream says what changed, the server says what is true.
    await api<CartView>("/api/cart").then((c) => { setCart(c); if (!c.items.length) setShared(null); }, () => {});
    setBusy(false);
  }, []);

  const voice = useVoiceInput(setDraft, (heard) => void send(heard, { aloud: true }));

  useEffect(() => { void api<Suggestion[]>("/api/suggestions").then(setSuggestions, () => {}); }, [user]);
  const arrived = useRef(false); // an old conversation opens at its end, only new messages scroll
  useEffect(() => {
    end.current?.scrollIntoView({ block: "end", behavior: arrived.current && !matchMedia("(prefers-reduced-motion: reduce)").matches ? "smooth" : "instant" });
    arrived.current = true;
  }, [turns, hasItems]); // the cart bar takes space when it appears

  // Live tracking: one event stream per order that is still moving. Each new status is posted into the chat.
  const moving = Object.values(orders).filter((o) => !FINAL.includes(o.status)).map((o) => o.order_id).join();
  useEffect(() => {
    if (!moving) return;
    const sources = moving.split(",").map((id) => {
      const source = new EventSource(`/api/orders/${id}/events`);
      source.onmessage = ({ data }) => {
        const { order } = JSON.parse(data) as { order: OrderView };
        setOrders((all) => ({ ...all, [id]: order }));
        const key = `${id}-${order.status}`;
        if (order.status !== "PLACED") setTurns((all) => (all.some((t) => t.key === key) ? all : [...all, { ...newTurn("update", updateText(order), key), orderId: id }]));
        if (FINAL.includes(order.status)) source.close();
      };
      return source;
    });
    return () => sources.forEach((s) => s.close());
  }, [moving]);

  // Friends add dishes from their own browsers, so an open group cart is refreshed while it is on screen.
  useEffect(() => {
    if (!shared) return;
    const timer = setInterval(() => { if (!document.hidden && !busy) void api<CartView>("/api/cart").then(setCart, () => {}); }, 4000);
    return () => clearInterval(timer);
  }, [shared, busy]);

  // On a phone the cart is a sheet over the chat: Escape closes it and focus goes back to where it was.
  const closeCart = useCallback(() => { setCartOpen(false); cartBar.current?.focus(); }, []);
  useEffect(() => {
    if (!cartOpen) return;
    const onEscape = (e: globalThis.KeyboardEvent) => { if (e.key === "Escape") closeCart(); };
    addEventListener("keydown", onEscape);
    return () => removeEventListener("keydown", onEscape);
  }, [cartOpen, closeCart]);

  async function newChat() { await api("/api/genie", "DELETE"); setTurns([]); composer.current?.focus(); }
  async function logOut() { await api("/api/auth/logout", "POST"); location.assign("/"); }
  const onKey = (e: KeyboardEvent) => { if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); if (!busy) void send(draft); } };
  const confirm = (id: string) => void send("Yes, place the order", { confirmationId: id });
  const order = () => (waiting ? confirm(waiting.confirmation_id) : void send("Review my order"));

  return (
    <div className="app">
      <a className="skip" href="#message">Skip to the message box</a>
      <header className="topbar">
        <Logo />
        <button type="button" className="address" aria-label={`Delivering to ${user.address}. Change your profile`} onClick={() => setDialog("profile")}><PinIcon /><span>{user.address}</span></button>
        <nav aria-label="Account">
          <button type="button" className="button button-quiet" aria-label="Connect an assistant" onClick={() => setDialog("connect")}><PlugIcon /><span>Connect an assistant</span></button>
          {turns.length > 0 && <button type="button" className="button button-quiet" disabled={busy} onClick={newChat}>New chat</button>}
          <button type="button" className="button button-quiet log-out" onClick={logOut}>Log out</button>
        </nav>
      </header>

      <main className="chat">
        <noscript><p className="form-error">Chatting with Genie needs JavaScript. Without it you can still order from any assistant that speaks MCP.</p></noscript>
        <div className="messages">
          {turns.length === 0 && (
            <section className="opening">
              <h1>What are you in the mood for{user.name === "Guest" ? "" : `, ${user.name.split(" ")[0]}`}?</h1>
              <p>{describeProfile(user)} <button type="button" className="link" onClick={() => setDialog("profile")}>Change</button></p>
              <ul className="suggestions">
                {suggestions.map((s) => <li key={s.message}><button type="button" onClick={() => void send(s.message)}><span>{s.reason}</span>{s.message}</button></li>)}
              </ul>
            </section>
          )}
          <div role="log" aria-live="polite" aria-busy={busy}>
            {turns.map((t) => t.role === "user" ? <p key={t.key} className="bubble">{t.text}</p>
              : t.role === "update" ? <p key={t.key} className="update">{t.text}</p>
              : (
                <article key={t.key} className="reply">
                  <Trace steps={t.steps} done={t.done} latest={lastReply === t} />
                  {t.text && (
                    <div className="reply-line">
                      <p className="reply-text">{t.text.trim()}</p>
                      {active === t && voice.supported && <button type="button" className="icon-button read-aloud" onClick={() => speak(t.text)} aria-label="Read this reply aloud"><SpeakerIcon /></button>}
                    </div>
                  )}
                  {!t.text && !t.failed && busy && !t.steps.length && <p className="thinking">Reading your message</p>}
                  {t.failed && <p className="form-error" role="alert">{t.failed} <button type="button" className="link" onClick={() => void send(turns[turns.indexOf(t) - 1]!.text)}>Send again</button></p>}
                  {t.options && <Options options={t.options} active={active === t} onPick={(i) => void send(`Option ${i + 1}: ${t.options![i]!.name}`)} />}
                  {t.preview && <PreviewCard preview={t.preview} again={t.again} state={followedByOrder(turns, t) ? "ordered" : lastReply !== t ? "old" : busy || waiting ? "active" : "changed"} onConfirm={() => confirm(t.preview!.confirmation_id)} onReview={() => void send("Review my order")} onChange={() => composer.current?.focus()} />}
                  {t.orderId && orders[t.orderId] && <OrderCard order={orders[t.orderId]!} onCancel={() => void send("Cancel my order")} />}
                </article>
              ))}
          </div>
          <div ref={end} />
        </div>

        <form className="composer" onSubmit={(e) => { e.preventDefault(); if (!busy) void send(draft); }}>
          {voice.problem && <p className="hint" role="alert">{voice.problem}</p>}
          <div className="composer-box">
            <textarea id="message" ref={composer} rows={1} value={draft} maxLength={500} onChange={(e) => setDraft(e.target.value)} onKeyDown={onKey} aria-label="Message Genie" placeholder={voice.listening ? "Listening" : "What do you feel like?"} />
            {voice.supported && <button type="button" className={`icon-button ${voice.listening ? "listening" : ""}`} onClick={voice.toggle} disabled={busy} aria-label={voice.listening ? "Stop listening" : "Speak your order"} aria-pressed={voice.listening}>{voice.listening ? <StopIcon /> : <MicIcon />}</button>}
            <button className="icon-button send" disabled={busy || !draft.trim()} aria-label="Send"><SendIcon /></button>
          </div>
          {hasItems && <button type="button" ref={cartBar} className="cart-bar" aria-expanded={cartOpen} onClick={() => setCartOpen(true)}><span>{cart.item_count} {cart.item_count === 1 ? "item" : "items"}, {rupees(cart.total)}</span><strong>View cart</strong></button>}
        </form>
      </main>

      {cartOpen && <button type="button" className="scrim" tabIndex={-1} aria-label="Close cart" onClick={closeCart} />}
      <CartPanel cart={cart} busy={busy} open={cartOpen} confirmable={Boolean(waiting)} onClose={closeCart} onCart={setCart} onOrder={order} shared={shared} onShared={setShared} />
      {dialog === "profile" && <ProfileDialog user={user} onLogOut={logOut} onClose={() => setDialog(null)} onSaved={(u) => { setUser(u); void api<CartView>("/api/cart").then(setCart); }} />}
      {dialog === "connect" && <ConnectDialog onClose={() => setDialog(null)} />}
    </div>
  );
}

const followedByOrder = (turns: Turn[], t: Turn) => { const next = turns.slice(turns.indexOf(t) + 1).find((x) => x.role === "assistant"); return Boolean(next?.steps.some((s) => s.name === "place_order" && s.end?.ok) && next.orderId); };

function describeProfile(user: User) {
  const diet = { veg: "Vegetarian", jain: "Jain", eggetarian: "Eggetarian", nonveg: "No diet limits" }[user.diet];
  const avoid = user.allergens.length ? `never ${user.allergens.map((a) => a.replace("_", " ")).join(", ")}` : "no allergies";
  return `${diet}, ${avoid}${user.budget ? `, usually up to ${rupees(user.budget)}` : ""}.`;
}
