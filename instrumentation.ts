export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    // Fail fast on missing or unsafe configuration (names only, never values; see lib/server/env.ts).
    const { checkEnv } = await import("./lib/server/env");
    const cfg = checkEnv();
    if (!cfg.ok) {
      console.error(`[config] invalid configuration:\n  - ${cfg.errors.join("\n  - ")}`);
      if (process.env.NODE_ENV === "production") process.exit(1);
    }
    const { startBackground } = await import("./lib/server/background");
    startBackground();
  }
}
