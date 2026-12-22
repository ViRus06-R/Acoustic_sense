/**
 * Phase G: performance with the seeded 30 days of data.
 *   PERF_BASE=http://localhost:3100 node tests/verify/perf-verify.mjs
 * Measures API response times (median of 5) and the dashboard page load in Chrome (time until the
 * KPI values are on screen). Writes docs/verification/perf-results.json.
 */
import fs from "node:fs";
import path from "node:path";
import { chromium } from "@playwright/test";

const BASE = process.env.PERF_BASE ?? "http://localhost:3000";
const H = { "x-requested-with": "acoustic-sense", "content-type": "application/json", "x-forwarded-for": "10.251.0.1" };
const login = await fetch(BASE + "/api/auth/login", { method: "POST", headers: H, body: JSON.stringify({ email: "hamza.ranjha@acousticsense.local", password: process.env.DEMO_PASSWORD }) });
if (login.status !== 200) throw new Error("login failed " + login.status);
const cookie = login.headers.getSetCookie().map((c) => c.split(";")[0]).join("; ");
const to = new Date().toISOString();
const from = new Date(Date.now() - 30 * 86400_000).toISOString();
const machineId = 1;

const endpoints = [
  ["GET", "/api/dashboard"],
  ["GET", "/api/machines?pageSize=200"],
  ["GET", "/api/alerts?range=30&pageSize=25"],
  ["GET", "/api/alerts?range=all&pageSize=100"],
  ["GET", "/api/nodes"],
  ["GET", "/api/nodes/AS-N-007"],
  ["GET", "/api/nodes/AS-N-007/heartbeats?range=30d"],
  ["GET", "/api/nodes/AS-N-007/rssi?range=30d"],
  ["GET", `/api/machines/${machineId}`],
  ["GET", `/api/machines/${machineId}/series?range=30d`],
  ["GET", `/api/machines/${machineId}/series?range=24h`],
  ["GET", "/api/system/status"],
  ["GET", "/api/notifications"],
  ["GET", "/api/audit?days=30"],
  ["GET", "/api/users"],
  ["POST", "/api/reports/preview", { type: "alerts", from, to }],
  ["POST", "/api/reports/preview", { type: "health", from, to }],
  ["POST", "/api/reports/preview", { type: "downtime", from, to }],
  ["POST", "/api/reports/preview", { type: "availability", from, to }],
  ["GET", `/api/reports/export.csv?type=health&from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`],
];

const median = (a) => [...a].sort((x, y) => x - y)[Math.floor(a.length / 2)];
const rows = [];
for (const [method, url, body] of endpoints) {
  const times = [];
  let status = 0;
  for (let i = 0; i < 6; i++) {
    const t0 = performance.now();
    const r = await fetch(BASE + url, { method, headers: { ...H, cookie }, body: body ? JSON.stringify(body) : undefined });
    await r.arrayBuffer();
    status = r.status;
    if (i > 0) times.push(Math.round(performance.now() - t0)); // first call warms up compilation/caches
  }
  const label = body ? `${method} ${url} (${body.type})` : `${method} ${url}`;
  rows.push({ endpoint: label, status, medianMs: median(times), maxMs: Math.max(...times) });
  console.log(`${String(median(times)).padStart(5)} ms  (max ${String(Math.max(...times)).padStart(5)})  ${status}  ${label}`);
}

const browser = await chromium.launch({ channel: "chrome" });
const loads = [];
for (let i = 0; i < 4; i++) {
  const ctx = await browser.newContext();
  const page = await ctx.newPage();
  await page.request.post(BASE + "/api/auth/login", { data: { email: "hamza.ranjha@acousticsense.local", password: process.env.DEMO_PASSWORD }, headers: H });
  const t0 = Date.now();
  await page.goto(BASE + "/");
  await page.locator('xpath=//div[normalize-space(text())="Monitored"]/following-sibling::div[1]').first().waitFor();
  await page.getByText("Fleet anomaly score").first().waitFor();
  loads.push(Date.now() - t0);
  await ctx.close();
}
await browser.close();
const dash = { runsMs: loads, medianMs: median(loads.slice(1)) };
console.log(`dashboard load (KPIs + fleet chart visible): ${loads.join(", ")} ms; median of warm runs ${dash.medianMs} ms`);
fs.mkdirSync(path.join(process.cwd(), "docs", "verification"), { recursive: true });
fs.writeFileSync(path.join(process.cwd(), "docs", "verification", "perf-results.json"), JSON.stringify({ base: BASE, at: new Date().toISOString(), api: rows, dashboard: dash }, null, 2));
