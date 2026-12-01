import { createHash, randomBytes, randomUUID } from "node:crypto";
import type { NextRequest, NextResponse } from "next/server";
import { q, q1, tx } from "./db";
import { getSetting } from "./settings";
import { signToken, verifyToken } from "./signed";
import { publish } from "./realtime";
import { dummyVerify, hashPassword as hashPw, verifyPasswordHash } from "./password-hash";
import type { NotifyVia, Role } from "@/lib/shared/domain";

export { evaluateToken, type TokenCheck } from "./email-tokens";

// ---------------------------------------------------------------------------------------------
// Session model
//   access token  : HMAC-signed, 15 min, HttpOnly cookie `as_at` (path /). Carries user id + family id.
//   refresh token : 32 random bytes, HttpOnly cookie `as_rt` (path /api/auth only), stored as sha256 in
//                   refresh_sessions. Rotated on every refresh; the old one is revoked. Presenting a
//                   revoked token again (outside a short race window) revokes the whole family.
//   family        : one signed-in device. Sign out = revoke the family. Every API request checks the
//                   family is still active, so revocation takes effect immediately.
// ---------------------------------------------------------------------------------------------

export const ACCESS_COOKIE = "as_at";
export const REFRESH_COOKIE = "as_rt";
export const PENDING_COOKIE = "as_pending";
export const ACCESS_TTL_SEC = 15 * 60;
export const REFRESH_DAYS = 7;
export const REMEMBER_DAYS = 30;
/** Two tabs refreshing at the same moment both present the same token; tolerate that briefly. */
export const ROTATION_GRACE_MS = 20_000;

export interface AuthUser {
  id: number;
  name: string;
  email: string;
  role: Role;
  phone: string | null;
  notifyVia: NotifyVia;
  siteIds: number[]; // effective site access (admins: all sites)
  sessionId: string; // refresh-token family id (= this device's session)
  lastLoginAt: string | null;
  accessExp: number; // epoch seconds
}

export const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");
export const randomToken = (bytes = 32) => randomBytes(bytes).toString("base64url");

export const hashPassword = hashPw;

/** Checks a password; for a missing hash it still spends the same time (no timing oracle). */
export async function verifyPassword(pw: string, hash: string | null): Promise<boolean> {
  if (!hash) {
    await dummyVerify(pw);
    return false;
  }
  return (await verifyPasswordHash(pw, hash)).ok;
}

/**
 * Client IP for rate limits and audit. Without a reverse proxy, Next passes a client-supplied
 * X-Forwarded-For through unchanged, so only the last hop is used (the one a proxy appends).
 * Deploy behind a proxy that overwrites X-Forwarded-For for trustworthy per-IP limits.
 */
export function clientIp(req: NextRequest) {
  const xff = req.headers.get("x-forwarded-for");
  if (!xff) return "local";
  const parts = xff.split(",").map((s) => s.trim()).filter(Boolean);
  return (parts[parts.length - 1] ?? "local").slice(0, 64);
}

const cookieBase = () => ({ httpOnly: true, sameSite: "strict" as const, secure: process.env.NODE_ENV === "production" });

export interface IssuedSession {
  access: string;
  refresh?: string; // absent when only a new access token was issued (rotation race)
  remember: boolean;
  familyId: string;
  userId: number;
}

export function issueAccessToken(userId: number, familyId: string, now = Date.now()) {
  return signToken("at", { uid: userId, fid: familyId }, ACCESS_TTL_SEC, now);
}

function refreshExpiry(remember: boolean) {
  return new Date(Date.now() + (remember ? REMEMBER_DAYS : REFRESH_DAYS) * 86400_000);
}

/** New sign-in: new family, first refresh token, first access token. */
export async function startSession(userId: number, remember: boolean, req: NextRequest): Promise<IssuedSession> {
  const familyId = randomUUID();
  const refresh = randomToken();
  await q(
    `INSERT INTO refresh_sessions(user_id, family_id, token_hash, remember, user_agent, ip, expires_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7)`,
    [userId, familyId, sha256(refresh), remember, req.headers.get("user-agent")?.slice(0, 300) ?? null, clientIp(req), refreshExpiry(remember)],
  );
  return { access: issueAccessToken(userId, familyId), refresh, remember, familyId, userId };
}

export function setAuthCookies(res: NextResponse, s: IssuedSession) {
  res.cookies.set({ ...cookieBase(), name: ACCESS_COOKIE, value: s.access, path: "/", maxAge: ACCESS_TTL_SEC });
  if (s.refresh) {
    res.cookies.set({
      ...cookieBase(),
      name: REFRESH_COOKIE,
      value: s.refresh,
      path: "/api/auth",
      // Without "Remember me" the cookie ends with the browser session (server-side limit: 7 days).
      ...(s.remember ? { maxAge: REMEMBER_DAYS * 86400 } : {}),
    });
  }
}

