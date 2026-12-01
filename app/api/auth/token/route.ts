import { NextResponse } from "next/server";
import { publicRoute, tooMany } from "@/lib/server/http";
import { clientIp } from "@/lib/server/auth";
import { checkEmailToken } from "@/lib/server/email-tokens";
import { limiter } from "@/lib/server/ratelimit";

// Validates a one-time link before showing the form. Never reveals anything beyond the first name.
export const GET = publicRoute(async (req) => {
  if (!limiter("token-check-ip", 60, 3600_000).hit(clientIp(req))) throw tooMany();
  const token = req.nextUrl.searchParams.get("token") ?? "";
  const purpose = req.nextUrl.searchParams.get("purpose") === "set" ? "set_password" : "reset";
  const r = await checkEmailToken(token, purpose);
  if (!r.ok) return NextResponse.json({ valid: false, reason: r.reason });
  return NextResponse.json({ valid: true, name: r.name.split(" ")[0], email: r.email });
});
