import { NextResponse } from "next/server";
import { q1 } from "@/lib/server/db";
import { route, param, notFound } from "@/lib/server/http";
import { clearAuthCookies, clientIp, revokeFamily } from "@/lib/server/auth";
import { audit } from "@/lib/server/audit";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Sign out one device. Only your own sessions can be found (others answer 404). */
export const DELETE = route({}, async (req, { user, params }) => {
  const id = param(params, "id");
  if (!UUID.test(id)) throw notFound();
  const own = await q1("SELECT 1 FROM refresh_sessions WHERE family_id = $1 AND user_id = $2 AND revoked_at IS NULL", [id, user.id]);
  if (!own) throw notFound("Session not found");
  await revokeFamily(id, "signed_out_by_user", user.id);
  await audit(user, "auth.session_revoked", user.email, { ip: clientIp(req), current: id === user.sessionId });
  const res = NextResponse.json({ ok: true, current: id === user.sessionId });
  if (id === user.sessionId) clearAuthCookies(res);
  return res;
});
