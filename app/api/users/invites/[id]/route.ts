import { NextResponse } from "next/server";
import { q } from "@/lib/server/db";
import { route, intParam, notFound } from "@/lib/server/http";
import { audit } from "@/lib/server/audit";

export const DELETE = route({ roles: ["admin"] }, async (_req, { user, params }) => {
  const id = intParam(params, "id");
  const r = await q<{ email: string | null }>("UPDATE invites SET revoked_at = now() WHERE id = $1 AND used_at IS NULL AND revoked_at IS NULL RETURNING email", [id]);
  if (!r.length) throw notFound("Invite not found or already used");
  await audit(user, "invite.revoked", r[0].email ?? "any email");
  return NextResponse.json({ ok: true });
});
