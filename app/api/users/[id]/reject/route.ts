import { NextResponse } from "next/server";
import { z } from "zod";
import { q, q1 } from "@/lib/server/db";
import { route, body, intParam, notFound } from "@/lib/server/http";
import { audit } from "@/lib/server/audit";
import { clientIp, revokeSessions } from "@/lib/server/auth";
import { sendRejected } from "@/lib/server/auth-mail";
import { publish } from "@/lib/server/realtime";

const schema = z.object({ reason: z.string().trim().max(300, "At most 300 characters").optional() });

export const POST = route({ roles: ["admin"] }, async (req, { user, params }) => {
  const id = intParam(params, "id");
  const { reason } = await body(req, schema);
  const target = await q1<{ id: number; name: string; email: string; status: string }>("SELECT id, name, email, status FROM users WHERE id = $1", [id]);
  if (!target || !["pending_verification", "pending_approval"].includes(target.status)) throw notFound("Request not found");
  await q("UPDATE users SET status = 'rejected' WHERE id = $1", [id]);
  await q("UPDATE signup_requests SET reviewed_by = $2, reviewed_at = now(), decision = 'rejected', reject_reason = $3 WHERE user_id = $1", [id, user.id, reason || null]);
  await q("UPDATE email_tokens SET used_at = now() WHERE user_id = $1 AND used_at IS NULL", [id]);
  await revokeSessions(id, undefined, "rejected");
  await sendRejected(target, reason || null);
  await audit(user, "user.rejected", target.email, { ip: clientIp(req), reason: reason || null });
  publish({ type: "access-requests", adminOnly: true });
  return NextResponse.json({ ok: true });
});
