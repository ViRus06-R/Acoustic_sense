import { NextResponse } from "next/server";
import { z } from "zod";
import { q } from "@/lib/server/db";
import { publicRoute, body, badRequest, tooMany } from "@/lib/server/http";
import { clientIp, hashPassword, revokeSessions } from "@/lib/server/auth";
import { checkEmailToken, consumeEmailToken } from "@/lib/server/email-tokens";
import { getSetting } from "@/lib/server/settings";
import { policyError } from "@/lib/shared/password";
import { audit } from "@/lib/server/audit";
import { limiter } from "@/lib/server/ratelimit";

const schema = z.object({ token: z.string().max(200), purpose: z.enum(["reset", "set"]), password: z.string().max(200) });
const dead = (reason: string) =>
  NextResponse.json({ error: reason === "expired" ? "This link has expired." : "This link is invalid or has already been used.", reason }, { status: 410 });

/** Completes a reset (1 h link) or a new-user set-password (24 h link). Revokes every session. */
export const POST = publicRoute(async (req) => {
  if (!limiter("reset-ip", 20, 3600_000).hit(clientIp(req))) throw tooMany();
  const { token, purpose, password } = await body(req, schema);
  const type = purpose === "set" ? "set_password" : "reset";
  const t = await checkEmailToken(token, type);
  if (!t.ok) return dead(t.reason);
  const err = policyError(password, await getSetting("security"), { email: t.email, name: t.name });
  if (err) throw badRequest("Password does not meet the policy.", { password: err });
  if (!(await consumeEmailToken(t.tokenId))) return dead("used");
  // A set-password link proves the address too.
  await q("UPDATE users SET password_hash = $2, failed_attempts = 0, locked_until = NULL, email_verified_at = COALESCE(email_verified_at, now()) WHERE id = $1", [
    t.userId,
    await hashPassword(password),
  ]);
  await revokeSessions(t.userId, undefined, "password_reset");
  await audit({ id: t.userId, name: t.name }, purpose === "set" ? "auth.password_set" : "auth.password_reset", t.email, { ip: clientIp(req) });
  return NextResponse.json({ ok: true });
});
