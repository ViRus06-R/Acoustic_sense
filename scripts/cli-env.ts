import { existsSync } from "node:fs";

// Helpers for the CLI scripts only (seed, create-admin, sync-broker-users). Kept out of lib/server so the
// Next.js server bundle never traces the filesystem.

/** Reads .env.local when present, without overriding variables that are already set. */
export function loadLocalEnvFile(file = ".env.local") {
  if (existsSync(file)) process.loadEnvFile(file);
}

/** A required variable, or exit with a message that names it (and never prints values). */
export function requireVar(name: string, hint = ""): string {
  const v = process.env[name];
  if (!v) {
    console.error(`[config] ${name} is not set.${hint ? " " + hint : ""}`);
    process.exit(2);
  }
  return v;
}
