import { TwiggyError } from "../errors";

/** Delivery areas. Coordinates are neighbourhood centres; the first one is the city default. */
export const PLACES: Record<string, { area: string; lat: number; lng: number }[]> = {
  Bengaluru: [
    { area: "MG Road", lat: 12.9716, lng: 77.5946 }, { area: "Indiranagar", lat: 12.9784, lng: 77.6408 },
    { area: "Koramangala", lat: 12.9352, lng: 77.6245 }, { area: "Jayanagar", lat: 12.925, lng: 77.5938 },
    { area: "Malleshwaram", lat: 13.0031, lng: 77.5643 },
  ],
  Mumbai: [
    { area: "Kurla", lat: 19.076, lng: 72.8777 }, { area: "Bandra West", lat: 19.0596, lng: 72.8295 },
    { area: "Andheri East", lat: 19.1136, lng: 72.8697 }, { area: "Dadar", lat: 19.0178, lng: 72.8478 },
    { area: "Powai", lat: 19.1176, lng: 72.906 },
  ],
  Delhi: [
    { area: "Connaught Place", lat: 28.6139, lng: 77.209 }, { area: "Karol Bagh", lat: 28.6519, lng: 77.1909 },
    { area: "Lajpat Nagar", lat: 28.5677, lng: 77.2433 }, { area: "Hauz Khas", lat: 28.5494, lng: 77.2001 },
  ],
  Hyderabad: [
    { area: "Abids", lat: 17.385, lng: 78.4867 }, { area: "Banjara Hills", lat: 17.4156, lng: 78.4347 },
    { area: "Secunderabad", lat: 17.4399, lng: 78.4983 }, { area: "Charminar", lat: 17.3616, lng: 78.4747 },
  ],
  Pune: [
    { area: "Shivajinagar", lat: 18.5204, lng: 73.8567 }, { area: "Koregaon Park", lat: 18.5362, lng: 73.8939 },
    { area: "Kothrud", lat: 18.5074, lng: 73.8077 }, { area: "Viman Nagar", lat: 18.5679, lng: 73.9143 },
  ],
  Chennai: [
    { area: "Park Town", lat: 13.0827, lng: 80.2707 }, { area: "T. Nagar", lat: 13.0418, lng: 80.2341 },
    { area: "Mylapore", lat: 13.0339, lng: 80.2676 }, { area: "Adyar", lat: 13.0067, lng: 80.2571 },
  ],
};
export const CITIES = Object.keys(PLACES);

const CITY_ALIASES: Record<string, string> = {
  bangalore: "Bengaluru", bombay: "Mumbai", "new delhi": "Delhi", "delhi ncr": "Delhi", poona: "Pune", madras: "Chennai",
};

export function normaliseCity(input: string): string {
  const key = input.trim().toLowerCase();
  const city = CITY_ALIASES[key] ?? CITIES.find((c) => c.toLowerCase() === key);
  if (!city) throw new TwiggyError("INVALID_INPUT", `Twiggy doesn't deliver in "${input}".`, `Cities: ${CITIES.join(", ")}.`);
  return city;
}

export function locate(city: string, area?: string) {
  const areas = PLACES[city]!;
  return areas.find((p) => p.area === area) ?? areas[0]!;
}

/** Average city two-wheeler speed of 20 km/h: 3 minutes per straight-line kilometre, rounded up. */
const MINUTES_PER_KM = 3;

export function distanceKm(a: { lat: number; lng: number }, b: { lat: number; lng: number }) {
  const rad = Math.PI / 180;
  const h =
    Math.sin(((b.lat - a.lat) * rad) / 2) ** 2 +
    Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(((b.lng - a.lng) * rad) / 2) ** 2;
  return 12742 * Math.asin(Math.sqrt(h));
}

export const travelMinutes = (km: number) => Math.ceil(km * MINUTES_PER_KM);
