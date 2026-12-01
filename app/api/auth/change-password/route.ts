import { NextResponse } from "next/server";
import { z } from "zod";
import { q, q1 } from "@/lib/server/db";
import { route, body, badRequest, tooMany } from "@/lib/server/http";
import { clientIp, hashPassword, revokeSessions, verifyPassword } from "@/lib/server/auth";
import { getSetting } from "@/lib/server/settings";
import { policyError } from "@/lib/shared/password";
import { audit } from "@/lib/server/audit";
import { limiter } from "@/lib/server/ratelimit";

const schema = z.object({ current: z.string().max(200), password: z.string().max(200) });

export const POST = route({}, async (req, { user }) => {
  if (!limiter("change-password", 10, 15 * 60_000).hit(String(user.id))) throw tooMany();
  const { current, password } = await body(req, schema);
  const row = await q1<{ password_hash: string | null }>("SELECT password_hash FROM users WHERE id = $1", [user.id]);
  if (!(await verifyPassword(current, row?.password_hash ?? null))) throw badRequest("Current password is incorrect.", { current: "Current password is incorrect" });
  const err = policyError(password, await getSetting("security"), { email: user.email, name: user.name });
  if (err) throw badRequest("Password does not meet the policy.", { password: err });
  if (current === password) throw badRequest("Choose a different password.", { password: "Must differ from the current password" });
  await q("UPDATE users SET password_hash = $2 WHERE id = $1", [user.id, await hashPassword(password)]);
  const n = await revokeSessions(user.id, user.sessionId, "password_changed");
  await audit(user, "auth.password_changed", user.email, { ip: clientIp(req), otherSessionsRevoked: n });
  return NextResponse.json({ ok: true });
});
