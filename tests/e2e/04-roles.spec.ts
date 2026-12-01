import { expect, test } from "@playwright/test";
import { apiLogin, monitor, shot, sql } from "./helpers";

test.describe("Role checks in the browser", () => {
  test("Viewer sees no action buttons anywhere", async ({ page }, info) => {
    const m = monitor(page);
    await apiLogin(page, "viewer");
    const [mach] = await sql<{ id: number }>("SELECT id FROM machines WHERE name = 'Pump P-101'");
    const [al] = await sql<{ id: number }>("SELECT id FROM alerts WHERE site_id = (SELECT id FROM sites WHERE slug='wah-plant') AND status <> 'Resolved' ORDER BY id DESC LIMIT 1");
    await page.goto("/machines");
    await expect(page.getByText("Pump P-101").first()).toBeVisible();
    await expect(page.getByRole("button", { name: "Add machine" })).toHaveCount(0);
    await page.goto(`/machines/${mach.id}`);
    await expect(page.getByText("Detection events")).toBeVisible();
    await expect(page.getByRole("button", { name: /^Acknowledge/ })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Machine actions" })).toHaveCount(0);
    await shot(page, "04-viewer-machine-detail");
    await page.goto(`/alerts?id=${al.id}`);
    await expect(page.getByText(/You have read-only access/)).toBeVisible();
    for (const name of [/^Acknowledge/, /^Assign/, "Mark as resolved"]) await expect(page.getByRole("button", { name })).toHaveCount(0);
    await shot(page, "04-viewer-alert");
    await page.goto("/nodes");
    await expect(page.getByRole("button", { name: "Register node" })).toHaveCount(0);
    await page.goto("/nodes/AS-N-007");
    await expect(page.getByRole("button", { name: "Node actions" })).toHaveCount(0);
    await shot(page, "04-viewer-node");
    await page.goto("/reports");
    await page.getByRole("button", { name: "Generate report" }).click();
    await expect(page.getByText(/Mean time to acknowledge/i).first()).toBeVisible();
    await expect(page.getByRole("link", { name: "Export CSV" })).toHaveCount(0);
    await expect(page.getByText("ADMINISTRATION")).toHaveCount(0);
    await m.verify(info);
  });

  test("Viewer and Engineer get the 403 page on Users, Settings and Audit log (direct URL)", async ({ page }, info) => {
    const m = monitor(page);
    for (const who of ["viewer", "engineer"] as const) {
      await page.context().clearCookies();
      await apiLogin(page, who);
      for (const p of ["/users", "/settings", "/audit"]) {
        await page.goto(p);
        await expect(page.getByText("You do not have access to this page")).toBeVisible();
        await expect(page.getByText("ERROR 403")).toBeVisible();
      }
      await shot(page, `04-${who}-403`);
    }
    await m.verify(info, [/403 GET .*\/api\/(users|settings|audit)/, "401"]);
  });

  test("Engineer cannot open another site's machine (404 page)", async ({ page }, info) => {
    const m = monitor(page);
    await apiLogin(page, "engineer");
    const [other] = await sql<{ id: number }>("SELECT id FROM machines WHERE site_id = (SELECT id FROM sites WHERE slug='taxila-pumping-station') ORDER BY id LIMIT 1");
    await page.goto(`/machines/${other.id}`);
    await expect(page.getByText(/could not be found/).first()).toBeVisible();
    await shot(page, "04-engineer-other-site-404");
    await m.verify(info, [/404 GET .*\/api\/machines\//]);
  });

  test("Engineer sees operate actions but no Administration menu", async ({ page }, info) => {
    const m = monitor(page);
    await apiLogin(page, "engineer");
    await page.goto("/");
    await expect(page.getByText("ADMINISTRATION")).toHaveCount(0);
    const [al] = await sql<{ id: number }>("SELECT id FROM alerts WHERE site_id = (SELECT id FROM sites WHERE slug='wah-plant') AND status = 'Open' ORDER BY id DESC LIMIT 1");
    if (al) {
      await page.goto(`/alerts?id=${al.id}`);
      await expect(page.getByRole("button", { name: "Mark as resolved" })).toBeVisible();
    }
    await shot(page, "04-engineer-alert");
    await m.verify(info);
  });

  test("Admin sees everything", async ({ page }, info) => {
    const m = monitor(page);
    await apiLogin(page, "admin");
    await page.goto("/");
    for (const n of ["Dashboard", "Machines", "Alerts", "Nodes", "Reports", "Users", "Audit log", "Settings"]) {
      await expect(page.getByRole("link", { name: new RegExp(`^${n}`) }).first()).toBeVisible();
    }
    await shot(page, "04-admin-nav");
    await m.verify(info);
  });
});
