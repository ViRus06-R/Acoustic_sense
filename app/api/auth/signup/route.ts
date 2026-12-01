import { NextResponse } from "next/server";
import { q } from "@/lib/server/db";
import { publicRoute, body, badRequest, notFound } from "@/lib/server/http";
import { clientIp } from "@/lib/server/auth";
import { limiter } from "@/lib/server/ratelimit";
import { getSetting } from "@/lib/server/settings";
import { audit } from "@/lib/server/audit";
import { SIGNUP_OK, SignupError, issueFormToken, looksLikeBot, requestAccess, signupSchema } from "@/lib/server/signup";

async function mode() {
  const m = (await getSetting("security")).selfRegistration;
  if (m === "off") throw notFound();
  return m;
}

/** Form bootstrap: mode, sites that can be requested, and a signed form token (minimum fill time). */
export const GET = publicRoute(async () => {
  const m = await mode();
  const sites = await q<{ id: number; name: string }>("SELECT id, name FROM sites WHERE archived_at IS NULL ORDER BY name");
  return NextResponse.json({ mode: m, sites, formToken: issueFormToken() });
});

export const POST = publicRoute(async (req) => {
  await mode();
  const ip = clientIp(req);
  // 5 per hour per IP, plus a global backstop in case the IP is spoofed (no trusted proxy).
  if (!limiter("signup-ip", 5, 3600_000).hit(ip) || !limiter("signup-global", 100, 3600_000).hit("all")) {
    return NextResponse.json({ error: "Too many sign-up attempts. Please try again in an hour." }, { status: 429 });
  }
  const input = await body(req, signupSchema);
  if (!limiter("signup-email", 3, 3600_000).hit(input.email)) {
    return NextResponse.json({ error: "Too many sign-up attempts. Please try again in an hour." }, { status: 429 });
  }
  const bot = looksLikeBot(input);
  if (bot === "form_expired") throw badRequest("This form expired. Reload the page and try again.");
  if (bot) {
    // Answer exactly like a success, so automated clients learn nothing.
    await audit(null, "auth.signup_blocked", null, { ip, reason: bot });
    return NextResponse.json(SIGNUP_OK);
  }
  try {
    await requestAccess(input, ip);
  } catch (e) {
    if (e instanceof SignupError) throw badRequest(e.message, e.fields);
    throw e;
  }
  return NextResponse.json(SIGNUP_OK);
});
