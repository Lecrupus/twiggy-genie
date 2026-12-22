import { createHash, randomBytes, scrypt, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";
import { z } from "zod";
import type { Sql } from "./db";
import { TwiggyError } from "./errors";
import { normaliseAllergens, normaliseDiet } from "./domain/guardrails";
import { CITIES, locate, normaliseCity } from "./domain/places";
import type { User } from "./domain/types";

const scryptAsync = promisify(scrypt) as (password: string, salt: Buffer, length: number) => Promise<Buffer>;
const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");

export async function hashPassword(password: string) {
  const salt = randomBytes(16);
  return `${salt.toString("base64")}:${(await scryptAsync(password, salt, 32)).toString("base64")}`;
}
async function passwordMatches(password: string, stored: string) {
  const [salt, hash] = stored.split(":").map((part) => Buffer.from(part, "base64"));
  return timingSafeEqual(await scryptAsync(password, salt!, 32), hash!);
}

// ---- tokens ----------------------------------------------------------------

export type TokenKind = "session" | "mcp" | "eval";
const TOKEN_DAYS: Record<TokenKind, number> = { session: 30, mcp: 90, eval: 45 };

/** Only the SHA-256 of a token is stored, so a leaked database doesn't leak logins. */
export async function issueToken(sql: Sql, userId: string, kind: TokenKind, label: string) {
  const token = `twg_${kind}_${randomBytes(32).toString("base64url")}`;
  await sql.query("INSERT INTO tokens (hash, user_id, kind, label, expires_at) VALUES ($1, $2, $3, $4, now() + make_interval(days => $5))", [
    sha256(token), userId, kind, label, TOKEN_DAYS[kind],
  ]);
  return token;
}

const USER_COLUMNS = "u.id, u.kind, u.email, u.name, u.diet, u.allergens, u.budget, u.city, u.address, u.lat, u.lng";

export async function userForToken(sql: Sql, token: string | null | undefined): Promise<User | null> {
  if (!token) return null;
  const [user] = await sql.query<User>(
    `SELECT ${USER_COLUMNS} FROM tokens t JOIN users u ON u.id = t.user_id WHERE t.hash = $1 AND t.expires_at > now()`, [sha256(token)],
  );
  return user ?? null;
}
export const revokeToken = (sql: Sql, token: string) => sql.query("DELETE FROM tokens WHERE hash = $1", [sha256(token)]);

export function bearer(request: Request): string | null {
  return /^Bearer\s+(\S+)$/i.exec(request.headers.get("authorization") ?? "")?.[1] ?? null;
}

// ---- profiles --------------------------------------------------------------

const diet = z.string().transform((value, ctx) => {
  const found = normaliseDiet(value);
  if (!found) ctx.addIssue({ code: "custom", message: "diet must be veg, jain, eggetarian or nonveg" });
  return found ?? z.NEVER;
});
const allergens = z.array(z.string().max(40)).max(20).transform(normaliseAllergens);
const budget = z.number().int().positive().max(100_000).nullable();

export const signupInput = z.object({
  email: z.email().max(200).transform((e) => e.toLowerCase()),
  password: z.string().min(8, "Use at least 8 characters").max(200),
  name: z.string().trim().min(1).max(60),
  diet, allergens: allergens.default([]), budget: budget.default(null),
  city: z.string().max(40), area: z.string().max(60).optional(), address_line: z.string().trim().max(160).default(""),
});
export const loginInput = z.object({ email: z.string().max(200).transform((e) => e.trim().toLowerCase()), password: z.string().max(200) });
export const profileInput = z.object({
  name: z.string().trim().min(1).max(60), diet, allergens, budget,
  city: z.string().max(40), area: z.string().max(60).optional(), address_line: z.string().trim().max(160).default(""),
});
export const evalInput = z.object({
  diet: diet.default("nonveg"), allergens: allergens.nullish().transform((a) => a ?? []),
  city: z.string().max(40).default(CITIES[0]!), budget: budget.optional().transform((b) => b ?? null), area: z.string().max(60).optional(),
});

function place(input: { city: string; area?: string; address_line?: string }) {
  const city = normaliseCity(input.city);
  const { area, lat, lng } = locate(city, input.area);
  return { city, lat, lng, address: [input.address_line, area, city].filter(Boolean).join(", ") };
}

export async function signup(sql: Sql, input: z.infer<typeof signupInput>) {
  const at = place(input);
  const [user] = await sql.query<{ id: string }>(
    `INSERT INTO users (kind, email, password_hash, name, diet, allergens, budget, city, address, lat, lng)
     VALUES ('member', $1, $2, $3, $4, $5, $6, $7, $8, $9, $10) ON CONFLICT (email) DO NOTHING RETURNING id`,
    [input.email, await hashPassword(input.password), input.name, input.diet, input.allergens, input.budget, at.city, at.address, at.lat, at.lng],
  );
  if (!user) throw new TwiggyError("EMAIL_TAKEN", "That email already has an account. Log in instead.");
  return issueToken(sql, user.id, "session", "browser");
}

const NO_USER = `${Buffer.alloc(16).toString("base64")}:${Buffer.alloc(32).toString("base64")}`;
export async function login(sql: Sql, input: z.infer<typeof loginInput>) {
  const [user] = await sql.query<{ id: string; password_hash: string }>("SELECT id, password_hash FROM users WHERE email = $1", [input.email]);
  // Hash even when the email is unknown, so response time doesn't reveal which emails exist.
  const ok = await passwordMatches(input.password, user?.password_hash ?? NO_USER);
  if (!user || !ok) throw new TwiggyError("BAD_LOGIN", "That email and password don't match.");
  return issueToken(sql, user.id, "session", "browser");
}

/** A fresh, passwordless user for automated tests (the brief's POST /api/eval/token). */
export async function createEvalUser(sql: Sql, input: z.infer<typeof evalInput>, name = "Test user") {
  const at = place(input);
  const [user] = await sql.query<{ id: string }>(
    `INSERT INTO users (kind, name, diet, allergens, budget, city, address, lat, lng)
     VALUES ('eval', $8, $1, $2, $3, $4, $5, $6, $7) RETURNING id`,
    [input.diet, input.allergens, input.budget, at.city, at.address, at.lat, at.lng, name],
  );
  return issueToken(sql, user!.id, "eval", "eval");
}

export async function updateProfile(sql: Sql, userId: string, input: z.infer<typeof profileInput>) {
  const at = place(input);
  await sql.query(
    "UPDATE users SET name = $2, diet = $3, allergens = $4, budget = $5, city = $6, address = $7, lat = $8, lng = $9 WHERE id = $1",
    [userId, input.name, input.diet, input.allergens, input.budget, at.city, at.address, at.lat, at.lng],
  );
}

// ---- rate limits -----------------------------------------------------------

/** Fixed-window counter in the database, so it holds across serverless instances. */
export async function rateLimit(sql: Sql, key: string, max: number, windowSeconds: number) {
  const [row] = await sql.query<{ hits: number }>(
    `INSERT INTO rate_limits (key, window_start, hits)
     VALUES ($1, to_timestamp(floor(extract(epoch FROM now()) / $2::int) * $2::int), 1)
     ON CONFLICT (key, window_start) DO UPDATE SET hits = rate_limits.hits + 1 RETURNING hits`, [key, windowSeconds],
  );
  if (row!.hits === 1) await sql.query("DELETE FROM rate_limits WHERE window_start < now() - interval '1 day'");
  if (row!.hits > max) throw new TwiggyError("RATE_LIMITED", "Too many requests. Wait a minute and try again.");
}