export function clearAuthCookies(res: NextResponse) {
  res.cookies.set({ ...cookieBase(), name: ACCESS_COOKIE, value: "", path: "/", maxAge: 0 });
  res.cookies.set({ ...cookieBase(), name: REFRESH_COOKIE, value: "", path: "/api/auth", maxAge: 0 });
  res.cookies.set({ ...cookieBase(), name: PENDING_COOKIE, value: "", path: "/api/auth", maxAge: 0 });
}

// ---- Refresh-token rotation ----

export interface RefreshRow {
  id: number;
  user_id: number;
  family_id: string;
  remember: boolean;
  last_used_at: Date;
  expires_at: Date;
  revoked_at: Date | null;
  revoke_reason: string | null;
  family_active: boolean;
  user_status: string;
}

export type RefreshDecision = "rotate" | "grace" | "reuse" | "expired" | "idle" | "inactive" | "invalid";

/** Pure decision for a presented refresh token (unit-tested). */
export function decideRefresh(row: RefreshRow | null, now: number, idleTimeoutMs: number): RefreshDecision {
  if (!row) return "invalid";
  if (row.revoked_at) {
    // The same token presented twice within seconds by our own tabs is a race, not theft.
    const benign = row.revoke_reason === "rotated" && row.family_active && now - row.revoked_at.getTime() < ROTATION_GRACE_MS;
    return benign ? "grace" : row.revoke_reason === "rotated" ? "reuse" : "invalid";
  }
  if (row.expires_at.getTime() <= now) return "expired";
  if (row.user_status !== "active") return "inactive";
  if (!row.remember && now - row.last_used_at.getTime() > idleTimeoutMs) return "idle";
  return "rotate";
}

export type RefreshResult = { ok: true; session: IssuedSession } | { ok: false; reason: RefreshDecision; userId?: number };

export async function refreshSession(raw: string | undefined, req: NextRequest): Promise<RefreshResult> {
  if (!raw || raw.length > 200) return { ok: false, reason: "invalid" };
  const row = await q1<RefreshRow>(
    `SELECT r.id, r.user_id, r.family_id, r.remember, r.last_used_at, r.expires_at, r.revoked_at, r.revoke_reason, u.status user_status,
            EXISTS (SELECT 1 FROM refresh_sessions x WHERE x.family_id = r.family_id AND x.revoked_at IS NULL AND x.expires_at > now()) family_active
       FROM refresh_sessions r JOIN users u ON u.id = r.user_id WHERE r.token_hash = $1`,
    [sha256(raw)],
  );
  const sec = await getSetting("security");
  const decision = decideRefresh(row, Date.now(), sec.sessionTimeoutMin * 60_000);
  if (decision === "grace") return { ok: true, session: { access: issueAccessToken(row!.user_id, row!.family_id), remember: row!.remember, familyId: row!.family_id, userId: row!.user_id } };
  if (decision === "reuse") {
    await revokeFamily(row!.family_id, "reuse_detected", row!.user_id);
    return { ok: false, reason: "reuse", userId: row!.user_id };
  }
  if (decision === "expired" || decision === "idle" || decision === "inactive") {
    await revokeFamily(row!.family_id, decision, row!.user_id);
    return { ok: false, reason: decision, userId: row!.user_id };
  }
  if (decision !== "rotate") return { ok: false, reason: decision };

  const next = randomToken();
  const rotated = await tx(async (c) => {
    const old = await c.query("UPDATE refresh_sessions SET revoked_at = now(), revoke_reason = 'rotated' WHERE id = $1 AND revoked_at IS NULL RETURNING id", [row!.id]);
    if (old.rowCount !== 1) return false; // a concurrent request rotated it first
    const ins = await c.query<{ id: number }>(
      `INSERT INTO refresh_sessions(user_id, family_id, token_hash, remember, user_agent, ip, expires_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id`,
      [row!.user_id, row!.family_id, sha256(next), row!.remember, req.headers.get("user-agent")?.slice(0, 300) ?? null, clientIp(req), refreshExpiry(row!.remember)],
    );
    await c.query("UPDATE refresh_sessions SET replaced_by = $2 WHERE id = $1", [row!.id, ins.rows[0].id]);
    return true;
  });
  const session: IssuedSession = { access: issueAccessToken(row!.user_id, row!.family_id), remember: row!.remember, familyId: row!.family_id, userId: row!.user_id };
  if (rotated) session.refresh = next;
  return { ok: true, session };
}

