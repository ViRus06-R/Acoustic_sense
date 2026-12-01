import { createHash, randomBytes } from "node:crypto";
import { z } from "zod";
import type { PoolClient } from "pg";
import { q, q1, tx } from "./db";
import { getSetting } from "./settings";
import { hashPassword } from "./password-hash";
import { signToken, verifyToken } from "./signed";
import { sendAlreadyRegistered, sendNewRequestToAdmin, sendVerifyEmail } from "./auth-mail";
import { audit } from "./audit";
import { publish } from "./realtime";
import { policyError } from "@/lib/shared/password";

// Self-registration ("Request access"). Rules enforced here, not in the UI:
//  - the account is created as a Viewer with NO site access, status pending_verification;
//  - requested sites / invite role are suggestions for the approving Admin only;
//  - the response is identical whether or not the email already has an account.

export const MIN_FILL_MS = 3000;
export const MAX_FILL_MS = 2 * 3600_000;

export const signupSchema = z.object({
  name: z.string().trim().min(2, "At least 2 characters").max(80, "At most 80 characters"),
  email: z.string().trim().toLowerCase().max(254).email("Enter a valid work email"),
  password: z.string().max(200),
  sites: z.array(z.number().int().positive()).max(50).default([]),
  note: z.string().trim().max(300, "At most 300 characters").default(""),
  ack: z.literal(true, { error: "Please confirm you understand access is logged" }),
  inviteCode: z.string().trim().max(64).optional(),
  website: z.string().max(200).optional(), // honeypot: real users never see or fill it
  formToken: z.string().max(500),
});
export type SignupInput = z.infer<typeof signupSchema>;

export const SIGNUP_OK = { ok: true, message: "Check your email to continue." } as const;

export function issueFormToken(now = Date.now()) {
  return signToken("signup-form", { n: randomBytes(6).toString("base64url") }, MAX_FILL_MS / 1000, now);
}

/** Bot heuristics (pure, unit-tested): honeypot filled, or the form was submitted implausibly fast. */
export function looksLikeBot(input: { website?: string; formToken: string }, now = Date.now()): string | null {
  if (input.website) return "honeypot";
  const v = verifyToken<{ iat: number }>(input.formToken, "signup-form", now);
  if (!v.ok) return v.reason === "expired" ? "form_expired" : "form_token";
  if (now - v.data.iat * 1000 < MIN_FILL_MS) return "too_fast";
  return null;
}

export function domainAllowed(email: string, allowed: string[]) {
  if (!allowed.length) return true;
  const domain = email.split("@")[1]?.toLowerCase() ?? "";
  return allowed.some((d) => domain === d);
}

const sha = (s: string) => createHash("sha256").update(s).digest("hex");

/** Human-friendly invite code, e.g. "K7QH-M2XP-9RTD". */
export function newInviteCode() {
  const alphabet = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
  const b = randomBytes(12);
  const chars = [...b].map((x) => alphabet[x % alphabet.length]).join("");
  return `${chars.slice(0, 4)}-${chars.slice(4, 8)}-${chars.slice(8, 12)}`;
}
export const inviteHash = (code: string) => sha(code.trim().toUpperCase().replace(/[^A-Z0-9]/g, ""));

async function findInvite(code: string, email: string, c?: PoolClient) {
  const sql = `SELECT id, email FROM invites WHERE code_hash = $1 AND used_at IS NULL AND revoked_at IS NULL AND expires_at > now() ${c ? "FOR UPDATE" : ""}`;
  const row = c ? (await c.query<{ id: number; email: string | null }>(sql, [inviteHash(code)])).rows[0] : await q1<{ id: number; email: string | null }>(sql, [inviteHash(code)]);
  if (!row) return null;
  if (row.email && row.email.toLowerCase() !== email.toLowerCase()) return null;
  return row;
}

export class SignupError extends Error {
  constructor(
    message: string,
    public fields?: Record<string, string>,
  ) {
    super(message);
  }
}

/**
 * Returns normally for every accepted submission (new or existing email). Throws SignupError only for
 * problems the user can fix that do not depend on whether the email exists.
 */
