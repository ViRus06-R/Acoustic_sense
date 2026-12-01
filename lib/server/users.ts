import { q, q1 } from "./db";
import { sendSetPasswordLink } from "./auth-mail";
import type { Role } from "@/lib/shared/domain";

export async function sendPasswordLink(user: { id: number; name: string; email: string }, purpose: "set" | "reset") {
  return sendSetPasswordLink(user, purpose === "set" ? "created" : "admin_reset");
}

/**
 * Last-admin protection (pure, unit-tested).
 * - An admin cannot change their own role (only admins reach this), or disable themselves.
 * - The last active admin cannot be demoted or disabled.
 */
export function checkAdminChange(input: {
  actorId: number;
  targetId: number;
  targetRole: Role;
  targetStatus: string;
  newRole: Role;
  newStatus: string;
  activeAdminCount: number;
}): string | null {
  const losingAdmin = input.targetRole === "admin" && input.targetStatus === "active" && (input.newRole !== "admin" || input.newStatus !== "active");
  if (!losingAdmin) return null;
  if (input.actorId === input.targetId) {
    return input.newStatus !== "active" ? "You cannot disable your own account." : "You cannot remove your own Admin role.";
  }
  if (input.activeAdminCount <= 1) return "The last remaining Admin cannot be demoted or disabled.";
  return null;
}

export async function activeAdminCount() {
  return (await q1<{ n: number }>("SELECT count(*)::int n FROM users WHERE role = 'admin' AND status = 'active'"))!.n;
}

export async function setUserSites(userId: number, siteIds: number[]) {
  await q("DELETE FROM user_sites WHERE user_id = $1", [userId]);
  for (const s of [...new Set(siteIds)]) await q("INSERT INTO user_sites(user_id, site_id) VALUES ($1,$2) ON CONFLICT DO NOTHING", [userId, s]);
}

/** Verified sign-up requests waiting for an Admin (the sidebar / tab badge). */
export async function pendingRequestCount() {
  return (await q1<{ n: number }>("SELECT count(*)::int n FROM users WHERE status = 'pending_approval'"))!.n;
}
