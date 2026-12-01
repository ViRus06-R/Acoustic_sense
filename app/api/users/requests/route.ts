import { NextResponse } from "next/server";
import { q } from "@/lib/server/db";
import { route } from "@/lib/server/http";

/** Pending sign-up requests (unverified and verified-awaiting-approval). Admin only. */
export const GET = route({ roles: ["admin"] }, async () => {
  const items = await q<{ status: string }>(
    `SELECT u.id, u.name, u.email, u.status, u.created_via "createdVia", (u.email_verified_at IS NOT NULL) "emailVerified",
            r.note, r.created_at "requestedAt", r.verified_at "verifiedAt", r.requested_sites "requestedSiteIds",
            COALESCE((SELECT array_agg(s.name ORDER BY s.name) FROM sites s WHERE s.id = ANY(r.requested_sites)), '{}') "requestedSites",
            i.role "inviteRole", i.sites "inviteSiteIds"
       FROM users u JOIN signup_requests r ON r.user_id = u.id LEFT JOIN invites i ON i.id = r.invite_id
      WHERE u.status IN ('pending_verification','pending_approval')
      ORDER BY (u.status = 'pending_approval') DESC, r.created_at DESC
      LIMIT 200`,
  );
  return NextResponse.json({ items, waiting: items.filter((x) => x.status === "pending_approval").length });
});
