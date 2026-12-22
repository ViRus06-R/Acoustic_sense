import { describe, expect, it } from "vitest";
import { checkPasswordPolicy, passwordStrength, DEFAULT_POLICY } from "@/lib/shared/password";
import { RateLimiter } from "@/lib/server/ratelimit";
import { evaluateToken } from "@/lib/server/auth";
import { checkAdminChange } from "@/lib/server/users";
import { SETTINGS_SCHEMAS, DEFAULT_SETTINGS } from "@/lib/shared/settings-schema";
import { inQuietHours } from "@/lib/server/notify";

describe("password policy", () => {
  it("enforces length, number and symbol", () => {
    expect(checkPasswordPolicy("short1!", DEFAULT_POLICY).ok).toBe(false);
    expect(checkPasswordPolicy("longenoughpassword", DEFAULT_POLICY).ok).toBe(false);
    expect(checkPasswordPolicy("longenough123", DEFAULT_POLICY).ok).toBe(false);
    expect(checkPasswordPolicy("Turbine#Check-2026", DEFAULT_POLICY).ok).toBe(true);
  });
  it("follows the configured policy", () => {
    const relaxed = { minLength: 8, requireNumber: false, requireSymbol: false };
    expect(checkPasswordPolicy("abcdefghjk", relaxed).ok).toBe(true); // 10 = hard floor
    expect(checkPasswordPolicy("abcdefgh", relaxed).ok).toBe(false);
    expect(checkPasswordPolicy("a".repeat(129), relaxed).ok).toBe(false);
  });
  it("rates strength", () => {
    expect(passwordStrength("password").score).toBeLessThanOrEqual(1);
    expect(passwordStrength("Tr0ub4dor&3-horse").score).toBe(4);
  });
});

describe("rate limiting", () => {
  it("allows 5 requests per window and blocks the 6th", () => {
    const rl = new RateLimiter(5, 3600_000);
    const t = 1_000_000;
    for (let i = 0; i < 5; i++) expect(rl.hit("ip", t + i)).toBe(true);
    expect(rl.hit("ip", t + 10)).toBe(false);
    expect(rl.hit("other-ip", t + 10)).toBe(true);
  });
  it("allows again after the window passes", () => {
    const rl = new RateLimiter(2, 1000);
    expect(rl.hit("k", 0)).toBe(true);
    expect(rl.hit("k", 1)).toBe(true);
    expect(rl.hit("k", 2)).toBe(false);
    expect(rl.hit("k", 1001)).toBe(true);
  });
});

describe("one-time token expiry and reuse", () => {
  const now = new Date("2026-11-24T10:00:00Z");
  const row = { id: 1, user_id: 7, purpose: "reset", expires_at: new Date(now.getTime() + 3600_000), used_at: null as Date | null, name: "Faaiz Khan", email: "f@x", status: "active" };
  it("accepts a fresh unused token", () => {
    expect(evaluateToken(row, "reset", now)).toMatchObject({ ok: true, userId: 7 });
  });
  it("rejects an expired token", () => {
    expect(evaluateToken({ ...row, expires_at: new Date(now.getTime() - 1) }, "reset", now)).toEqual({ ok: false, reason: "expired" });
  });
  it("rejects a reused token", () => {
    expect(evaluateToken({ ...row, used_at: new Date(now.getTime() - 60_000) }, "reset", now)).toEqual({ ok: false, reason: "used" });
  });
  it("rejects unknown tokens, wrong purpose and disabled users", () => {
    expect(evaluateToken(null, "reset", now)).toEqual({ ok: false, reason: "invalid" });
    expect(evaluateToken(row, "set", now)).toEqual({ ok: false, reason: "invalid" });
    expect(evaluateToken({ ...row, status: "disabled" }, "reset", now)).toEqual({ ok: false, reason: "invalid" });
  });
});

describe("last-admin protection", () => {
  const base = { actorId: 1, targetId: 2, targetRole: "admin" as const, targetStatus: "active" as const, newRole: "admin" as const, newStatus: "active" as const, activeAdminCount: 2 };
  it("lets an admin demote another admin when another admin remains", () => {
    expect(checkAdminChange({ ...base, newRole: "engineer" })).toBeNull();
  });
  it("blocks demoting or disabling the last admin", () => {
    expect(checkAdminChange({ ...base, newRole: "viewer", activeAdminCount: 1 })).toMatch(/last remaining Admin/);
    expect(checkAdminChange({ ...base, newStatus: "disabled", activeAdminCount: 1 })).toMatch(/last remaining Admin/);
  });
  it("blocks an admin removing their own role or disabling themselves", () => {
    expect(checkAdminChange({ ...base, targetId: 1, newRole: "engineer" })).toMatch(/own Admin role/);
    expect(checkAdminChange({ ...base, targetId: 1, newStatus: "disabled" })).toMatch(/disable your own/);
  });
  it("ignores changes that keep the admin active", () => {
    expect(checkAdminChange({ ...base, activeAdminCount: 1 })).toBeNull();
    expect(checkAdminChange({ ...base, targetRole: "engineer", newRole: "viewer", activeAdminCount: 1 })).toBeNull();
  });
});

