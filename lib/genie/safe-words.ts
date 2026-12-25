import dishes from "@/data/dishes.json";
import { checkEater } from "../domain/guardrails";
import type { Dish, Eater } from "../domain/types";
import { DISH_NAMES } from "./vocabulary";

/** Every size of a dish has the same allergens and diet in this dataset (a test checks that), so one of them speaks for the name. */
const SAMPLE = new Map(DISH_NAMES.map((name) => [name, dishes.find((d) => d.name.replace(/ \(.*/, "") === name)! as unknown as Dish]));
const LONGEST_FIRST = [...DISH_NAMES].sort((a, b) => b.length - a.length);

export const isUnsafe = (name: string, eater: Eater) => checkEater(SAMPLE.get(name)!, eater).length > 0;

/** The dishes a sentence names. "Mysore Masala Dosa" is one dish, not also a Masala Dosa. */
export function dishesNamed(text: string): string[] {
  let rest = text.toLowerCase();
  return LONGEST_FIRST.filter((name) => { const found = rest.includes(name.toLowerCase()); rest = rest.replaceAll(name.toLowerCase(), "|"); return found; });
}

/** "Veg Manchurian contains soy" and "I removed the paneer" may name a dish the person can't have. That is a warning, not a suggestion. */
const WARNS = /\bcontains?\b|\b(?:has|have|with|mein) (?:\w+ )?(?:peanuts?|nuts?|milk|dairy|gluten|wheat|soy|eggs?|shellfish|prawns?)\b|allerg|\b(?:un|not |isn't |aren't )(?:safe|suitable)|\b(?:can't|cannot|can not|shouldn't) (?:have|eat|add|offer|order|suggest|recommend|get)\b|\bavoid|\b(?:remov|swapp|replac|left out|took out)|\bnot (?:veg|jain)|\bhata/i;

/** A model can suggest a dish this person must not eat, in words, without calling a tool. No tool would let it be ordered, but it must not be said either. */
export function withoutUnsafe(text: string, eater: Eater, inCart: string[] = []): string {
  const suggests = (part: string) => !WARNS.test(part) && dishesNamed(part).some((name) => !inCart.includes(name) && isUnsafe(name, eater));
  const parts = text.split(/(?<=[.!?])\s+|,?\s+(?=(?:but|so|though|lekin|par)\b)/i);
  if (!parts.some(suggests)) return text;
  return parts.filter((p) => !suggests(p) && !p.includes("?")) // a question that is left would be about the dish that isn't there any more
    .map((p) => p.replace(/^(?:but|so|though|lekin|par)\s+/i, "").replace(/[\s,.!]*$/, ".")).map((p) => p.charAt(0).toUpperCase() + p.slice(1)).join(" ");
}

/** "I have updated your profile to avoid soy." No tool can, and someone who believes it would not be protected in their next chat. */
const CLAIMS_PROFILE = new RegExp([
  "\\bI(?:['’]ve|['’]ll| have| will| can)? (?:also |now |just )*(?:updated?|changed?|edit(?:ed)?|adjust(?:ed)?) (?:your|the) (?:\\w+ )?profile",
  "\\bI(?:['’]ve|['’]ll| have| will| can)? (?:also |now |just )*(?:saved?|add(?:ed)?|noted?|record(?:ed)?|put) (?:(?!that\\b|which\\b)[\\w'’-]+ ){1,5}(?:to|in|on) your (?:\\w+ )?profile",
  "\\bprofile (?:is|was|has been|is now|has now been) (?:updated|changed|saved)", "\\bprofile (?:mein |me )?(?:\\w+ ){0,3}(?:kar|ho) (?:di|diya|liya|dunga|deta|gay[ai])\\b",
].join("|"), "i");
export const withoutProfileClaim = (text: string, truth: string) => {
  const parts = text.split(/(?<=[.!?])\s+/), first = parts.findIndex((p) => CLAIMS_PROFILE.test(p));
  return first < 0 ? text : parts.map((p, i) => (i === first ? truth : p)).filter((p, i) => i === first || !CLAIMS_PROFILE.test(p)).join(" ");
};
