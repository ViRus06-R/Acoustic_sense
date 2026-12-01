import { NextResponse } from "next/server";
import { q } from "@/lib/server/db";
import { route } from "@/lib/server/http";
import { clientIp, revokeSessions } from "@/lib/server/auth";
import { audit } from "@/lib/server/audit";

/** One row per signed-in device (refresh-token family). */
export const GET = route({}, async (_req, { user }) => {
  const rows = await q<{ family_id: string; user_agent: string | null; ip: string | null; created_at: Date; last_used_at: Date; remember: boolean }>(
    `SELECT r.family_id, r.user_agent, r.ip, r.last_used_at, r.remember,
            (SELECT min(x.created_at) FROM refresh_sessions x WHERE x.family_id = r.family_id) created_at
       FROM refresh_sessions r
      WHERE r.user_id = $1 AND r.revoked_at IS NULL AND r.expires_at > now()
      ORDER BY r.last_used_at DESC LIMIT 20`,
    [user.id],
  );
  return NextResponse.json(
    rows.map((r) => ({
      id: r.family_id,
      current: r.family_id === user.sessionId,
      userAgent: r.user_agent,
      ip: r.ip,
      createdAt: r.created_at,
      lastSeenAt: r.last_used_at,
      remember: r.remember,
    })),
  );
});

/** Sign out other sessions. */
export const DELETE = route({}, async (req, { user }) => {
  const n = await revokeSessions(user.id, user.sessionId, "signed_out_by_user");
  await audit(user, "auth.other_sessions_revoked", user.email, { ip: clientIp(req), sessions: n });
  return NextResponse.json({ ok: true, revoked: n });
});