describe("settings validation", () => {
  it("accepts the defaults for every section", () => {
    for (const [k, schema] of Object.entries(SETTINGS_SCHEMAS)) {
      expect(schema.safeParse(DEFAULT_SETTINGS[k as keyof typeof DEFAULT_SETTINGS]).success, k).toBe(true);
    }
  });
  it("rejects out-of-range detection values with field paths", () => {
    const r = SETTINGS_SCHEMAS.detection.safeParse({ ...DEFAULT_SETTINGS.detection, heartbeatTimeoutSec: 5, persistenceWindows: 0 });
    expect(r.success).toBe(false);
    const paths = r.error!.issues.map((i) => i.path.join("."));
    expect(paths).toContain("heartbeatTimeoutSec");
    expect(paths).toContain("persistenceWindows");
  });
  it("rejects unknown keys, bad hosts, bad timezones and bad quiet hours", () => {
    expect(SETTINGS_SCHEMAS.detection.safeParse({ ...DEFAULT_SETTINGS.detection, hacker: 1 }).success).toBe(false);
    expect(SETTINGS_SCHEMAS.broker.safeParse({ ...DEFAULT_SETTINGS.broker, host: "evil host;rm" }).success).toBe(false);
    expect(SETTINGS_SCHEMAS.general.safeParse({ ...DEFAULT_SETTINGS.general, timezone: "Mars/Olympus" }).success).toBe(false);
    expect(SETTINGS_SCHEMAS.notifications.safeParse({ ...DEFAULT_SETTINGS.notifications, quietHours: { enabled: true, start: "25:00", end: "07:00" } }).success).toBe(false);
  });
  it("computes quiet hours across midnight", () => {
    const qh = { enabled: true, start: "22:00", end: "07:00" };
    expect(inQuietHours(qh, "UTC", new Date("2026-11-24T23:30:00Z"))).toBe(true);
    expect(inQuietHours(qh, "UTC", new Date("2026-11-24T06:59:00Z"))).toBe(true);
    expect(inQuietHours(qh, "UTC", new Date("2026-11-24T12:00:00Z"))).toBe(false);
    expect(inQuietHours({ ...qh, enabled: false }, "UTC", new Date("2026-11-24T23:30:00Z"))).toBe(false);
  });
});

describe("password policy: blocklist and personal data", () => {
  it("rejects common passwords, also padded with digits and symbols", async () => {
    const { isCommonPassword } = await import("@/lib/shared/password");
    expect(isCommonPassword("password")).toBe(true);
    expect(isCommonPassword("Password123!")).toBe(true);
    expect(isCommonPassword("1234567890")).toBe(true);
    expect(isCommonPassword("Gearbox&Bearing-77")).toBe(false);
    expect(checkPasswordPolicy("Welcome#2026!", DEFAULT_POLICY).ok).toBe(false);
  });
  it("rejects passwords containing the name or email, and never allows fewer than 10 characters", () => {
    const ctx = { email: "sara.malik@wahplant.pk", name: "Sara Malik" };
    expect(checkPasswordPolicy("Malik#Plant-2026", DEFAULT_POLICY, ctx).ok).toBe(false);
    expect(checkPasswordPolicy("sara.malik#2026X", DEFAULT_POLICY, ctx).ok).toBe(false);
    expect(checkPasswordPolicy("Gearbox&Bearing-77", DEFAULT_POLICY, ctx).ok).toBe(true);
    expect(checkPasswordPolicy("Ab#1defgh", { minLength: 8, requireNumber: true, requireSymbol: true }).ok).toBe(false); // 9 chars < floor of 10
  });
});

describe("password hashing", () => {
  it("argon2id round trip, wrong password fails, legacy bcrypt verifies and is flagged for rehash", async () => {
    const { hashPassword, verifyPasswordHash } = await import("@/lib/server/password-hash");
    const h = await hashPassword("Gearbox&Bearing-77");
    expect(h).toMatch(/^\$argon2id\$v=19\$m=19456,t=2,p=1\$/);
    expect(await verifyPasswordHash("Gearbox&Bearing-77", h)).toEqual({ ok: true, needsRehash: false });
    expect((await verifyPasswordHash("gearbox&bearing-77", h)).ok).toBe(false);
    const bcrypt = (await import("bcryptjs")).default;
    const legacy = await bcrypt.hash("Legacy#Pass-2026", 4);
    expect(await verifyPasswordHash("Legacy#Pass-2026", legacy)).toEqual({ ok: true, needsRehash: true });
    expect((await verifyPasswordHash("x", "not-a-hash")).ok).toBe(false);
  });
});

