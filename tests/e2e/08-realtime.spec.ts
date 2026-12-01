import { execSync, spawn } from "node:child_process";
import { expect, test, type Page } from "@playwright/test";
import mqtt from "mqtt";
import { apiLogin, monitor, shot, sql } from "./helpers";

async function publish(messages: [string, unknown][]) {
  const c = mqtt.connect("mqtt://127.0.0.1:1883", { clientId: `e2e-${Date.now()}` });
  await new Promise<void>((res, rej) => {
    c.once("connect", () => res());
    c.once("error", rej);
  });
  for (const [t, p] of messages) await new Promise<void>((r) => c.publish(t, JSON.stringify(p), { qos: 1 }, () => r()));
  await new Promise<void>((r) => c.end(false, {}, () => r()));
}

const markNoReload = (p: Page) => p.evaluate(() => ((window as unknown as { __noReload: number }).__noReload = 1));
const stillSamePage = (p: Page) => p.evaluate(() => (window as unknown as { __noReload?: number }).__noReload === 1);
/** KPI card value: the element right after the label inside the card. */
const kpi = async (p: Page, label: string) => Number(await p.locator(`xpath=//div[normalize-space(text())="${label}"]/following-sibling::div[1]`).first().textContent());

/**
 * Uses AS-N-019 (Pump TX-P4), which the simulator's mixed scenario keeps silent (Offline).
 * Heartbeats for it must flip it to Normal on every open page, and an injected Anomaly alert must
 * appear in the Alert centre and the bell, all without a page reload.
 */
test("Dashboard, Machines, Machine detail, Alert centre and bell update live (no page refresh)", async ({ browser }, info) => {
  const [n] = await sql<{ id: string; slug: string; threshold: number; mid: number; name: string; status: string }>(
    `SELECT n.id, s.slug, n.threshold, m.id mid, m.name, m.status FROM nodes n JOIN sites s ON s.id = n.site_id JOIN machines m ON m.id = n.machine_id WHERE n.id = 'AS-N-019'`,
  );
  test.skip(n?.status !== "Offline", "needs the mixed simulator scenario (AS-N-019 offline)");
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const dash = await ctx.newPage();
  const mon = monitor(dash);
  await apiLogin(dash, "admin");
  await dash.goto("/");
  const machines = await ctx.newPage();
  await machines.goto(`/machines?view=table&q=${encodeURIComponent(n.name)}`);
  const detail = await ctx.newPage();
  await detail.goto(`/machines/${n.mid}`);
  const alerts = await ctx.newPage();
  await alerts.goto("/alerts");
  for (const p of [dash, machines, detail, alerts]) {
    await p.waitForTimeout(1500);
    await markNoReload(p);
  }
  const offlineBefore = await kpi(dash, "Offline");
  const healthyBefore = await kpi(dash, "Healthy");
  expect(offlineBefore).toBeGreaterThanOrEqual(1);
  const row = machines.getByRole("row").filter({ hasText: n.name });
  await expect(row).toContainText("Offline");
  const bell = dash.getByRole("button", { name: /^Notifications/ });
  const unread = async () => Number(/(\d+) unread/.exec((await bell.getAttribute("aria-label")) ?? "")?.[1] ?? 0);
  const before = await unread();

  const base = Date.now() * 10;
  const now = Date.now();
  const beats: [string, unknown][] = Array.from({ length: 12 }, (_, i) => [
    `acousticsense/${n.slug}/${n.id}/telemetry`,
    { node_id: n.id, seq: base + i, event_time: new Date(now - (11 - i) * 10_000).toISOString(), score: n.threshold * 0.4, rssi: -66, infer_ms: 38, pending: 0, fw: "v1.1.0" },
  ]);
  await publish([...beats, [`acousticsense/${n.slug}/${n.id}/alert`, { node_id: n.id, seq: base + 50, event_time: new Date().toISOString(), anomaly_score: n.threshold * 2.2, threshold: n.threshold, status: "anomaly" }]]);

  await expect(row).toContainText("Normal", { timeout: 20_000 });
  await shot(machines, "08-live-machines");
  await expect.poll(() => kpi(dash, "Offline"), { timeout: 20_000 }).toBe(offlineBefore - 1);
  expect(await kpi(dash, "Healthy")).toBe(healthyBefore + 1);
  await shot(dash, "08-live-dashboard");
  await expect(detail.getByText("Online").first()).toBeVisible({ timeout: 20_000 });
  await shot(detail, "08-live-machine-detail");
  await expect(alerts.getByRole("row").filter({ hasText: n.name }).filter({ hasText: "Anomaly" }).first()).toBeVisible({ timeout: 20_000 });
  await shot(alerts, "08-live-alerts");
  await expect.poll(unread, { timeout: 20_000 }).toBeGreaterThan(before);
  await shot(dash, "08-live-bell");
  for (const p of [dash, machines, detail, alerts]) expect(await stillSamePage(p), `no reload on ${p.url()}`).toBe(true);

  // Tidy up: resolve the injected alert (the node turns Offline again by itself after the timeout).
  const [a] = await sql<{ id: number }>("SELECT id FROM alerts WHERE node_id = $1 AND severity = 'Anomaly' AND status <> 'Resolved' ORDER BY id DESC LIMIT 1", [n.id]);
  if (a) await dash.request.post(`/api/alerts/${a.id}/resolve`, { data: { actionTaken: "Other", notes: "E2E live-update test" }, headers: { "x-requested-with": "acoustic-sense" } });
  await mon.verify(info);
  await ctx.close();
});

function brokerPid(): string | null {
  try {
    const out = execSync("netstat -ano -p TCP", { encoding: "utf8" });
    const line = out.split(/\r?\n/).find((l) => /:1883\s/.test(l) && /LISTENING/.test(l));
    return line ? line.trim().split(/\s+/).pop()! : null;
  } catch {
    return null;
  }
}

test("Broker failure: banner appears, app keeps working, recovers on its own", async ({ page }, info) => {
  test.skip(process.platform !== "win32", "broker stop/start helper is written for Windows (netstat/taskkill)");
  test.setTimeout(180_000);
  const m = monitor(page);
  await apiLogin(page, "admin");
  await page.goto("/");
  await expect(page.getByText("Broker connected")).toBeVisible();
  const pid = brokerPid();
  expect(pid, "broker listening on 1883").toBeTruthy();
  execSync(`taskkill /PID ${pid} /T /F`);
  try {
    await expect(page.getByText(/Live updates paused/)).toBeVisible({ timeout: 60_000 });
    await expect(page.getByText(/Broker disconnected|Reconnecting/).first()).toBeVisible();
    await shot(page, "08-broker-down");
    // The app keeps working on last known data.
    await page.getByRole("link", { name: "Machines", exact: true }).click();
    await expect(page.getByText("Pump P-101").first()).toBeVisible();
  } finally {
    // Restart the broker (detached, so it keeps running for the demo after the tests).
    if (!brokerPid()) spawn("cmd", ["/c", "npm run broker"], { detached: true, stdio: "ignore", windowsHide: true }).unref();
  }
  await expect(page.getByText("Broker connected")).toBeVisible({ timeout: 90_000 });
  await expect(page.getByText(/Live updates paused/)).toHaveCount(0);
  await shot(page, "08-broker-recovered");
  await m.verify(info);
});
