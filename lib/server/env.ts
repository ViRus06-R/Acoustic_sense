import { existsSync } from "node:fs";
import { z } from "zod";

/**
 * Runtime configuration: one place that says which environment variables the server needs, checked
 * once at start-up (instrumentation.ts) so a bad deployment fails fast with a clear message instead of
 * half-working. Error messages name the variable, never its value, so they are safe in CI logs.
 *
 * Secrets (AUTH_SECRET, DATABASE_URL password, MQTT_PASSWORD, SMTP_PASS, DEMO_PASSWORD) come only from
 * the environment: .env.local for `npm run dev`, .env for Docker Compose, Jenkins credentials in CI.
 * None of them has a default in the code.
 */

/** Local development database (`npm run db`, PGlite). Accepted only outside production. */
export const DEV_DATABASE_URL = "postgres://postgres:postgres@127.0.0.1:5432/postgres";

// Obvious template values that must never reach a running server.
const PLACEHOLDER = /^(change[-_]?me.*|changeme.*|secret|password|example|todo|xxx+|<.*>)$/i;

// `KEY=` in an env file means "not set", not "set to the empty string".
const optional = <T extends z.ZodType>(schema: T) => z.preprocess((v) => (v === "" ? undefined : v), schema.optional());

export const envSchema = z
  .object({
    NODE_ENV: z.enum(["development", "production", "test"]).default("development"),
    DATABASE_URL: optional(z.string().regex(/^postgres(ql)?:\/\/.+/, "must be a postgres:// URL")),
    DB_POOL_MAX: optional(z.coerce.number().int().min(1).max(100)),
    AUTH_SECRET: optional(z.string()),
    APP_URL: optional(z.url({ protocol: /^https?$/ })),
    MQTT_USERNAME: optional(z.string().max(128)),
    MQTT_PASSWORD: optional(z.string()),
    SMTP_HOST: optional(z.string()),
    SMTP_PORT: optional(z.coerce.number().int().min(1).max(65535)),
    SMTP_SECURE: optional(z.enum(["true", "false"])),
    SMTP_USER: optional(z.string()),
    SMTP_PASS: optional(z.string()),
  })
  .superRefine((e, ctx) => {
    const fail = (path: string, message: string) => ctx.addIssue({ code: "custom", path: [path], message });
    const prod = e.NODE_ENV === "production";

    if (e.AUTH_SECRET !== undefined) {
      if (PLACEHOLDER.test(e.AUTH_SECRET)) fail("AUTH_SECRET", "is a template placeholder; generate a random value");
      else if (e.AUTH_SECRET.length < 32) fail("AUTH_SECRET", "must be at least 32 characters");
    } else if (prod) fail("AUTH_SECRET", "is required in production (at least 32 characters)");

    if (prod && !e.DATABASE_URL) fail("DATABASE_URL", "is required in production");
    if (prod && e.DATABASE_URL === DEV_DATABASE_URL) fail("DATABASE_URL", "uses the local development default in production");

    if (Boolean(e.MQTT_USERNAME) !== Boolean(e.MQTT_PASSWORD)) fail("MQTT_PASSWORD", "MQTT_USERNAME and MQTT_PASSWORD must be set together");
    if (e.MQTT_PASSWORD && PLACEHOLDER.test(e.MQTT_PASSWORD)) fail("MQTT_PASSWORD", "is a template placeholder");
    if (e.SMTP_USER && !e.SMTP_PASS) fail("SMTP_PASS", "is required when SMTP_USER is set");
  });

export type Env = z.infer<typeof envSchema>;

export type EnvCheck = { ok: true; env: Env } | { ok: false; errors: string[] };

/** Validates an environment (default: process.env). Never includes values in the result. */
export function checkEnv(source: Record<string, string | undefined> = process.env): EnvCheck {
  const r = envSchema.safeParse(source);
  if (r.success) return { ok: true, env: r.data };
  return { ok: false, errors: r.error.issues.map((i) => `${i.path.join(".") || "env"} ${i.message}`) };
}

/** Throws one error listing every problem. Use at process start. */
export function assertEnv(source: Record<string, string | undefined> = process.env): Env {
  const r = checkEnv(source);
  if (!r.ok) throw new Error(`Invalid configuration:\n  - ${r.errors.join("\n  - ")}\nSee .env.example (local) or .env.docker.example (Docker).`);
  return r.env;
}

/** Postgres URL for scripts and the server: the environment, or the local dev database outside production. */
export function databaseUrl(source: Record<string, string | undefined> = process.env): string {
  if (source.DATABASE_URL) return source.DATABASE_URL;
  if (source.NODE_ENV === "production") throw new Error("DATABASE_URL must be set in production.");
  return DEV_DATABASE_URL;
}

/** For CLI scripts (seed, sync-broker-users): read .env.local when present, without overriding real env vars. */
export function loadLocalEnvFile(file = ".env.local") {
  if (existsSync(file)) process.loadEnvFile(file);
}

/** For CLI scripts: a required variable, or exit with a message that names it (and never prints values). */
export function requireVar(name: string, hint = ""): string {
  const v = process.env[name];
  if (!v) {
    console.error(`[config] ${name} is not set.${hint ? " " + hint : ""}`);
    process.exit(2);
  }
  return v;
}