describe("signed tokens", () => {
  it("rejects tampering, wrong purpose and expiry", async () => {
    const { signToken, verifyToken } = await import("@/lib/server/signed");
    const t = signToken("at", { uid: 1, fid: "f" }, 60);
    expect(verifyToken(t, "at").ok).toBe(true);
    const [body, sig] = t.split(".");
    const forged = Buffer.from(JSON.stringify({ uid: 2, fid: "f", p: "at", iat: 0, exp: 9e9 })).toString("base64url");
    expect(verifyToken(`${forged}.${sig}`, "at")).toEqual({ ok: false, reason: "invalid" });
    expect(verifyToken(`${body}.${sig.slice(0, -1)}A`, "at").ok).toBe(false);
    expect(verifyToken(t, "pending")).toEqual({ ok: false, reason: "invalid" });
    expect(verifyToken(signToken("at", {}, 60, Date.now() - 120_000), "at")).toEqual({ ok: false, reason: "expired" });
  });
});

describe("refresh-token decision", () => {
  const now = Date.now();
  const row = { id: 1, user_id: 1, family_id: "f", remember: false, last_used_at: new Date(now - 60_000), expires_at: new Date(now + 86400_000), revoked_at: null, revoke_reason: null, family_active: true, user_status: "active" };
  it("rotates a valid token", async () => {
    const { decideRefresh } = await import("@/lib/server/auth");
    expect(decideRefresh(row, now, 3600_000)).toBe("rotate");
    expect(decideRefresh(null, now, 3600_000)).toBe("invalid");
  });
  it("treats an immediate second use as a race, a later one as theft", async () => {
    const { decideRefresh } = await import("@/lib/server/auth");
    expect(decideRefresh({ ...row, revoked_at: new Date(now - 2000), revoke_reason: "rotated" }, now, 3600_000)).toBe("grace");
    expect(decideRefresh({ ...row, revoked_at: new Date(now - 60_000), revoke_reason: "rotated" }, now, 3600_000)).toBe("reuse");
    expect(decideRefresh({ ...row, revoked_at: new Date(now - 2000), revoke_reason: "rotated", family_active: false }, now, 3600_000)).toBe("reuse");
    expect(decideRefresh({ ...row, revoked_at: new Date(now - 2000), revoke_reason: "signed_out" }, now, 3600_000)).toBe("invalid");
  });
  it("enforces expiry, idle timeout (unless remembered) and account status", async () => {
    const { decideRefresh } = await import("@/lib/server/auth");
    expect(decideRefresh({ ...row, expires_at: new Date(now - 1) }, now, 3600_000)).toBe("expired");
    expect(decideRefresh({ ...row, last_used_at: new Date(now - 7200_000) }, now, 3600_000)).toBe("idle");
    expect(decideRefresh({ ...row, remember: true, last_used_at: new Date(now - 7200_000) }, now, 3600_000)).toBe("rotate");
    expect(decideRefresh({ ...row, user_status: "disabled" }, now, 3600_000)).toBe("inactive");
  });
});

describe("sign-up bot checks and domain allowlist", () => {
  it("flags honeypot, too-fast and forged form tokens", async () => {
    const { looksLikeBot, issueFormToken } = await import("@/lib/server/signup");
    const t = issueFormToken(Date.now() - 10_000);
    expect(looksLikeBot({ formToken: t })).toBeNull();
    expect(looksLikeBot({ formToken: t, website: "x" })).toBe("honeypot");
    expect(looksLikeBot({ formToken: issueFormToken() })).toBe("too_fast");
    expect(looksLikeBot({ formToken: "abc.def" })).toBe("form_token");
  });
  it("matches whole domains only", async () => {
    const { domainAllowed } = await import("@/lib/server/signup");
    expect(domainAllowed("a@wahplant.pk", [])).toBe(true);
    expect(domainAllowed("a@WahPlant.pk", ["wahplant.pk"])).toBe(true);
    expect(domainAllowed("a@evilwahplant.pk", ["wahplant.pk"])).toBe(false);
    expect(domainAllowed("a@wahplant.pk.evil.com", ["wahplant.pk"])).toBe(false);
  });
});

describe("real-time event filter", () => {
  it("delivers only the user's sites, own notifications and admin-only events to admins", async () => {
    const { allowEvent } = await import("@/lib/server/realtime");
    const eng = { id: 5, role: "engineer", siteIds: [1] };
    const adm = { id: 1, role: "admin", siteIds: [1, 2] };
    expect(allowEvent({ type: "machine", machineId: 1, siteId: 1, status: "x", score: 0 }, eng)).toBe(true);
    expect(allowEvent({ type: "machine", machineId: 2, siteId: 2, status: "x", score: 0 }, eng)).toBe(false);
    expect(allowEvent({ type: "notification", userId: 1, title: "", body: "", severity: "", alertId: null }, eng)).toBe(false);
    expect(allowEvent({ type: "notification", userId: 5, title: "", body: "", severity: "", alertId: null }, eng)).toBe(true);
    expect(allowEvent({ type: "access-requests", adminOnly: true }, eng)).toBe(false);
    expect(allowEvent({ type: "access-requests", adminOnly: true }, adm)).toBe(true);
    expect(allowEvent({ type: "session-revoked", userId: 1 }, eng)).toBe(false);
  });
});
