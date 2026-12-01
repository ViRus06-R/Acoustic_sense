import { NextResponse } from "next/server";
import { q1 } from "@/lib/server/db";
import { publicRoute } from "@/lib/server/http";
import { pendingUserId } from "@/lib/server/auth";

/** Data for the /pending screen. Needs the short-lived pending cookie set by a correct sign-in; grants nothing else. */
export const GET = publicRoute(async (req) => {
  const uid = pendingUserId(req);
  const row = uid
    ? await q1<{ name: string; status: string; created_at: Date; verified_at: Date | null }>(
        `SELECT u.name, u.status, COALESCE(r.created_at, u.created_at) created_at, r.verified_at
           FROM users u LEFT JOIN signup_requests r ON r.user_id = u.id WHERE u.id = $1`,
        [uid],
      )
    : null;
  if (!row) return NextResponse.json({ error: "Please sign in.", code: "unauthenticated" }, { status: 401 });
  return NextResponse.json({ name: row.name.split(" ")[0], status: row.status, submittedAt: row.created_at, verifiedAt: row.verified_at });
});
