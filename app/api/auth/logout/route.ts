import { NextResponse } from "next/server";
import { q1 } from "@/lib/server/db";
import { publicRoute } from "@/lib/server/http";
import { REFRESH_COOKIE, clearAuthCookies, clientIp, getSessionUser, revokeFamily, revokeSessions, sha256 } from "@/lib/server/auth";
import { audit } from "@/lib/server/audit";

/** Sign out this device (default) or every device (?all=1). Works even when the access token has expired. */
export const POST = publicRoute(async (req) => {
  const all = req.nextUrl.searchParams.get("all") === "1";
  const user = await getSessionUser(req);
  const rt = req.cookies.get(REFRESH_COOKIE)?.value;
  const row = rt ? await q1<{ family_id: string; user_id: number }>("SELECT family_id, user_id FROM refresh_sessions WHERE token_hash = $1", [sha256(rt)]) : null;
  const familyId = user?.sessionId ?? row?.family_id;
  const userId = user?.id ?? row?.user_id;
  if (userId && all) {
    const n = await revokeSessions(userId, undefined, "signed_out_everywhere");
    await audit(user ? { id: user.id, name: user.name } : { id: userId, name: "User" }, "auth.logout_everywhere", user?.email ?? null, { ip: clientIp(req), sessions: n });
  } else if (familyId) {
    await revokeFamily(familyId, "signed_out", userId);
    await audit(user ? { id: user.id, name: user.name } : userId ? { id: userId, name: "User" } : null, "auth.logout", user?.email ?? null, { ip: clientIp(req) });
  }
  const res = NextResponse.json({ ok: true });
  clearAuthCookies(res);
  return res;
});
