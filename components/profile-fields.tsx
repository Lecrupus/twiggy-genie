"use client";
import { useState } from "react";
import { PLACES } from "@/lib/domain/places";
import { ALLERGENS, type User } from "@/lib/domain/types";

const DIET_NAMES = { veg: "Vegetarian", jain: "Jain", eggetarian: "Eggetarian", nonveg: "Everything" } as const;
export const allergenName = (a: string) => a.replace("_", " ").replace(/^./, (c) => c.toUpperCase());

/** Shared by sign-up, guest entry and the profile dialog, so the rules are explained the same way everywhere. */
export function ProfileFields({ user }: { user?: User }) {
  const [city, setCity] = useState(user?.city ?? "Bengaluru");
  const custom = user?.allergens.filter((a) => !(ALLERGENS as readonly string[]).includes(a)) ?? [];
  const parts = user?.address.split(", ") ?? [];
  return (
    <>
      <fieldset className="field">
        <legend>I eat</legend>
        <div className="choices">
          {Object.entries(DIET_NAMES).map(([value, name]) => (
            <label key={value} className="choice"><input type="radio" name="diet" value={value} defaultChecked={(user?.diet ?? "veg") === value} /><span>{name}</span></label>
          ))}
        </div>
      </fieldset>
      <fieldset className="field">
        <legend>Never give me</legend>
        <div className="choices">
          {ALLERGENS.map((a) => (
            <label key={a} className="choice choice-avoid"><input type="checkbox" name="allergens" value={a} defaultChecked={user?.allergens.includes(a)} /><span>{allergenName(a)}</span></label>
          ))}
        </div>
        <label className="field-inline">Anything else? <input name="other_allergens" placeholder="sesame, mushroom" defaultValue={custom.join(", ")} maxLength={80} /></label>
      </fieldset>
      <div className="field-row">
        <label className="field">City
          <select name="city" value={city} onChange={(e) => setCity(e.target.value)}>{Object.keys(PLACES).map((c) => <option key={c}>{c}</option>)}</select>
        </label>
        <label className="field">Area
          <select name="area" key={city} defaultValue={parts.at(-2)}>{PLACES[city]!.map((p) => <option key={p.area}>{p.area}</option>)}</select>
        </label>
        <label className="field">Usual budget
          <span className="rupee-input">₹<input name="budget" type="number" inputMode="numeric" min={50} max={100000} step={10} defaultValue={user ? user.budget ?? "" : 500} placeholder="none" /></span>
        </label>
      </div>
    </>
  );
}

export function readProfile(form: HTMLFormElement) {
  const data = new FormData(form);
  const text = (name: string) => String(data.get(name) ?? "").trim();
  return {
    diet: text("diet"), allergens: [...data.getAll("allergens").map(String), ...text("other_allergens").split(",").map((s) => s.trim()).filter(Boolean)],
    city: text("city"), area: text("area"), budget: text("budget") ? Number(text("budget")) : null,
  };
}
