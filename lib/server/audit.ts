import { q } from "./db";

export interface Actor {
  id: number | null;
  name: string;
}

export const SYSTEM: Actor = { id: null, name: "System" };

/** "hamza.ranjha@acousticsense.local" -> "h***@acousticsense.local" (for application logs). */
export function maskEmail(email: string) {
  const [local, domain] = email.split("@");
  return domain ? `${local.slice(0, 1)}***@${domain}` : "***";
}

/** Every state-changing action goes through here: who, what, when, target. */
export async function audit(actor: Actor | null, action: string, target: string | null, details?: Record<string, unknown>) {
  try {
    const ip = typeof details?.ip === "string" ? details.ip : null;
    await q("INSERT INTO audit_log(user_id, user_name, action, target, details, ip) VALUES ($1,$2,$3,$4,$5,$6)", [
      actor?.id ?? null,
      actor?.name ?? "Anonymous",
      action,
      target,
      details ? JSON.stringify(details) : null,
      ip,
    ]);
  } catch (e) {
    console.error("[audit] failed", action, (e as Error).message);
  }
}

/** Build {field: {old, new}} for changed fields only. */
export function diff(before: Record<string, unknown>, after: Record<string, unknown>) {
  const changes: Record<string, { old: unknown; new: unknown }> = {};
  for (const k of new Set([...Object.keys(before), ...Object.keys(after)])) {
    if (JSON.stringify(before[k]) !== JSON.stringify(after[k])) changes[k] = { old: before[k], new: after[k] };
  }
  return changes;
}
