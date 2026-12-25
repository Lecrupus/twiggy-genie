"use client";
import { useState, type FormEvent } from "react";
import { api } from "./api";
import { FoodMark, Logo } from "./icons";
import { ProfileFields, readProfile } from "./profile-fields";

type Mode = "guest" | "signup" | "login";
const TABS: [Mode, string][] = [["guest", "Try it now"], ["signup", "Sign up"], ["login", "Log in"]];

export function Welcome({ modelCompany }: { modelCompany: string | null }) {
  const [mode, setMode] = useState<Mode>("guest");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const text = (name: string) => String(new FormData(form).get(name) ?? "");
    setBusy(true); setError("");
    try {
      if (mode === "login") await api("/api/auth/login", "POST", { email: text("email"), password: text("password") });
      else if (mode === "guest") await api("/api/auth/guest", "POST", readProfile(form));
      else await api("/api/auth/signup", "POST", { ...readProfile(form), name: text("name"), email: text("email"), password: text("password") });
      location.assign("/");
    } catch (e) { setError((e as Error).message); setBusy(false); }
  }

  return (
    <main className="welcome">
      <section className="pitch">
        <Logo />
        <h1>Say what you want to eat. Genie orders it right.</h1>
        <p>Tell it your diet and allergies once. Every dish is checked against them, and nothing is ordered until you say yes.</p>
        <a className="button button-primary pitch-start" href="#start">Start ordering</a>
        <figure className="sample" aria-label="Example conversation">
          <p className="bubble">something spicy under ₹300 in 30 minutes, no peanuts</p>
          <div className="sample-reply">
            <p>Mysore Masala Dosa from Sweet Corner 85, spice 4 of 5, in about 20 minutes. Shall I place the order?</p>
            <p className="sample-line"><FoodMark type="veg" /> 1 Mysore Masala Dosa <span>₹272</span></p>
          </div>
          <p className="bubble">haan, kar do</p>
        </figure>
        <p className="pitch-foot">Also works inside Claude, Cursor and any other assistant that speaks MCP.</p>
      </section>

      <section className="entry" id="start" aria-label="Start">
        <div className="tabs" role="group" aria-label="How to start">
          {TABS.map(([key, name]) => <button key={key} type="button" aria-pressed={mode === key} onClick={() => { setMode(key); setError(""); }}>{name}</button>)}
        </div>
        <form method="post" action={`/api/auth/${mode}`} onSubmit={submit} className="entry-form">
          {mode === "signup" && <label className="field">Your name<input name="name" autoComplete="name" required maxLength={60} /></label>}
          {mode !== "guest" && (
            <div className="field-row field-row-2">
              <label className="field">Email<input name="email" type="email" autoComplete="email" required /></label>
              <label className="field">Password<input name="password" type="password" autoComplete={mode === "login" ? "current-password" : "new-password"} minLength={mode === "login" ? 1 : 8} required /></label>
            </div>
          )}
          {mode !== "login" && <ProfileFields />}
          {error && <p className="form-error" role="alert">{error}</p>}
          <button className="button button-primary" disabled={busy}>{busy ? "One moment" : mode === "login" ? "Log in" : mode === "guest" ? "Start ordering" : "Create account"}</button>
          {mode === "guest" && <p className="hint">Creates a private guest account. No email needed.</p>}
          {mode !== "login" && modelCompany && <p className="hint">{modelCompany} reads some of your messages to answer them, with your diet and allergies. Your name and address stay with Twiggy.</p>}
        </form>
      </section>
    </main>
  );
}
