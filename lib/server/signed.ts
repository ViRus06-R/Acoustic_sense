import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";

// HMAC-signed, expiring tokens (access tokens, pending-approval cookie, signup form token).
// Format: base64url(JSON payload) "." base64url(HMAC-SHA256(payload)). Payload carries a purpose `p`
// so a token minted for one purpose can never be used for another.

type G = typeof globalThis & { __asDevSecret?: Buffer };
const g = globalThis as G;

function secret(): Buffer {
  const s = process.env.AUTH_SECRET;
  if (s && s.length >= 32) return Buffer.from(s, "utf8");
  if (process.env.NODE_ENV === "production") throw new Error("AUTH_SECRET must be set (at least 32 characters) in production.");
  // Development: a per-process random key. Restarting the server only invalidates access tokens;
  // the browser silently gets a new one with its refresh token.
  g.__asDevSecret ??= randomBytes(32);
  return g.__asDevSecret;
}

const mac = (data: string) => createHmac("sha256", secret()).update(data).digest("base64url");

export function signToken(purpose: string, payload: Record<string, unknown>, ttlSec: number, now = Date.now()): string {
  const body = Buffer.from(JSON.stringify({ ...payload, p: purpose, iat: Math.floor(now / 1000), exp: Math.floor(now / 1000) + ttlSec })).toString("base64url");
  return `${body}.${mac(body)}`;
}

export type Verified<T> = { ok: true; data: T & { iat: number; exp: number } } | { ok: false; reason: "invalid" | "expired" };

export function verifyToken<T = Record<string, unknown>>(token: string | undefined | null, purpose: string, now = Date.now()): Verified<T> {
  if (!token || token.length > 2048) return { ok: false, reason: "invalid" };
  const dot = token.indexOf(".");
  if (dot < 1) return { ok: false, reason: "invalid" };
  const body = token.slice(0, dot);
  const sig = Buffer.from(token.slice(dot + 1), "base64url");
  const want = Buffer.from(mac(body), "base64url");
  if (sig.length !== want.length || !timingSafeEqual(sig, want)) return { ok: false, reason: "invalid" };
  let data: T & { p?: string; iat: number; exp: number };
  try {
    data = JSON.parse(Buffer.from(body, "base64url").toString("utf8"));
  } catch {
    return { ok: false, reason: "invalid" };
  }
  if (data.p !== purpose) return { ok: false, reason: "invalid" };
  if (typeof data.exp !== "number" || data.exp * 1000 <= now) return { ok: false, reason: "expired" };
  return { ok: true, data };
}
