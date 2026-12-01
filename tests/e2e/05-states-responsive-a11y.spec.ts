import { expect, test } from "@playwright/test";
import { apiLogin, monitor, noHorizontalOverflow, shot, vis } from "./helpers";

test.describe("System states", () => {
  test("loading skeleton while data loads", async ({ page }) => {
    await apiLogin(page, "admin");
    await page.route("**/api/alerts?*", async (r) => {
      await new Promise((res) => setTimeout(res, 2500));
      await r.continue();
    });
    await page.goto("/alerts");
    await expect(page.locator(".animate-pulse").first()).toBeVisible();
    await shot(page, "05-loading-skeleton");
    await page.unroute("**/api/alerts?*");
  });

  test("empty state", async ({ page }) => {
    await apiLogin(page, "admin");
    await page.goto("/audit?q=zz-no-such-entry-zz");
    await expect(page.getByText("No audit entries")).toBeVisible();
    await shot(page, "05-empty-state");
  });

  test("error state with Retry recovers", async ({ page }) => {
    await apiLogin(page, "admin");
    let fail = true;
    // Without the live stream nothing else re-fetches in the background, so only Retry can recover.
    // (With it, the page also recovers on its own once the server answers again.)
    await page.route("**/api/stream", (r) => r.abort());
    await page.route(/\/api\/nodes(\?|$)/, (r) => (fail ? r.fulfill({ status: 500, contentType: "application/json", body: JSON.stringify({ error: "Something went wrong on the server." }) }) : r.continue()));
    await page.goto("/nodes");
    await expect(page.getByRole("button", { name: /Retry|Try again/ }).first()).toBeVisible();
    await shot(page, "05-error-state");
    fail = false;
    await page.getByRole("button", { name: /Retry|Try again/ }).first().click();
    await expect(page.getByText("AS-N-007").first()).toBeVisible();
  });
});

test.describe("Responsive layout (1440 / 1024 / 768)", () => {
  for (const width of [1440, 1024, 768]) {
    test(`no horizontal overflow at ${width}px`, async ({ page }, info) => {
      const m = monitor(page);
      await page.setViewportSize({ width, height: 900 });
      await page.goto("/login");
      expect(await noHorizontalOverflow(page), "/login").toBe(true);
      await shot(page, `06-${width}-login`);
      await apiLogin(page, "admin");
      const broken: string[] = [];
      for (const p of ["/", "/machines", "/alerts", "/nodes", "/reports", "/users", "/settings"]) {
        await page.goto(p);
        await page.waitForLoadState("networkidle").catch(() => {});
        await page.waitForTimeout(800);
        if (!(await noHorizontalOverflow(page))) broken.push(p);
        await shot(page, `06-${width}-${p === "/" ? "dashboard" : p.slice(1)}`);
      }
      expect(broken, `pages wider than ${width}px`).toEqual([]);
      await m.verify(info);
    });
  }
});

test.describe("Basic accessibility", () => {
  test("keyboard-only sign in with visible focus", async ({ page }) => {
    await page.goto("/login");
    await page.locator("body").click({ position: { x: 5, y: 5 } });
    let reachedEmail = false;
    for (let i = 0; i < 15 && !reachedEmail; i++) {
      await page.keyboard.press("Tab");
      reachedEmail = await page.evaluate(() => (document.activeElement as HTMLInputElement | null)?.type === "email");
    }
    expect(reachedEmail, "Tab reaches the email field").toBe(true);
    const ring = await page.evaluate(() => {
      const s = getComputedStyle(document.activeElement!);
      return `${s.outlineStyle} ${s.outlineWidth} ${s.boxShadow}`;
    });
    expect(ring === "none 0px none", `focus indicator: ${ring}`).toBe(false);
    await shot(page, "07-keyboard-focus-email");
    await page.keyboard.type("usman.ali@acousticsense.local");
    await page.keyboard.press("Tab");
    await page.keyboard.type("AcousticDemo#2026");
    await page.keyboard.press("Enter");
    await page.waitForURL((u) => u.pathname === "/");
  });

  test("modal is keyboard operable: focus stays inside, Escape closes", async ({ page }) => {
    await apiLogin(page, "admin");
    await page.goto("/users");
    const add = page.getByRole("button", { name: "Add user" });
    await add.focus();
    await page.keyboard.press("Enter");
    const dlg = page.getByRole("dialog");
    await expect(dlg).toBeVisible();
    for (let i = 0; i < 25; i++) {
      await page.keyboard.press("Tab");
      const inside = await dlg.evaluate((d) => d.contains(document.activeElement));
      expect(inside, `focus left the dialog after ${i + 1} Tab presses`).toBe(true);
    }
    await shot(page, "07-modal-focus");
    await page.keyboard.press("Escape");
    await expect(dlg).toHaveCount(0);
  });

  test("form inputs have accessible labels; statuses are shown as text", async ({ page }) => {
    const unlabeled: string[] = [];
    for (const [who, p] of [
      [null, "/login"],
      [null, "/signup"],
      ["admin", "/machines?view=table"],
      ["admin", "/settings?tab=security"],
      ["admin", "/reports"],
    ] as const) {
      if (who) await apiLogin(page, who);
      await page.goto(p);
      await page.waitForTimeout(1200);
      const bad = await page.evaluate(() =>
        [...document.querySelectorAll("input:not([type=hidden]), select, textarea")]
          .filter((el) => (el as HTMLElement).offsetParent !== null && el.getAttribute("aria-hidden") !== "true" && !el.closest("[aria-hidden=true]"))
          .filter((el) => {
            const id = el.id;
            const byFor = id && document.querySelector(`label[for="${CSS.escape(id)}"]`);
            return !(byFor || el.closest("label") || el.getAttribute("aria-label") || el.getAttribute("aria-labelledby"));
          })
          .map((el) => `${el.tagName.toLowerCase()}[name=${el.getAttribute("name")}][placeholder=${el.getAttribute("placeholder")}]`),
      );
      unlabeled.push(...bad.map((b) => `${p}: ${b}`));
    }
    expect(unlabeled).toEqual([]);
    await page.goto("/machines?view=table");
    // Status pills carry a text label next to the colour dot (Offline is always present: AS-N-019 is dropped in the mixed scenario).
    for (const s of ["Normal", "Offline"]) await expect(vis(page.getByText(s, { exact: true }))).toBeVisible();
  });
});
