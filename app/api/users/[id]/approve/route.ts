import { NextResponse } from "next/server";
import { z } from "zod";
import { q, q1, tx } from "@/lib/server/db";
import { route, body, intParam, notFound, badRequest } from "@/lib/server/http";
import { audit } from "@/lib/server/audit";
import { clientIp } from "@/lib/server/auth";
import { sendApproved } from "@/lib/server/auth-mail";
import { publish } from "@/lib/server/realtime";

const schema = z.object({
  role: z.enum(["admin", "engineer", "viewer"]),
  siteIds: z.array(z.number().int().positive()).max(100),
  notifyVia: z.enum(["Push", "Email", "Push + email"]),
});
const ROLE_NAMES = { admin: "Administrator", engineer: "Maintenance Engineer", viewer: "Viewer" } as const;

/** Approve a verified request: the Admin chooses role and sites here (signup never grants them). */
export const POST = route({ roles: ["admin"] }, async (req, { user, params }) => {
  const id = intParam(params, "id");
  const b = await body(req, schema);
  const target = await q1<{ id: number; name: string; email: string; status: string }>("SELECT id, name, email, status FROM users WHERE id = $1", [id]);
  if (!target || !["pending_verification", "pending_approval"].includes(target.status)) throw notFound("Request not found");
  if (target.status !== "pending_approval") throw badRequest("This person has not verified their email yet.");
  const sites = await q<{ id: number; name: string }>("SELECT id, name FROM sites WHERE id = ANY($1) AND archived_at IS NULL ORDER BY name", [b.siteIds]);
  if (b.role !== "admin" && sites.length === 0) throw badRequest("Select at least one site.", { siteIds: "Select at least one site" });
  const ok = await tx(async (c) => {
    const r = await c.query("UPDATE users SET status = 'active', role = $2, notify_via = $3 WHERE id = $1 AND status = 'pending_approval' RETURNING id", [id, b.role, b.notifyVia]);
    if (r.rowCount !== 1) return false;
    await c.query("DELETE FROM user_sites WHERE user_id = $1", [id]);
    if (b.role !== "admin") for (const s of sites) await c.query("INSERT INTO user_sites(user_id, site_id) VALUES ($1,$2)", [id, s.id]);
    await c.query("UPDATE signup_requests SET reviewed_by = $2, reviewed_at = now(), decision = 'approved' WHERE user_id = $1", [id, user.id]);
    return true;
  });
  if (!ok) throw badRequest("This request was already handled.");
  await sendApproved(target, ROLE_NAMES[b.role], b.role === "admin" ? [] : sites.map((s) => s.name));
  await audit(user, "user.approved", target.email, { ip: clientIp(req), role: b.role, siteIds: sites.map((s) => s.id), notifyVia: b.notifyVia });
  publish({ type: "access-requests", adminOnly: true });
  return NextResponse.json({ ok: true });
});
