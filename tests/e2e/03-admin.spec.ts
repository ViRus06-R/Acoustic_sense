import { expect, test, type Page } from "@playwright/test";
import { apiLogin, createUser, monitor, shot, sql, vis } from "./helpers";

test.describe("Admin: every page and its main actions", () => {
  test.beforeEach(async ({ page }) => {
    await apiLogin(page, "admin");
  });

  test("Dashboard: KPI cards, machine cards, recent alerts, fleet chart", async ({ page }, info) => {
    const m = monitor(page);
    await page.goto("/");
    await expect(page.getByText("Fleet overview").first()).toBeVisible();
    for (const k of ["Monitored", "Healthy", "Warning", "Anomaly", "Offline"]) await expect(page.getByText(k, { exact: true }).first()).toBeVisible();
    await expect(page.getByText("Recent alerts")).toBeVisible();
    await expect(page.getByText("Pump P-101").first()).toBeVisible();
    await shot(page, "03-dashboard");
    await m.verify(info);
  });

  test("Machines: cards and table views, filters kept in the URL", async ({ page }, info) => {
    const m = monitor(page);
    await page.goto("/machines");
    await expect(page.getByText("Pump P-101").first()).toBeVisible();
    await shot(page, "03-machines-cards");
    await page.getByRole("button", { name: "Table" }).click();
    await expect(page).toHaveURL(/view=table/);
    await expect(page.getByRole("columnheader").first()).toBeVisible();
    await shot(page, "03-machines-table");
    await vis(page.getByLabel("Type")).selectOption("Pump");
    await expect(page).toHaveURL(/type=Pump/);
    await page.reload();
    await expect(vis(page.getByLabel("Type"))).toHaveValue("Pump");
    await expect(page.getByRole("button", { name: "Table" })).toHaveAttribute("aria-pressed", "true");
    await vis(page.getByPlaceholder("Search by machine or node ID")).fill("zzz-no-such-machine");
    await expect(page.getByText(/No machines/i).first()).toBeVisible();
    await shot(page, "03-machines-empty");
    await m.verify(info);
  });

  test("Machine detail: range tabs, events table, acknowledge, CSV export", async ({ page }, info) => {
    const m = monitor(page);
    const [mach] = await sql<{ id: number }>("SELECT id FROM machines WHERE name = 'Pump P-101'");
    await page.goto(`/machines/${mach.id}`);
    await expect(page.getByText("Anomaly score (reconstruction MSE)")).toBeVisible();
    for (const r of ["1 h", "7 d", "30 d", "24 h"]) {
      await page.getByRole("tab", { name: r }).click();
      await expect(page.getByRole("tab", { name: r })).toHaveAttribute("aria-selected", "true");
    }
    await expect(page.getByText("Detection events")).toBeVisible();
    await shot(page, "03-machine-detail");
    const dl = page.waitForEvent("download");
    await page.getByRole("link", { name: /Export CSV/ }).or(page.getByRole("button", { name: /Export CSV/ })).first().click();
    const file = await dl;
    expect(file.suggestedFilename()).toMatch(/\.csv$/);
    // Labelled "Acknowledge #A-xxxx" when an open event exists, otherwise "Acknowledge" (disabled).
    const ack = page.getByRole("button", { name: /^Acknowledge/ });
    await expect(ack).toBeVisible();
    if (await ack.isEnabled()) {
      await ack.click();
      await expect(page.getByText(/acknowledged/i).first()).toBeVisible();
    }
    await shot(page, "03-machine-detail-after-ack");
    await m.verify(info);
  });

  test("Alerts: filters, detail panel, assign, resolve with maintenance record", async ({ page }, info) => {
    const m = monitor(page);
    await page.goto("/alerts");
    await expect(page.getByText("Alert centre").first()).toBeVisible();
    await vis(page.getByLabel("Status")).selectOption("Open");
    await expect(page).toHaveURL(/status=Open/);
    await shot(page, "03-alerts-open");
    const [a] = await sql<{ id: number }>("SELECT id FROM alerts WHERE status = 'Open' AND site_id = (SELECT id FROM sites WHERE slug='wah-plant') ORDER BY detected_at DESC LIMIT 1");
    test.skip(!a, "no open alert to act on");
    await page.goto(`/alerts?id=${a.id}`);
    await expect(page.getByText(`Alert #A-${2180 + a.id}`)).toBeVisible();
    await page.getByRole("button", { name: /^Assign/ }).click();
    await page.getByRole("option", { name: /Faaiz Khan/ }).click();
    await expect(page.getByText("Assigned to Faaiz Khan").first()).toBeVisible();
    await page.getByRole("button", { name: "Mark as resolved" }).click();
    await expect(page.getByText("Action taken is required").first()).toBeVisible();
    await shot(page, "03-alert-resolve-validation");
    await vis(page.getByLabel("Action taken")).selectOption("Bearing lubricated");
    await vis(page.getByLabel("Notes")).fill(`<img src=x onerror="window.__xss=1"> E2E note`);
    await vis(page.getByLabel("Downtime (min)")).fill("20");
    await page.getByRole("button", { name: "Mark as resolved" }).click();
    await expect(page.getByText("Resolved").first()).toBeVisible();
    await expect(page.getByText(`<img src=x onerror="window.__xss=1"> E2E note`)).toBeVisible(); // rendered as text
    expect(await page.evaluate(() => (window as unknown as { __xss?: number }).__xss)).toBeUndefined();
    await shot(page, "03-alert-resolved");
    await m.verify(info);
  });

  test("Nodes: list KPIs, detail, register with copy-once credentials", async ({ page, context }, info) => {
    const m = monitor(page);
    await context.grantPermissions(["clipboard-read", "clipboard-write"]);
    await page.goto("/nodes");
    for (const k of ["Total nodes", "Online", "Offline", "Offline logs pending", "Firmware outdated"]) await expect(page.getByText(k, { exact: true }).first()).toBeVisible();
    await shot(page, "03-nodes");
    await page.goto("/nodes/AS-N-007");
    await expect(page.getByText("Offline log sync history")).toBeVisible();
    await shot(page, "03-node-detail");
    await page.goto("/nodes");
    await page.getByRole("button", { name: "Register node" }).click();
    const dlg = page.getByRole("dialog");
    await expect(dlg.getByLabel("Node ID")).toHaveValue(/AS-N-\d{3}/);
    const nodeId = await dlg.getByLabel("Node ID").inputValue();
    await shot(page, "03-node-register");
    await dlg.getByRole("button", { name: "Register node" }).click();
    await expect(page.getByText(`Node ${nodeId} registered`).first()).toBeVisible();
    await expect(page.getByText("Copy the password now.")).toBeVisible();
    await page.getByRole("button", { name: "Copy MQTT password" }).click();
    const clip = await page.evaluate(() => navigator.clipboard.readText());
    expect(clip.length).toBeGreaterThanOrEqual(16);
    const [n] = await sql<{ h: string }>("SELECT mqtt_password_hash h FROM nodes WHERE id = $1", [nodeId]);
    expect(n.h.startsWith("$7$")).toBe(true);
    expect(n.h).not.toContain(clip);
    await shot(page, "03-node-credentials");
    await page.request.delete(`/api/nodes/${nodeId}`, { headers: { "x-requested-with": "acoustic-sense" } }); // clean up
    await m.verify(info);
  });

  test("Reports: build, preview, CSV, print view", async ({ page }, info) => {
    const m = monitor(page);
    await page.goto("/reports");
    await expect(page.getByText("No report yet")).toBeVisible();
    await page.getByRole("button", { name: "Generate report" }).click();
    await expect(page.getByText(/Mean time to acknowledge/i).first()).toBeVisible();
    await shot(page, "03-report-preview");
    const dl = page.waitForEvent("download");
    await page.getByRole("link", { name: "Export CSV" }).click();
    const f = await dl;
    expect(f.suggestedFilename()).toMatch(/^alerts-report-.*\.csv$/);
    const popup = page.waitForEvent("popup");
    await page.getByRole("link", { name: /Print \/ Save as PDF/ }).click();
    const p = await popup;
    await p.waitForLoadState();
    await expect(p.getByText("Alert summary").first()).toBeVisible();
    await p.screenshot({ path: "docs/verification/screens/03-report-print.png" });
    await m.verify(info);
  });

  test("Settings: all 7 tabs render", async ({ page }, info) => {
    const m = monitor(page);
    const tabs: [string, string][] = [
      ["general", "Organisation name"],
      ["sites", "Add site"],
      ["detection", "Heartbeat timeout"],
      ["notifications", "Quiet hours"],
      ["security", "Self-registration"],
      ["broker", "Broker host"],
      ["retention", "Telemetry retention"],
    ];
    for (const [id, marker] of tabs) {
      await page.goto(`/settings?tab=${id}`);
      await expect(page.getByText(marker, { exact: false }).first()).toBeVisible();
      await shot(page, `03-settings-${id}`);
    }
    // validation + save round-trip (detection heartbeat timeout)
    await page.goto("/settings?tab=detection");
    const hb = vis(page.getByLabel("Heartbeat timeout"));
    const before = await hb.inputValue();
    await hb.fill("5");
    await page.getByRole("button", { name: /^Save/ }).click();
    await expect(page.getByText("Min 15 s").first()).toBeVisible();
    await shot(page, "03-settings-validation");
    await hb.fill(before);
    await m.verify(info, ["400 PUT", "/api/settings/detection"]);
  });

  test("Users: add, edit, reset, disable/enable, pending tab, audit log", async ({ page }, info) => {
    const m = monitor(page);
    const email = `e2e.user.${Date.now().toString(36)}@acousticsense.local`;
    await page.goto("/users");
    await page.getByRole("button", { name: "Add user" }).click();
    const dlg = page.getByRole("dialog");
    await dlg.getByLabel("Full name").fill("E2E Added");
    await dlg.getByLabel("Email").fill(email);
    await dlg.getByLabel("Role").selectOption("viewer");
    await dlg.getByLabel(/^Wah Plant/).check();
    await shot(page, "03-users-add");
    await dlg.getByRole("button", { name: "Create user" }).click();
    await expect(page.getByText("User created").first()).toBeVisible();
    await vis(page.getByLabel("Search users")).fill(email);
    const row = page.getByRole("row").filter({ hasText: email });
    await expect(row).toBeVisible();
    await row.getByRole("button", { name: "Edit" }).click();
    await page.getByRole("dialog").getByLabel("Full name").fill("E2E Edited");
    await page.getByRole("dialog").getByRole("button", { name: "Save changes" }).click();
    await expect(page.getByText("User updated").first()).toBeVisible();
    await row.getByRole("button", { name: "Reset" }).click();
    await page.getByRole("button", { name: "Send reset link" }).click();
    await expect(page.getByText("Password link sent").first()).toBeVisible();
    await row.getByRole("button", { name: "Disable" }).click();
    await page.getByRole("button", { name: "Disable user" }).click();
    await expect(row.getByText("Disabled")).toBeVisible();
    await shot(page, "03-users-disabled");
    await row.getByRole("button", { name: "Enable" }).click();
    await page.getByRole("button", { name: "Enable user" }).click();
    await expect(row.getByText("Active")).toBeVisible();
    await page.getByRole("tab", { name: /Pending requests/ }).click();
    await expect(page.getByText("Invite codes")).toBeVisible();
    await shot(page, "03-users-pending-tab");
    await page.goto("/audit");
    await vis(page.getByLabel("Search audit log")).fill(email);
    await expect(page.getByText("user.created").or(page.getByText(/created/i)).first()).toBeVisible();
    await shot(page, "03-audit-log");
    await m.verify(info);
  });

  test("Bell, account menu, profile, change password, sign out", async ({ page }, info) => {
    const m = monitor(page);
    const pw = "Valve#Stem-Packing-31";
    const email = await createUser(page, { password: pw });
    await apiLogin(page, email, pw);
    await page.goto("/");
    await page.getByRole("button", { name: /^Notifications/ }).click();
    await expect(page.getByRole("dialog", { name: "Notifications" })).toBeVisible();
    await shot(page, "03-bell-open");
    await page.keyboard.press("Escape");
    await page.getByRole("button", { name: /E2E Person/ }).click();
    await expect(page.getByRole("menuitem", { name: "My profile" })).toBeVisible();
    await shot(page, "03-account-menu");
    await page.getByRole("menuitem", { name: "My profile" }).click();
    await expect(page.getByRole("heading", { name: "Active sessions" })).toBeVisible();
    await expect(page.getByText("This device")).toBeVisible();
    await shot(page, "03-profile");
    await page.goto("/profile/password");
    await vis(page.getByLabel("Current password")).fill(pw);
    await vis(page.getByLabel("New password")).fill("Valve#Stem-Packing-32");
    await vis(page.getByLabel("Confirm new password")).fill("Valve#Stem-Packing-32");
    await shot(page, "03-change-password");
    await page.getByRole("button", { name: /Change password|Update password|Save/ }).click();
    await expect(page.getByText("Password changed").first()).toBeVisible();
    await page.getByRole("button", { name: /E2E Person/ }).click();
    await page.getByRole("menuitem", { name: "Sign out", exact: true }).click();
    await page.waitForURL(/\/login\?signedout=1/);
    await expect(page.getByText("You have been signed out.")).toBeVisible();
    await m.verify(info);
  });
});

export async function expectNoActionButtons(page: Page) {
  for (const name of [/^Acknowledge/, /^Assign/, "Mark as resolved", "Register node", "Add machine", "Edit"]) {
    await expect(page.getByRole("button", { name })).toHaveCount(0);
  }
}
