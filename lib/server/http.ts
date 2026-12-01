import { NextResponse, type NextRequest } from "next/server";
import { unstable_rethrow } from "next/navigation";
import { ZodError, type ZodType } from "zod";
import { authenticate, type AuthUser } from "./auth";
import { startBackground } from "./background";
import type { Role } from "@/lib/shared/domain";

export class HttpError extends Error {
  constructor(
    public status: number,
    message: string,
    public fields?: Record<string, string>,
    public code?: string,
  ) {
    super(message);
  }
}

export const badRequest = (msg: string, fields?: Record<string, string>) => new HttpError(400, msg, fields);
export const notFound = (msg = "Not found") => new HttpError(404, msg);
export const forbidden = (msg = "You do not have access to this resource") => new HttpError(403, msg);
export const tooMany = (msg = "Too many requests. Please try again later.") => new HttpError(429, msg);

type Params = Record<string, string | string[]>;
interface Ctx {
  user: AuthUser;
  params: Params;
}

export const CSRF_HEADER = "x-requested-with";
export const CSRF_VALUE = "acoustic-sense";

/**
 * CSRF: cookies are SameSite=Strict, and every state-changing request must carry the custom header
 * (which a cross-site form cannot set and a cross-site fetch cannot send without a CORS preflight,
 * which is refused) and, when present, a same-origin Origin header.
 */
export function csrfOk(req: NextRequest) {
  if (req.method === "GET" || req.method === "HEAD" || req.method === "OPTIONS") return true;
  if (req.headers.get(CSRF_HEADER) !== CSRF_VALUE) return false;
  if (req.headers.get("sec-fetch-site") === "cross-site") return false;
  const origin = req.headers.get("origin");
  if (origin) {
    const host = req.headers.get("x-forwarded-host") ?? req.headers.get("host");
    try {
      if (new URL(origin).host !== host) return false;
    } catch {
      return false;
    }
  }
  return true;
}

export function errorResponse(e: unknown) {
  // Next.js signals (prerender bail-out, notFound, redirect) must reach the framework, not become a 500.
  unstable_rethrow(e);
  if (e instanceof HttpError) return NextResponse.json({ error: e.message, fields: e.fields, code: e.code }, { status: e.status });
  if (e instanceof ZodError) {
    const fields: Record<string, string> = {};
    for (const issue of e.issues) {
      const k = issue.path.join(".") || "_";
      fields[k] ??= issue.message;
    }
    return NextResponse.json({ error: "Please fix the highlighted fields.", fields }, { status: 400 });
  }
  const err = e as { code?: string; message?: string };
  if (err?.code === "ECONNREFUSED" || err?.code === "57P01") {
    console.error("[api] database unavailable", err.message);
    return NextResponse.json({ error: "Database unavailable. Is `npm run db` running?" }, { status: 503 });
  }
  console.error("[api] unhandled", e);
  return NextResponse.json({ error: "Something went wrong on the server." }, { status: 500 });
}

// ---- Central authorization ----

/** 401 with a machine-readable code: the browser refreshes its access token on "token_expired". */
export async function requireAuth(req: NextRequest): Promise<AuthUser> {
  const r = await authenticate(req);
  if (r.ok) return r.user;
  const expired = r.reason === "expired" || r.reason === "missing";
  throw new HttpError(401, "Your session expired. Please sign in again.", undefined, expired ? "token_expired" : "unauthenticated");
}

export function requireRole(user: AuthUser, ...roles: Role[]) {
  if (roles.length && !roles.includes(user.role)) throw forbidden();
}

/** Resource in a site the user cannot access: answer 404, so its existence is not revealed (IDOR). */
export function requireSiteAccess(user: AuthUser, siteId: number, what = "Not found") {
  if (!user.siteIds.includes(siteId)) throw notFound(what);
}

/** Authenticated route wrapper: CSRF, requireAuth, requireRole, uniform errors. */
export function route(
  opts: { roles?: Role[] },
  handler: (req: NextRequest, ctx: Ctx) => Promise<Response>,
) {
  return async (req: NextRequest, rc: { params: Promise<Params> }) => {
    try {
      startBackground();
      if (!csrfOk(req)) throw forbidden("Cross-site request blocked");
      const user = await requireAuth(req);
      requireRole(user, ...(opts.roles ?? []));
      return await handler(req, { user, params: (await rc?.params) ?? {} });
    } catch (e) {
      return errorResponse(e);
    }
  };
}

/** Public (unauthenticated) route wrapper: CSRF + uniform errors. */
export function publicRoute(handler: (req: NextRequest, params: Params) => Promise<Response>) {
  return async (req: NextRequest, rc: { params: Promise<Params> }) => {
    try {
      startBackground();
      if (!csrfOk(req)) throw forbidden("Cross-site request blocked");
      return await handler(req, (await rc?.params) ?? {});
    } catch (e) {
      return errorResponse(e);
    }
  };
}

export const MAX_JSON_BYTES = 64 * 1024;

/** Reads a JSON body with a size limit, then validates it with Zod. */
export async function body<T>(req: NextRequest, schema: ZodType<T>, maxBytes = MAX_JSON_BYTES): Promise<T> {
  const declared = Number(req.headers.get("content-length") ?? 0);
  if (declared > maxBytes) throw new HttpError(413, "Request body too large");
  let text: string;
  try {
    text = await req.text();
  } catch {
    throw badRequest("Invalid request body");
  }
  if (Buffer.byteLength(text) > maxBytes) throw new HttpError(413, "Request body too large");
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    throw badRequest("Invalid JSON body");
  }
  return schema.parse(json);
}

export function param(p: Params, k: string): string {
  const v = p[k];
  return Array.isArray(v) ? v[0] : v;
}

export function intParam(p: Params, k: string): number {
  const n = Number(param(p, k));
  if (!Number.isInteger(n) || n <= 0) throw notFound();
  return n;
}

// ---- site access ----
export function canSeeSite(user: AuthUser, siteId: number) {
  return user.siteIds.includes(siteId);
}

/** Intersect a requested site filter with the user's access. */
export function scopeSites(user: AuthUser, requested?: string | null): number[] {
  if (requested) {
    const ids = requested.split(",").map(Number).filter(Number.isInteger);
    return ids.filter((id) => user.siteIds.includes(id));
  }
  return user.siteIds;
}
