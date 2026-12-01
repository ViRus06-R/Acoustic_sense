import { defineConfig } from "@playwright/test";

/**
 * Browser end-to-end tests (Phase E/D of the verification).
 * Prerequisites (see README "Start everything"): npm run db, npm run broker, npm run seed -- --reset,
 * npm run dev, npm run simulate. Then:  npm run test:e2e
 * Uses the installed Google Chrome (channel "chrome"), so no browser download is needed.
 * Screenshots are written to docs/verification/screens/.
 */
export default defineConfig({
  testDir: "tests/e2e",
  testMatch: "**/*.spec.ts",
  fullyParallel: false,
  workers: 1, // tests share one demo database
  timeout: 90_000,
  expect: { timeout: 15_000 },
  retries: 0,
  reporter: [["list"], ["json", { outputFile: "docs/verification/e2e-results.json" }]],
  outputDir: ".qa/playwright-output",
  use: {
    baseURL: process.env.E2E_BASE_URL ?? "http://localhost:3000",
    channel: "chrome",
    headless: true,
    viewport: { width: 1440, height: 900 },
    actionTimeout: 15_000,
    navigationTimeout: 30_000,
    trace: "retain-on-failure",
    // Sign-in is rate limited per client IP (30 per 15 min). Browsers on one machine all count as the
    // same address, so each test run presents its own forwarded address; otherwise back-to-back runs
    // would (correctly) be answered with 429.
    extraHTTPHeaders: { "x-forwarded-for": `10.${200 + Math.floor(Math.random() * 50)}.${Math.floor(Math.random() * 250)}.${1 + Math.floor(Math.random() * 250)}` },
    screenshot: "only-on-failure",
  },
});
