import { createHash, randomBytes } from "node:crypto";
import { q, q1 } from "./db";
import { getSetting } from "./settings";

// Single-use emailed links: 32 random bytes, only the sha256 is stored, a newer link of the same
// type invalidates older ones. Expiry: verify 24 h, reset 1 h, set_password = Settings (default 24 h).

export type EmailTokenType = "verify" | "reset" | "set_password";

const sha = (s: string) => createHash("sha256").update(s).digest("hex");

export async function tokenTtlMs(type: EmailTokenType): Promise<number> {
  if (type === "reset") return 3600_000;
  if (type === "verify") return 24 * 3600_000;
  return (await getSetting("security")).linkExpiryHours * 3600_000;
}

export async function issueEmailToken(userId: number, type: EmailTokenType): Promise<{ raw: string; hours: number }> {
  const raw = randomBytes(32).toString("base64url");
  const ttl = await tokenTtlMs(type);
  await q("UPDATE email_tokens SET used_at = now() WHERE user_id = $1 AND type = $2 AND used_at IS NULL", [userId, type]);
  await q("INSERT INTO email_tokens(user_id, type, token_hash, expires_at) VALUES ($1,$2,$3,$4)", [userId, type, sha(raw), new Date(Date.now() + ttl)]);
  return { raw, hours: Math.round(ttl / 3600_000) };
}

export type TokenCheck =
  | { ok: true; tokenId: number; userId: number; name: string; email: string; status: string }
  | { ok: false; reason: "invalid" | "expired" | "used" };

interface TokenRow {
  id: number;
  user_id: number;
  purpose: string;
  expires_at: Date;
  used_at: Date | null;
  name: string;
  email: string;
  status?: string;
}

/** Which account states each link type may act on. */
const ALLOWED_STATUS: Record<string, string[]> = {
  verify: ["pending_verification"],
  reset: ["active"],
  set_password: ["active"],
};

/** Pure token decision (unit-tested). */
export function evaluateToken(row: TokenRow | null, purpose: string, now: Date): TokenCheck {
  if (!row || row.purpose !== purpose) return { ok: false, reason: "invalid" };
  if (row.used_at) return { ok: false, reason: "used" };
  if (row.status && !(ALLOWED_STATUS[purpose] ?? ["active"]).includes(row.status)) return { ok: false, reason: row.status === "disabled" ? "invalid" : "used" };
  if (row.expires_at.getTime() <= now.getTime()) return { ok: false, reason: "expired" };
  return { ok: true, tokenId: row.id, userId: row.user_id, name: row.name, email: row.email, status: row.status ?? "active" };
}

export async function checkEmailToken(raw: string, type: EmailTokenType, now = new Date()): Promise<TokenCheck> {
  if (!raw || raw.length > 200 || !/^[A-Za-z0-9_-]+$/.test(raw)) return { ok: false, reason: "invalid" };
  const row = await q1<TokenRow>(
    "SELECT t.id, t.user_id, t.type purpose, t.expires_at, t.used_at, u.name, u.email, u.status FROM email_tokens t JOIN users u ON u.id = t.user_id WHERE t.token_hash = $1",
    [sha(raw)],
  );
  return evaluateToken(row, type, now);
}

/** Atomically marks the token used; false if another request used it first. */
export async function consumeEmailToken(tokenId: number): Promise<boolean> {
  const r = await q("UPDATE email_tokens SET used_at = now() WHERE id = $1 AND used_at IS NULL AND expires_at > now() RETURNING id", [tokenId]);
  return r.length === 1;
}
