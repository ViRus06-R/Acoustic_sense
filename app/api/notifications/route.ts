import { NextResponse } from "next/server";
import { q, q1 } from "@/lib/server/db";
import { route } from "@/lib/server/http";

export const GET = route({}, async (req, { user }) => {
  const limit = Math.min(50, Math.max(1, Number(req.nextUrl.searchParams.get("limit")) || 10));
  const items = await q(
    `SELECT n.id, n.alert_id "alertId", n.severity, n.title, n.body, n.link, n.created_at "createdAt", (n.read_at IS NOT NULL) read
       FROM notifications n LEFT JOIN alerts a ON a.id = n.alert_id
      WHERE n.user_id = $1 AND (n.alert_id IS NULL OR a.site_id = ANY($3))
      ORDER BY n.created_at DESC LIMIT $2`,
    [user.id, limit, user.siteIds],
  );
  // Alert notifications from sites the user can no longer access are hidden (site scoping).
  const unread = await q1<{ n: number }>(
    `SELECT count(*)::int n FROM notifications n LEFT JOIN alerts a ON a.id = n.alert_id
      WHERE n.user_id = $1 AND n.read_at IS NULL AND (n.alert_id IS NULL OR a.site_id = ANY($2))`,
    [user.id, user.siteIds],
  );
  return NextResponse.json({ items, unread: unread!.n });
});
