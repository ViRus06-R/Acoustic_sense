import { NextResponse } from "next/server";
import { publicRoute } from "@/lib/server/http";
import { REFRESH_COOKIE, clearAuthCookies, clientIp, refreshSession, setAuthCookies } from "@/lib/server/auth";
import { audit } from "@/lib/server/audit";
import { limiter } from "@/lib/server/ratelimit";

/** Rotates the refresh token and issues a new 15-minute access token. */
export const POST = publicRoute(async (req) => {
  const ip = clientIp(req);
  if (!limiter("refresh-ip", 120, 60_000).hit(ip)) return NextResponse.json({ error: "Too many requests." }, { status: 429 });
  const r = await refreshSession(req.cookies.get(REFRESH_COOKIE)?.value, req);
  if (!r.ok) {
    if (r.reason === "reuse") await audit(r.userId ? { id: r.userId, name: "System" } : null, "auth.refresh_reuse_detected", null, { ip, action: "session family revoked" });
    const res = NextResponse.json(
      { error: r.reason === "idle" || r.reason === "expired" ? "Your session expired. Please sign in again." : "Please sign in again.", code: r.reason },
      { status: 401 },
    );
    clearAuthCookies(res);
    return res;
  }
  const res = NextResponse.json({ ok: true });
  setAuthCookies(res, r.session);
  return res;
});
