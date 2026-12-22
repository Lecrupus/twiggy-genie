export const DIETS = ["veg", "jain", "eggetarian", "nonveg"] as const;
export type Diet = (typeof DIETS)[number];

/** The seven allergens the dataset actually labels. */
export const ALLERGENS = ["dairy", "gluten", "soy", "peanut", "tree_nut", "egg", "shellfish"] as const;

export const CUISINES = [
  "South Indian", "North Indian", "Chinese", "Biryani", "Street Food", "Healthy", "Seafood", "Desserts",
] as const;

export interface Restaurant {
  id: string; name: string; city: string; cuisine: string; description: string;
  lat: number; lng: number; rating: number; open_hours: string; is_open: boolean; price_band: number;
}
export interface Dish {
  id: string; restaurant_id: string; name: string; veg_type: "veg" | "egg" | "nonveg";
  jain_friendly: boolean; spice_level: number; allergens: string[]; price: number;
  prep_minutes: number; rating: number;
}
/** Whoever is going to eat the dish. The rules only ever look at this. */
export interface Eater { diet: Diet; allergens: string[] }
export interface User extends Eater {
  id: string; kind: "member" | "eval"; email: string | null; name: string; budget: number | null;
  city: string; address: string; lat: number; lng: number;
}
