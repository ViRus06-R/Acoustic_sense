import { NextResponse } from "next/server";
import { z } from "zod";
import { q } from "@/lib/server/db";
import { publicRoute, body, tooMany } from "@/lib/server/http";
import { clientIp } from "@/lib/server/auth";
import { checkEmailToken, consumeEmailToken } from "@/lib/server/email-tokens";
import { limiter } from "@/lib/server/ratelimit";
import { audit } from "@/lib/server/audit";
import { notifyAdminsOfRequest } from "@/lib/server/signup";

const schema = z.object({ token: z.string().max(200) });

/** POST (not GET) so that mail scanners pre-fetching the link cannot verify on the user's behalf. */
export const POST = publicRoute(async (req) => {
  if (!limiter("verify-ip", 30, 3600_000).hit(clientIp(req))) throw tooMany();
  const { token } = await body(req, schema);
  const t = await checkEmailToken(token, "verify");
  const dead = (reason: string) => NextResponse.json({ error: reason === "expired" ? "This link has expired." : "This link is invalid or has already been used.", reason }, { status: 410 });
  if (!t.ok) return dead(t.reason);
  if (!(await consumeEmailToken(t.tokenId))) return dead("used");
  const r = await q("UPDATE users SET status = 'pending_approval', email_verified_at = now() WHERE id = $1 AND status = 'pending_verification' RETURNING id", [t.userId]);
  if (!r.length) return dead("used");
  await q("UPDATE signup_requests SET verified_at = now() WHERE user_id = $1", [t.userId]);
  await audit({ id: t.userId, name: t.name }, "auth.email_verified", t.email, { ip: clientIp(req) });
  await notifyAdminsOfRequest(t.userId);
  return NextResponse.json({ ok: true });
});
