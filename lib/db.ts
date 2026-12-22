import { SCHEMA } from "./db-schema";

export interface Sql {
  query<T = Record<string, unknown>>(text: string, params?: unknown[]): Promise<T[]>;
}
export interface Db extends Sql {
  tx<T>(fn: (sql: Sql) => Promise<T>): Promise<T>;
}

/** Postgres when DATABASE_URL is set; otherwise PGlite, which is real Postgres compiled to WASM. */
async function connect(): Promise<Db & { exec(text: string): Promise<unknown> }> {
  const url = process.env.DATABASE_URL;
  if (url) {
    const { Pool } = await import("pg");
    const pool = new Pool({ connectionString: url, max: 5 });
    // A hosted database that pauses when idle drops its open connections. The pool replaces them; without a listener the error is uncaught.
    pool.on("error", (error) => console.warn("Idle database connection dropped:", error.message));
    return {
      query: async (text, params) => (await pool.query(text, params)).rows,
      // Sent as one message, this is one transaction, so two instances starting together take turns.
      exec: (text) => pool.query(`SELECT pg_advisory_xact_lock(7461); ${text}`),
      async tx(fn) {
        const client = await pool.connect();
        try {
          await client.query("BEGIN");
          const result = await fn({ query: async (t, p) => (await client.query(t, p)).rows });
          await client.query("COMMIT");
          return result;
        } catch (error) {
          await client.query("ROLLBACK");
          throw error;
        } finally {
          client.release();
        }
      },
    };
  }
  if (process.env.VERCEL) throw new Error("DATABASE_URL is required on Vercel: its disk is not shared between instances.");

  const { PGlite } = await import("@electric-sql/pglite");
  const dir = process.env.PGLITE_DIR ?? ".data/pglite";
  if (!dir.startsWith("memory://")) await (await import("node:fs/promises")).mkdir(dir, { recursive: true });
  const lite = await PGlite.create(dir);
  return {
    query: async (text, params) => (await lite.query(text, params)).rows as never,
    exec: (text) => lite.exec(text),
    tx: (fn) => lite.transaction((t) => fn({ query: async (text, params) => (await t.query(text, params)).rows as never })),
  };
}

const DEMO_PASSWORD_HASH = "w6cTawlFB2dlI4GGZ1adIQ==:Aiom3YyyvOuAHU2YvILMKlPtj3j4CB3HazfSV+H7oE4=";

async function seed(db: Db) {
  await db.tx(async (sql) => {
    // The lock stops two cold serverless instances from seeding at the same time.
    await sql.query("SELECT pg_advisory_xact_lock(7461)");
    const [row] = await sql.query<{ n: number }>("SELECT count(*)::int AS n FROM dishes");
    if (row!.n > 0) return;
    const restaurants = (await import("@/data/restaurants.json")).default;
    const dishes = (await import("@/data/dishes.json")).default;
    await sql.query(
      `INSERT INTO restaurants SELECT * FROM jsonb_to_recordset($1::jsonb) AS r(
         id text, name text, city text, cuisine text, description text, lat float8, lng float8,
         rating float8, open_hours text, is_open boolean, price_band int)`,
      [JSON.stringify(restaurants)],
    );
    await sql.query(
      `INSERT INTO dishes SELECT id, restaurant_id, name, veg_type, jain_friendly, spice_level,
         ARRAY(SELECT jsonb_array_elements_text(allergens)), price, prep_minutes, rating
       FROM jsonb_to_recordset($1::jsonb) AS d(
         id text, restaurant_id text, name text, veg_type text, jain_friendly boolean, spice_level int,
         allergens jsonb, price int, prep_minutes int, rating float8)`,
      [JSON.stringify(dishes)],
    );
    // Public test logins, listed in the README. Password for all three: twiggy-demo
    await sql.query(
      `INSERT INTO users (kind, email, password_hash, name, diet, allergens, budget, city, address, lat, lng) VALUES
         ('member', 'asha@twiggy.test', $1, 'Asha', 'veg', '{peanut}', 500, 'Bengaluru', 'Indiranagar, Bengaluru', 12.9784, 77.6408),
         ('member', 'kabir@twiggy.test', $1, 'Kabir', 'nonveg', '{shellfish}', 800, 'Mumbai', 'Bandra West, Mumbai', 19.0596, 72.8295),
         ('member', 'mehul@twiggy.test', $1, 'Mehul', 'jain', '{gluten}', 600, 'Hyderabad', 'Banjara Hills, Hyderabad', 17.4156, 78.4347)`,
      [DEMO_PASSWORD_HASH],
    );
  });
}

// Next.js compiles each route into its own bundle; globalThis keeps one connection per process.
const store = globalThis as unknown as { twiggyDb?: Promise<Db> };

export function getDb(): Promise<Db> {
  store.twiggyDb ??= (async () => {
    const db = await connect();
    await db.exec(SCHEMA);
    await seed(db);
    return db;
  })().catch((error) => {
    store.twiggyDb = undefined; // let the next request retry instead of caching the failure
    throw error;
  });
  return store.twiggyDb;
}
