import { NextResponse } from "next/server";
import { z } from "zod";
import { q, q1 } from "@/lib/server/db";
import { route, body } from "@/lib/server/http";
import { audit } from "@/lib/server/audit";
import { clientIp } from "@/lib/server/auth";
import { inviteHash, newInviteCode } from "@/lib/server/signup";

export const GET = route({ roles: ["admin"] }, async () => {
  const items = await q(
    `SELECT i.id, i.email, i.role, i.sites "siteIds", i.created_at "createdAt", i.expires_at "expiresAt", i.used_at "usedAt", i.revoked_at "revokedAt",
            cb.name "createdBy", ub.name "usedBy"
       FROM invites i LEFT JOIN users cb ON cb.id = i.created_by LEFT JOIN users ub ON ub.id = i.used_by
      ORDER BY i.created_at DESC LIMIT 50`,
  );
  return NextResponse.json({ items });
});

const schema = z.object({
  email: z.union([z.literal(""), z.string().trim().toLowerCase().max(254).email("Enter a valid email")]).optional(),
  role: z.enum(["admin", "engineer", "viewer"]).default("viewer"),
  siteIds: z.array(z.number().int().positive()).max(100).default([]),
  expiresDays: z.number().int().min(1, "Min 1 day").max(30, "Max 30 days").default(7),
});

/** Single-use, expiring invite. The code is returned once; only its hash is stored. */
export const POST = route({ roles: ["admin"] }, async (req, { user }) => {
  const b = await body(req, schema);
  const email = b.email || null;
  const code = newInviteCode();
  const expires = new Date(Date.now() + b.expiresDays * 86400_000);
  const r = await q1<{ id: number }>("INSERT INTO invites(code_hash, email, role, sites, created_by, expires_at) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id", [
    inviteHash(code),
    email,
    b.role,
    b.siteIds,
    user.id,
    expires,
  ]);
  await audit(user, "invite.created", email ?? "any email", { ip: clientIp(req), role: b.role, siteIds: b.siteIds, expiresAt: expires.toISOString() });
  return NextResponse.json({ id: r!.id, code, expiresAt: expires }, { status: 201 });
});
