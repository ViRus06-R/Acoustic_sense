import { NextResponse } from "next/server";
import { q } from "@/lib/server/db";
import { route } from "@/lib/server/http";
import { audit } from "@/lib/server/audit";
import { publish } from "@/lib/server/realtime";

/** Signs out every user except the admin performing the action. */
export const POST = route({ roles: ["admin"] }, async (_req, { user }) => {
  const r = await q<{ family_id: string; user_id: number }>(
    "UPDATE refresh_sessions SET revoked_at = now(), revoke_reason = 'force_signout' WHERE revoked_at IS NULL AND family_id <> $1 RETURNING family_id, user_id",
    [user.sessionId],
  );
  const families = new Map(r.map((x) => [x.family_id, x.user_id]));
  for (const [familyId, userId] of families) publish({ type: "session-revoked", userId, familyId });
  await audit(user, "settings.force_signout_all", "All users", { sessions: families.size });
  return NextResponse.json({ ok: true, revoked: families.size });
});