export async function requestAccess(input: SignupInput, ip: string): Promise<void> {
  const sec = await getSetting("security");
  if (!domainAllowed(input.email, sec.allowedDomains)) {
    throw new SignupError("Sign-up is not available for this email address. Ask your administrator for access.", { email: "This email address cannot be used to sign up" });
  }
  const pwErr = policyError(input.password, sec, { email: input.email, name: input.name });
  if (pwErr) throw new SignupError("Password does not meet the policy.", { password: pwErr });
  if (sec.selfRegistration === "invite") {
    if (!input.inviteCode || !(await findInvite(input.inviteCode, input.email))) {
      throw new SignupError("This invite code is invalid or has expired.", { inviteCode: "Invalid or expired invite code" });
    }
  }

  // Hash first in every branch so a duplicate email takes as long as a new one.
  const hash = await hashPassword(input.password);
  const existing = await q1<{ id: number; name: string; email: string; status: string }>("SELECT id, name, email, status FROM users WHERE lower(email) = lower($1)", [input.email]);
  if (existing) {
    await onExistingEmail(existing, ip);
    return;
  }
  const validSites = (await q<{ id: number }>("SELECT id FROM sites WHERE id = ANY($1) AND archived_at IS NULL", [input.sites])).map((r) => r.id);
  let user: { id: number; name: string; email: string } | null = null;
  try {
    user = await tx(async (c) => {
      const invite = sec.selfRegistration === "invite" ? await findInvite(input.inviteCode!, input.email, c) : null;
      if (sec.selfRegistration === "invite" && !invite) throw new SignupError("This invite code is invalid or has expired.", { inviteCode: "Invalid or expired invite code" });
      // Role is always Viewer and no user_sites rows are written: signup grants nothing by itself.
      const u = await c.query<{ id: number }>(
        `INSERT INTO users(name, email, password_hash, role, status, created_via) VALUES ($1,$2,$3,'viewer','pending_verification',$4) RETURNING id`,
        [input.name, input.email, hash, invite ? "invite" : "signup"],
      );
      const id = u.rows[0].id;
      await c.query("INSERT INTO signup_requests(user_id, note, requested_sites, invite_id, ip) VALUES ($1,$2,$3,$4,$5)", [id, input.note, validSites, invite?.id ?? null, ip]);
      if (invite) await c.query("UPDATE invites SET used_by = $2, used_at = now() WHERE id = $1", [invite.id, id]);
      return { id, name: input.name, email: input.email };
    });
  } catch (e) {
    if ((e as { code?: string }).code === "23505") {
      // Lost a race with another signup for the same email: behave exactly like a duplicate.
      const ex = await q1<{ id: number; name: string; email: string; status: string }>("SELECT id, name, email, status FROM users WHERE lower(email) = lower($1)", [input.email]);
      if (ex) await onExistingEmail(ex, ip);
      return;
    }
    throw e;
  }
  await sendVerifyEmail(user);
  await audit({ id: user.id, name: user.name }, "auth.signup_requested", user.email, { ip, requestedSites: validSites, invite: sec.selfRegistration === "invite" });
}

async function onExistingEmail(u: { id: number; name: string; email: string; status: string }, ip: string) {
  if (u.status === "pending_verification") await sendVerifyEmail(u);
  else await sendAlreadyRegistered(u);
  await audit(null, "auth.signup_duplicate", u.email, { ip });
}

export async function resendVerification(email: string) {
  const u = await q1<{ id: number; name: string; email: string; status: string }>("SELECT id, name, email, status FROM users WHERE lower(email) = lower($1)", [email]);
  if (u?.status === "pending_verification") await sendVerifyEmail(u);
}

/** After a successful verify: tell every active Admin (in-app + email). */
export async function notifyAdminsOfRequest(userId: number) {
  const r = await q1<{ name: string; email: string; note: string; sites: string[] }>(
    `SELECT u.name, u.email, r.note, COALESCE((SELECT array_agg(s.name ORDER BY s.name) FROM sites s WHERE s.id = ANY(r.requested_sites)), '{}') sites
       FROM users u JOIN signup_requests r ON r.user_id = u.id WHERE u.id = $1`,
    [userId],
  );
  if (!r) return;
  const admins = await q<{ id: number; name: string; email: string }>("SELECT id, name, email FROM users WHERE role = 'admin' AND status = 'active'");
  for (const a of admins) {
    await q("INSERT INTO notifications(user_id, alert_id, severity, title, body, link) VALUES ($1, NULL, 'Info', $2, $3, '/users?tab=requests')", [
      a.id,
      "New access request",
      `${r.name} is waiting for approval`,
    ]);
    publish({ type: "notification", userId: a.id, title: "New access request", body: `${r.name} is waiting for approval`, severity: "Info", alertId: null, link: "/users?tab=requests" });
    await sendNewRequestToAdmin(a, r).catch((e) => console.error("[signup] admin mail failed", (e as Error).message));
  }
  publish({ type: "access-requests", adminOnly: true });
}
