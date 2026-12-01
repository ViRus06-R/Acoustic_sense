import { NextResponse } from "next/server";
import { z } from "zod";
import { publicRoute, body, notFound } from "@/lib/server/http";
import { clientIp } from "@/lib/server/auth";
import { limiter } from "@/lib/server/ratelimit";
import { getSetting } from "@/lib/server/settings";
import { resendVerification } from "@/lib/server/signup";

const schema = z.object({ email: z.string().trim().toLowerCase().max(254) });
const RESEND_COOLDOWN_SEC = 60;

/** Same answer whether or not the address exists or still needs verifying. */
export const POST = publicRoute(async (req) => {
  if ((await getSetting("security")).selfRegistration === "off") throw notFound();
  const { email } = await body(req, schema);
  const cool = limiter("resend-cooldown", 1, RESEND_COOLDOWN_SEC * 1000).hit(email);
  const hourly = cool && limiter("resend-email", 5, 3600_000).hit(email) && limiter("resend-ip", 10, 3600_000).hit(clientIp(req));
  if (!cool || !hourly) {
    return NextResponse.json({ error: "Please wait before requesting another email.", retryAfter: RESEND_COOLDOWN_SEC }, { status: 429 });
  }
  await resendVerification(email);
  return NextResponse.json({ ok: true, message: "If that address is waiting for verification, we sent a new link.", cooldown: RESEND_COOLDOWN_SEC });
});