// ---- Request authentication ----

export type AuthResult = { ok: true; user: AuthUser } | { ok: false; reason: "missing" | "expired" | "invalid" | "revoked" };

export async function authenticate(req: NextRequest): Promise<AuthResult> {
  const raw = req.cookies.get(ACCESS_COOKIE)?.value;
  if (!raw) return { ok: false, reason: "missing" };
  const v = verifyToken<{ uid: number; fid: string }>(raw, "at");
  if (!v.ok) return { ok: false, reason: v.reason };
  const { uid, fid } = v.data;
  const row = await q1<{ uid: number; name: string; email: string; role: Role; phone: string | null; notify_via: NotifyVia; last_login_at: Date | null; rid: number; last_used_at: Date }>(
    `SELECT u.id uid, u.name, u.email, u.role, u.phone, u.notify_via, u.last_login_at, r.id rid, r.last_used_at
       FROM users u JOIN refresh_sessions r ON r.user_id = u.id
      WHERE u.id = $1 AND u.status = 'active' AND r.family_id = $2 AND r.revoked_at IS NULL AND r.expires_at > now()
      LIMIT 1`,
    [uid, fid],
  );
  if (!row) return { ok: false, reason: "revoked" };
  // Activity tracking for the idle timeout (at most one write per minute per device).
  if (Date.now() - row.last_used_at.getTime() > 60_000) await q("UPDATE refresh_sessions SET last_used_at = now() WHERE id = $1", [row.rid]);
  return {
    ok: true,
    user: {
      id: row.uid,
      name: row.name,
      email: row.email,
      role: row.role,
      phone: row.phone,
      notifyVia: row.notify_via,
      siteIds: await siteIdsFor(row.uid, row.role),
      sessionId: fid,
      lastLoginAt: row.last_login_at?.toISOString() ?? null,
      accessExp: v.data.exp,
    },
  };
}

export async function getSessionUser(req: NextRequest): Promise<AuthUser | null> {
  const r = await authenticate(req);
  return r.ok ? r.user : null;
}

export async function siteIdsFor(userId: number, role: Role): Promise<number[]> {
  if (role === "admin") return (await q<{ id: number }>("SELECT id FROM sites WHERE archived_at IS NULL ORDER BY id")).map((r) => r.id);
  return (await q<{ site_id: number }>("SELECT us.site_id FROM user_sites us JOIN sites s ON s.id = us.site_id WHERE us.user_id = $1 AND s.archived_at IS NULL ORDER BY us.site_id", [userId])).map((r) => r.site_id);
}

// ---- Revocation ----

export async function revokeFamily(familyId: string, reason: string, userId?: number) {
  const r = await q<{ user_id: number }>(
    "UPDATE refresh_sessions SET revoked_at = now(), revoke_reason = $2 WHERE family_id = $1 AND revoked_at IS NULL RETURNING user_id",
    [familyId, reason],
  );
  const uid = userId ?? r[0]?.user_id;
  if (uid) publish({ type: "session-revoked", userId: uid, familyId });
  return r.length;
}

/** Revoke all of a user's sessions, optionally keeping one (the current device). */
export async function revokeSessions(userId: number, exceptFamilyId?: string, reason = "revoked") {
  const r = await q<{ family_id: string }>(
    `UPDATE refresh_sessions SET revoked_at = now(), revoke_reason = $3
      WHERE user_id = $1 AND revoked_at IS NULL AND ($2::uuid IS NULL OR family_id <> $2::uuid) RETURNING family_id`,
    [userId, exceptFamilyId ?? null, reason],
  );
  const families = [...new Set(r.map((x) => x.family_id))];
  if (exceptFamilyId) for (const f of families) publish({ type: "session-revoked", userId, familyId: f });
  else publish({ type: "session-revoked", userId });
  return families.length;
}

// ---- Pending-approval cookie (lets /pending show the request without granting a session) ----

export function pendingToken(userId: number) {
  return signToken("pending", { uid: userId }, 30 * 60);
}
export function setPendingCookie(res: NextResponse, userId: number) {
  res.cookies.set({ ...cookieBase(), name: PENDING_COOKIE, value: pendingToken(userId), path: "/api/auth", maxAge: 30 * 60 });
}
export function pendingUserId(req: NextRequest): number | null {
  const v = verifyToken<{ uid: number }>(req.cookies.get(PENDING_COOKIE)?.value, "pending");
  return v.ok ? v.data.uid : null;
}
