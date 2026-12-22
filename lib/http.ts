import { cookies } from "next/headers";
import { z } from "zod";
import { bearer, userForToken } from "./auth";
import { getDb, type Db } from "./db";
import type { User } from "./domain/types";
import { TwiggyError } from "./errors";

export const SESSION_COOKIE = "twiggy_session";

export async function setSession(token: string) {
  (await cookies()).set(SESSION_COOKIE, token, {
    httpOnly: true, sameSite: "lax", secure: process.env.NODE_ENV === "production" && !process.env.ALLOW_HTTP_COOKIES, path: "/", maxAge: 30 * 86400,
  });
}

/** The caller's token: a bearer header for API clients, the session cookie for the browser. */
export const callerToken = async (request: Request) => bearer(request) ?? (await cookies()).get(SESSION_COOKIE)?.value ?? null;

export const clientIp = (request: Request) => request.headers.get("x-forwarded-for")?.split(",")[0]!.trim() ?? "local";

/** The entry form also works as a plain HTML form, before the page's script has loaded or without it. */
const isForm = (request: Request) => /form-(urlencoded|data)/.test(request.headers.get("content-type") ?? "");
function fromForm(form: FormData) {
  const other = String(form.get("other_allergens") ?? "").split(",").map((s) => s.trim()).filter(Boolean);
  const fields = Object.fromEntries([...form].filter(([, v]) => typeof v === "string" && v.trim() !== ""));
  return { ...fields, allergens: [...form.getAll("allergens").map(String), ...other], budget: fields.budget ? Number(fields.budget) : null };
}

export async function readJson<T extends z.ZodType>(request: Request, schema: T): Promise<z.infer<T>> {
  let body: unknown;
  try { body = isForm(request) ? fromForm(await request.formData()) : await request.json(); } catch { throw new TwiggyError("INVALID_INPUT", "Send a JSON body."); }
  const parsed = schema.safeParse(body);
  if (parsed.success) return parsed.data;
  const issue = parsed.error.issues[0]!;
  throw new TwiggyError("INVALID_INPUT", `${issue.path.join(".") || "body"}: ${issue.message}`);
}

/** Cookies travel with cross-site requests, so a state change made with one must come from our own origin. */
function assertSameOrigin(request: Request) {
  if (request.method === "GET" || bearer(request)) return;
  const origin = request.headers.get("origin");
  if (origin && (!URL.canParse(origin) || new URL(origin).host !== request.headers.get("host"))) throw new TwiggyError("UNAUTHENTICATED", "Cross-site request refused.");
}

type Params = Record<string, string>;
interface Context { request: Request; db: Db; params: Params }

const toResponse = (value: unknown) => (value instanceof Response ? value : Response.json(value ?? { ok: true }));

/** Wraps a route handler: opens the database and turns errors into one JSON shape. */
export function route(handler: (ctx: Context) => Promise<unknown>) {
  return async (request: Request, { params }: { params: Promise<Params> }) => {
    try {
      assertSameOrigin(request);
      const result = await handler({ request, db: await getDb(), params: await params });
      return isForm(request) ? new Response(null, { status: 303, headers: { Location: "/" } }) : toResponse(result);
    } catch (error) {
      if (error instanceof TwiggyError) return Response.json(error, { status: error.status });
      console.error(error);
      return Response.json({ error: { code: "INTERNAL", message: "Something broke on our side. Try again." } }, { status: 500 });
    }
  };
}

/** The same, for routes that need a signed-in user. */
export const userRoute = (handler: (ctx: Context & { user: User; token: string }) => Promise<unknown>) =>
  route(async (ctx) => {
    const token = await callerToken(ctx.request);
    const user = await userForToken(ctx.db, token);
    if (!user) throw new TwiggyError("UNAUTHENTICATED", "Log in first.");
    return handler({ ...ctx, user, token: token! });
  });
