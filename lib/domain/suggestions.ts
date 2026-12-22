import { PLACES } from "./places";
import type { Sql } from "../db";
import { orderHistory } from "./orders";
import type { User } from "./types";

/** Conversation starters chosen from the user's past orders, the time in India and the weather. */
interface Weather { temperature: number; raining: boolean }
const cache = new Map<string, { at: number; weather: Weather | null }>();

/** Open-Meteo, no key needed. It gets the city centre, never the user's address, and Genie works fine without it. */
async function weatherIn(city: string): Promise<Weather | null> {
  const hit = cache.get(city);
  if (hit && Date.now() - hit.at < (hit.weather ? 30 : 1) * 60_000) return hit.weather;
  const { lat, lng } = PLACES[city]![0]!;
  let weather: Weather | null = null;
  try {
    const res = await fetch(`https://api.open-meteo.com/v1/forecast?latitude=${lat}&longitude=${lng}&current=temperature_2m,precipitation`, { signal: AbortSignal.timeout(4000) });
    const { current } = (await res.json()) as { current: { temperature_2m: number; precipitation: number } };
    weather = { temperature: Math.round(current.temperature_2m), raining: current.precipitation > 0.1 };
  } catch { /* no weather, no weather suggestion */ }
  cache.set(city, { at: Date.now(), weather });
  return weather;
}

export interface Suggestion { reason: string; message: string }

export function suggest(hour: number, weather: Weather | null, city: string, usual?: { name: string; restaurant_name: string }): Suggestion[] {
  const out: Suggestion[] = [];
  if (usual) out.push({ reason: "Your usual", message: `My usual from ${usual.restaurant_name}` });
  // Every message states enough to act on, and works in all six cities (not every city has every cuisine).
  if (weather?.raining) out.push({ reason: `Raining in ${city}`, message: "Something hot and spicy" });
  else if (weather && weather.temperature >= 32) out.push({ reason: `${weather.temperature}°C in ${city}`, message: "Something light" });
  else if (weather && weather.temperature <= 18) out.push({ reason: `${weather.temperature}°C in ${city}`, message: "Something hot and spicy" });
  if (hour >= 5 && hour < 11) out.push({ reason: "Breakfast", message: "A mild breakfast under ₹300" });
  else if (hour >= 11 && hour < 16) out.push({ reason: "Lunch", message: "Lunch under ₹350 in 40 minutes" });
  else if (hour >= 16 && hour < 19) out.push({ reason: "Evening", message: "Something light under ₹300" });
  else if (hour >= 19 && hour < 23) out.push({ reason: "Dinner", message: "Dinner for two under ₹800 in 45 minutes" });
  else out.push({ reason: "Late night", message: "Something mild under ₹300" });
  out.push({ reason: "In Hinglish", message: "350 ke andar kuch teekha chahiye" }, { reason: "In a hurry", message: "Something spicy in 35 minutes" });
  return out.slice(0, 4);
}

/** Without the weather it is instant, so the page renders that first and asks again with it. */
export async function suggestionsFor(sql: Sql, user: User, withWeather = true) {
  const hour = Number(new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Kolkata", hour: "numeric", hourCycle: "h23" }).format(new Date()));
  const [weather, history] = [withWeather ? await weatherIn(user.city) : null, await orderHistory(sql, user, 1)];
  return suggest(hour, weather, user.city, history.usual[0]);
}
