import { NextResponse } from "next/server";
import { z } from "zod";
import { q, q1 } from "@/lib/server/db";
import { publicRoute, body } from "@/lib/server/http";
import { clientIp, hashPassword, setAuthCookies, setPendingCookie, startSession, verifyPassword } from "@/lib/server/auth";
import { verifyPasswordHash } from "@/lib/server/password-hash";
import { getSetting } from "@/lib/server/settings";
import { limiter } from "@/lib/server/ratelimit";
import { audit } from "@/lib/server/audit";

const schema = z.object({ email: z.string().trim().max(254), password: z.string().max(200), remember: z.boolean().optional() });

// Attempt counters for unknown emails, so lockout behaviour does not reveal whether an account exists.
type G = typeof globalThis & { __asGhostAttempts?: Map<string, { n: number; until: number }> };
const g = globalThis as G;
const ghosts = () => {
  g.__asGhostAttempts ??= new Map();
  if (g.__asGhostAttempts.size > 10_000) g.__asGhostAttempts.clear();
  return g.__asGhostAttempts;
};

/** "N attempts left" is only shown near the limit, identically for known and unknown emails. */
const SHOW_ATTEMPTS_AT = 2;

const STATUS_MESSAGES: Record<string, { status: number; error: string }> = {
  pending_verification: { status: 403, error: "Please verify your email. We sent you a link when you requested access." },
  pending_approval: { status: 403, error: "Your request is waiting for administrator approval." },
  rejected: { status: 403, error: "Your request was not approved." },
  disabled: { status: 403, error: "Account disabled. Contact your administrator." },
};

export const POST = publicRoute(async (req) => {
  const ip = clientIp(req);
  if (!limiter("login-ip", 30, 15 * 60_000).hit(ip)) {
    return NextResponse.json({ error: "Too many sign-in attempts from this network. Try again in 15 minutes." }, { status: 429 });
  }
  const { email, password, remember } = await body(req, schema);
  const sec = await getSetting("security");
  const generic = (left: number) =>
    NextResponse.json({ error: "Invalid email or password.", ...(left <= SHOW_ATTEMPTS_AT ? { attemptsLeft: left } : {}) }, { status: 401 });
  const locked = (until: number) => NextResponse.json({ error: "Account locked.", lockedUntil: new Date(until).toISOString() }, { status: 423 });

  const user = await q1<{ id: number; name: string; password_hash: string | null; status: string; failed_attempts: number; locked_until: Date | null }>(
    "SELECT id, name, password_hash, status, failed_attempts, locked_until FROM users WHERE lower(email) = lower($1)",
    [email],
  );

  if (!user) {
    await verifyPassword(password, null); // same work as a real check
    const key = email.toLowerCase();
    const gh = ghosts().get(key) ?? { n: 0, until: 0 };
    if (gh.until > Date.now()) return locked(gh.until);
    gh.n++;
    await audit(null, "auth.login_failed", email, { ip, reason: "unknown_email" });
    if (gh.n >= sec.lockoutAttempts) {
      gh.n = 0;
      gh.until = Date.now() + sec.lockoutMinutes * 60_000;
      ghosts().set(key, gh);
      return locked(gh.until);
    }
    ghosts().set(key, gh);
    return generic(sec.lockoutAttempts - gh.n);
  }

  if (user.locked_until && user.locked_until.getTime() > Date.now()) {
    await verifyPassword(password, null);
    return locked(user.locked_until.getTime());
  }

  const check = user.password_hash ? await verifyPasswordHash(password, user.password_hash) : (await verifyPassword(password, null), { ok: false, needsRehash: false });
  if (!check.ok) {
    const attempts = user.failed_attempts + 1;
    if (attempts >= sec.lockoutAttempts) {
      const until = new Date(Date.now() + sec.lockoutMinutes * 60_000);
      await q("UPDATE users SET failed_attempts = 0, locked_until = $2 WHERE id = $1", [user.id, until]);
      await audit({ id: user.id, name: user.name }, "auth.locked", email, { ip, minutes: sec.lockoutMinutes });
      return locked(until.getTime());
    }
    await q("UPDATE users SET failed_attempts = $2 WHERE id = $1", [user.id, attempts]);
    await audit({ id: user.id, name: user.name }, "auth.login_failed", email, { ip, attempts });
    return generic(sec.lockoutAttempts - attempts);
  }

  // Correct password from here on: counters reset, and the account state may be named.
  await q("UPDATE users SET failed_attempts = 0, locked_until = NULL WHERE id = $1", [user.id]);
  if (check.needsRehash) await q("UPDATE users SET password_hash = $2 WHERE id = $1", [user.id, await hashPassword(password)]);

  if (user.status !== "active") {
    const m = STATUS_MESSAGES[user.status] ?? STATUS_MESSAGES.disabled;
    await audit({ id: user.id, name: user.name }, "auth.login_blocked", email, { ip, status: user.status });
    const res = NextResponse.json({ error: m.error, code: user.status }, { status: m.status });
    if (user.status === "pending_approval") setPendingCookie(res, user.id);
    return res;
  }

  await q("UPDATE users SET last_login_at = now() WHERE id = $1", [user.id]);
  const s = await startSession(user.id, !!remember, req);
  await audit({ id: user.id, name: user.name }, "auth.login", email, { ip, remember: !!remember });
  const res = NextResponse.json({ ok: true });
  setAuthCookies(res, s);
  return res;
});
