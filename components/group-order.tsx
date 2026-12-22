"use client";
import { useCallback, useEffect, useState, type FormEvent } from "react";
import type { groupView } from "@/lib/domain/group";
import { api } from "./api";
import { FoodMark, Logo, MinusIcon, PlusIcon } from "./icons";
import { ProfileFields, readProfile } from "./profile-fields";
import { rupees } from "@/lib/domain/money";

type View = Awaited<ReturnType<typeof groupView>>;

/** What a friend sees after opening a shared link: join with a name, then add dishes. No account needed. */
export function GroupOrder({ code, initial }: { code: string; initial: View }) {
  const [view, setView] = useState(initial);
  const [token, setToken] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [ended, setEnded] = useState(false);
  const key = `twiggy-group-${code}`;

  const load = useCallback(async (t: string | null) => {
    try { setView(await api<View>(`/api/group/${code}`, "GET", undefined, t ? { "x-guest-token": t } : {})); }
    catch (e) { if (/has ended/.test((e as Error).message)) setEnded(true); }
  }, [code]);
  useEffect(() => {
    const saved = localStorage.getItem(key);
    setToken(saved); void load(saved);
    const timer = setInterval(() => { if (!document.hidden) void load(localStorage.getItem(key)); }, 4000);
    return () => clearInterval(timer);
  }, [key, load]);

  async function join(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = e.currentTarget;
    const { diet, allergens } = readProfile(form);
    try {
      const { guest_token } = await api<{ guest_token: string }>(`/api/group/${code}`, "POST", { name: new FormData(form).get("name"), diet, allergens });
      localStorage.setItem(key, guest_token); setToken(guest_token); setError(""); await load(guest_token);
    } catch (err) { setError((err as Error).message); }
  }
  async function set(dish_id: string, quantity: number) {
    try { setView(await api<View>(`/api/group/${code}/items`, "PUT", { dish_id, quantity }, { "x-guest-token": token! })); setError(""); } catch (e) { setError((e as Error).message); }
  }

  const { guest, restaurant, items, dishes } = view;
  const host = view.host === "Guest" ? "your friend" : view.host; // the host may not have given a name
  const Host = host.charAt(0).toUpperCase() + host.slice(1);
  const mine = (id: string) => items.find((i) => i.dish_id === id && i.for_guest === guest?.name)?.quantity ?? 0;
  if (ended || !restaurant) return <main className="group"><Logo /><h1>This group order has ended</h1><p>{Host} has ordered or closed the link.</p><a className="button button-primary" href="/">Order your own food</a></main>;

  return (
    <main className="group">
      <Logo />
      <h1>{Host} is ordering from {restaurant.name}</h1>
      {!guest ? (
        <form onSubmit={join} className="group-join">
          <p>Say who you are and what you can&rsquo;t eat, then add your dishes. {Host} places the order and pays.</p>
          <label className="field">Your name<input name="name" required maxLength={24} autoComplete="given-name" /></label>
          <div className="guest-fields"><ProfileFields /></div>
          {error && <p className="form-error" role="alert">{error}</p>}
          <button className="button button-primary">Join the order</button>
        </form>
      ) : (
        <>
          <p>Hi {guest.name}. Dishes that don&rsquo;t suit you are marked and can&rsquo;t be added.</p>
          {error && <p className="form-error" role="alert">{error}</p>}
          <ul className="group-menu">
            {dishes.map((d) => (
              <li key={d.id} className={d.can_order ? "" : "blocked"}>
                <FoodMark type={d.veg_type} />
                <div><p>{d.name}</p><p className="muted">{d.can_order ? `${rupees(d.price)}, spice ${d.spice_level} of 5` : d.blocked_reasons[0]}</p></div>
                {d.can_order && (mine(d.id) ? (
                  <div className="stepper" role="group" aria-label={`Quantity of ${d.name}`}><button type="button" onClick={() => set(d.id, mine(d.id) - 1)} aria-label={`One less ${d.name}`}><MinusIcon /></button><span>{mine(d.id)}</span><button type="button" onClick={() => set(d.id, mine(d.id) + 1)} aria-label={`One more ${d.name}`}><PlusIcon /></button></div>
                ) : <button type="button" className="button button-quiet" onClick={() => set(d.id, 1)} aria-label={`Add ${d.name}`}>Add</button>)}
              </li>
            ))}
          </ul>
        </>
      )}
      <section className={guest ? "group-items group-items-sticky" : "group-items"} aria-label="Group cart">
        <h2>In the cart, {rupees(view.total)}</h2>
        <ul className="lines">{items.map((i) => <li key={i.dish_id + i.for_guest}><FoodMark type={i.veg_type} /><span>{i.quantity} {i.name}<em> for {i.for_guest ?? host}</em></span><span className="num">{rupees(i.price * i.quantity)}</span></li>)}</ul>
      </section>
    </main>
  );
}
