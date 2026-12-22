import type { DishCard } from "@/lib/domain/catalog";

/** One stroke weight, one grid. Decorative by default: the text next to an icon carries the meaning. */
const Icon = ({ d, size = 20 }: { d: string; size?: number }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={d} /></svg>
);
export const SendIcon = () => <Icon d="M12 19V5M5.5 11.5 12 5l6.5 6.5" />;
export const MicIcon = () => <Icon d="M12 3.5a2.5 2.5 0 0 1 2.5 2.5v5a2.5 2.5 0 0 1-5 0V6A2.5 2.5 0 0 1 12 3.5ZM6 11a6 6 0 0 0 12 0M12 17v3.5" />;
export const StopIcon = () => <Icon d="M7.5 7.5h9v9h-9z" />;
export const SpeakerIcon = () => <Icon d="M4.5 9.5v5H8l4.5 3.5V6L8 9.5H4.5ZM16 9a4 4 0 0 1 0 6M18.5 6.5a8 8 0 0 1 0 11" />;
export const CloseIcon = () => <Icon d="M6 6l12 12M18 6 6 18" />;
export const PlusIcon = () => <Icon size={16} d="M12 5.5v13M5.5 12h13" />;
export const MinusIcon = () => <Icon size={16} d="M5.5 12h13" />;
export const CheckIcon = () => <Icon size={16} d="m5.5 12.5 4 4 9-9.5" />;
export const RefusedIcon = () => <Icon size={16} d="M12 4.5a7.5 7.5 0 1 1 0 15 7.5 7.5 0 0 1 0-15ZM7 17 17 7" />;
export const PinIcon = () => <Icon size={18} d="M12 20.5s6.5-5.6 6.5-10.5a6.5 6.5 0 0 0-13 0c0 4.900 6.500 10.500 6.500 10.500ZM12 12.250a2.250 2.250 0 1 0 0-4.500 2.250 2.250 0 0 0 0 4.500Z" />;
export const PeopleIcon = () => <Icon size={18} d="M9 11.5a3 3 0 1 0 0-6 3 3 0 0 0 0 6ZM3.500 19a5.500 5.500 0 0 1 11 0M15.500 5.900a3 3 0 0 1 0 5.200M17 14.200a5.500 5.500 0 0 1 3.500 4.800" />;
export const PlugIcon = () => <Icon size={18} d="M9 4v4M15 4v4M6.500 8h11v3.500a5.500 5.500 0 0 1-11 0V8ZM12 17v3.500" />;

export const Logo = () => (
  <span className="logo">
    <svg width="26" height="26" viewBox="0 0 26 26" aria-hidden="true">
      <path d="M4 22C3 11 9.500 3.500 22.500 3.500 23 16 15.500 23 4 22Z" fill="var(--leaf-600)" />
      <path d="M4 22C8.500 15.500 13 11 18 8M9.200 15.700V10.500M12.800 12.200V7.600M9.600 15.300l5.200.3M13.200 11.900l5 .2" stroke="var(--on-leaf)" strokeWidth="1.300" strokeLinecap="round" fill="none" />
    </svg>
    Twiggy Genie
  </span>
);

/** The marks printed on every food packet in India: green dot for veg, brown triangle for non-veg. */
export function FoodMark({ type }: { type: DishCard["veg_type"] }) {
  const name = { veg: "Vegetarian", egg: "Contains egg", nonveg: "Non-vegetarian" }[type];
  return (
    <svg className={`mark mark-${type}`} width="16" height="16" viewBox="0 0 16 16" role="img" aria-label={name}>
      <rect x="1" y="1" width="14" height="14" rx="2" fill="var(--steel-0)" stroke="currentColor" strokeWidth="1.500" />
      {type === "nonveg" ? <path d="M8 4.200 12 11.500H4Z" fill="currentColor" /> : <circle cx="8" cy="8" r="3.500" fill="currentColor" />}
    </svg>
  );
}
