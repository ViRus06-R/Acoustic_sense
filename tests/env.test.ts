import { describe, expect, it } from "vitest";
import { checkEnv, assertEnv, databaseUrl, DEV_DATABASE_URL } from "@/lib/server/env";

// Config and secrets management: the server refuses unsafe production configuration, and error
// messages name variables but never echo their values.

const SECRET = "k3Y-".repeat(12); // 48 chars, test value only
const prod = { NODE_ENV: "production", AUTH_SECRET: SECRET, DATABASE_URL: "postgres://app:pw@db:5432/acoustic_sense" };

const errorsOf = (env: Record<string, string | undefined>) => {
  const r = checkEnv(env);
  return r.ok ? [] : r.errors;
};

describe("runtime env validation", () => {
  it("accepts an empty development environment (local demo defaults)", () => {
    expect(checkEnv({ NODE_ENV: "development" }).ok).toBe(true);
    expect(checkEnv({}).ok).toBe(true);
  });

  it("accepts a complete production environment", () => {
    expect(checkEnv(prod).ok).toBe(true);
  });

  it("requires AUTH_SECRET (32+ chars) and DATABASE_URL in production", () => {
    expect(errorsOf({ NODE_ENV: "production" })).toEqual(
      expect.arrayContaining([expect.stringMatching(/^AUTH_SECRET /), expect.stringMatching(/^DATABASE_URL /)]),
    );
    expect(errorsOf({ ...prod, AUTH_SECRET: "short" })).toEqual([expect.stringMatching(/^AUTH_SECRET must be at least 32/)]);
  });

  it("rejects template placeholders and the dev database in production", () => {
    expect(errorsOf({ ...prod, AUTH_SECRET: "change-me-please-change-me-please-123" })).toEqual([expect.stringMatching(/placeholder/)]);
    expect(errorsOf({ ...prod, DATABASE_URL: DEV_DATABASE_URL })).toEqual([expect.stringMatching(/development default/)]);
  });

  it("treats KEY= (empty) as not set", () => {
    expect(checkEnv({ APP_URL: "", MQTT_USERNAME: "", MQTT_PASSWORD: "", SMTP_PORT: "" }).ok).toBe(true);
  });

  it("MQTT credentials come as a pair", () => {
    expect(errorsOf({ MQTT_USERNAME: "acoustic-backend" })).toEqual([expect.stringMatching(/^MQTT_PASSWORD /)]);
    expect(checkEnv({ MQTT_USERNAME: "acoustic-backend", MQTT_PASSWORD: "x8#Rk2!qL0pV" }).ok).toBe(true);
  });

  it("validates formats", () => {
    expect(errorsOf({ APP_URL: "ftp://example.com" })[0]).toMatch(/^APP_URL /);
    expect(errorsOf({ DATABASE_URL: "mysql://x" })[0]).toMatch(/^DATABASE_URL must be a postgres/);
    expect(errorsOf({ SMTP_PORT: "70000" })[0]).toMatch(/^SMTP_PORT /);
    expect(errorsOf({ DB_POOL_MAX: "0" })[0]).toMatch(/^DB_POOL_MAX /);
  });

  it("never puts a secret value into an error message", () => {
    const leaky = { ...prod, AUTH_SECRET: "tooShortButSecret!", MQTT_PASSWORD: "hunter2-very-private" };
    expect(() => assertEnv(leaky)).toThrow(/AUTH_SECRET/);
    try {
      assertEnv(leaky);
    } catch (e) {
      const msg = (e as Error).message;
      expect(msg).not.toContain("tooShortButSecret!");
      expect(msg).not.toContain("hunter2-very-private");
    }
  });

  it("databaseUrl() never falls back to the dev database in production", () => {
    expect(databaseUrl({})).toBe(DEV_DATABASE_URL);
    expect(databaseUrl({ DATABASE_URL: prod.DATABASE_URL, NODE_ENV: "production" })).toBe(prod.DATABASE_URL);
    expect(() => databaseUrl({ NODE_ENV: "production" })).toThrow(/DATABASE_URL/);
    // `next build` imports routes with NODE_ENV=production but no runtime secrets: must not throw there.
    expect(databaseUrl({ NODE_ENV: "production", NEXT_PHASE: "phase-production-build" })).toBe(DEV_DATABASE_URL);
  });
});
