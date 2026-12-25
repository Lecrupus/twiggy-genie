import { expect, it } from "vitest";
import dishes from "@/data/dishes.json";
import { dishesNamed, withoutProfileClaim, withoutUnsafe } from "@/lib/genie/safe-words";

const peanut = { diet: "nonveg" as const, allergens: ["peanut"] }, soy = { diet: "veg" as const, allergens: ["soy"] }, veg = { diet: "veg" as const, allergens: [] };

it("may judge a dish by its name, because every size has the same allergens and diet", () => {
  const seen = new Map<string, string>();
  for (const d of dishes) {
    const name = d.name.replace(/ \(.*/, ""), facts = `${[...d.allergens].sort()} ${d.veg_type} ${d.jain_friendly}`;
    expect(seen.get(name) ?? facts, name).toBe(facts); seen.set(name, facts);
  }
});

it("reads the longest dish name", () => { expect(dishesNamed("a Mysore Masala Dosa and a dal makhani")).toEqual(["Mysore Masala Dosa", "Dal Makhani"]); });

it.each([
  [peanut, "Satay isn't available, but I can offer you some other chicken dishes like Kung Pao Chicken or Chicken Kathi Roll. Would you like to try one of those instead?", "Satay isn't available."],
  [soy, "Veg Manchurian contains soy, so it is not safe for you. I can offer Chilli Paneer or Veg Hakka Noodles instead.", "Veg Manchurian contains soy. It is not safe for you."],
  [veg, "How about Butter Chicken?", ""],
])("drops the suggestion of a dish they can't have (%#)", (eater, text, left) => { expect(withoutUnsafe(text, eater)).toBe(left); });

it.each([
  [peanut, "Kung Pao Chicken contains peanut, so I left it out. How about Butter Chicken?"],
  [peanut, "I removed the Kung Pao Chicken, because it isn't safe for you."],
  [veg, "Would you like Idli Sambar or Masala Dosa?"],
])("leaves warnings and safe suggestions as they are (%#)", (eater, text) => { expect(withoutUnsafe(text, eater)).toBe(text); });

it("doesn't object to what is in the cart for somebody else", () => { expect(withoutUnsafe("Added Butter Chicken for your friend.", veg, ["Butter Chicken"])).toBe("Added Butter Chicken for your friend."); });

it.each([
  ["Veg Manchurian contains soy. I have updated your profile to avoid soy, so I will only suggest safe options for you.", "Veg Manchurian contains soy. TRUTH"],
  ["I’ve added soy to your profile. Your profile has been updated.", "TRUTH"], ["I've saved your peanut allergy in your profile.", "TRUTH"], ["Aapki profile update kar di hai.", "TRUTH"],
])("doesn't claim a change to the profile: %s", (text, left) => { expect(withoutProfileClaim(text, "TRUTH")).toBe(left); });

it.each([
  "I can't update your profile from here.", "You can update your profile yourself.", "I added a Masala Dosa that fits your profile.", "The allergy saved in your profile is peanut.", "Your profile says you are vegetarian.",
])("leaves what is true about the profile: %s", (text) => { expect(withoutProfileClaim(text, "TRUTH")).toBe(text); });
