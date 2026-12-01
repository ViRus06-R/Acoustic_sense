import { expect, test } from "@playwright/test";
import { apiLogin, createUser, freshIp, mailLink, monitor, shot, sql, vis } from "./helpers";

test.describe("Signed-out visitor: sign-in page", () => {
  test("sign in page renders with all controls", async ({ page }, info) => {
    const m = monitor(page);
    await page.goto("/login");
    await expect(page.getByRole("heading", { name: "Sign in" })).toBeVisible();
    await expect(vis(page.getByLabel("Email"))).toBeVisible();
    await expect(vis(page.getByLabel("Password", { exact: true }))).toBeVisible();
    await expect(page.getByText("Remember me on this device")).toBeVisible();
    await expect(page.getByRole("link", { name: "Forgot password?" })).toBeVisible();
    await expect(page.getByRole("link", { name: "Request access" })).toBeVisible();
    await expect(page.getByText("Access is role-based and approved by an administrator.")).toBeVisible();
    await shot(page, "01-login");
    await m.verify(info);
  });

  test("protected page redirects a visitor to sign in", async ({ page }, info) => {
    const m = monitor(page);
    await page.goto("/alerts");
    await page.waitForURL(/\/login/);
    expect(page.url()).toContain("next=%2Falerts");
    await m.verify(info, ["401 GET", "/api/auth/me", "/api/auth/refresh"]);
  });

  test("show-password toggle reveals and hides the password", async ({ page }) => {
    await page.goto("/login");
    const pw = vis(page.getByLabel("Password", { exact: true }));
    await pw.fill("secret-value");
    await expect(pw).toHaveAttribute("type", "password");
    await page.getByRole("button", { name: "Show password" }).click();
    await expect(pw).toHaveAttribute("type", "text");
    await shot(page, "01-login-show-password");
    await page.getByRole("button", { name: "Hide password" }).click();
    await expect(pw).toHaveAttribute("type", "password");
  });

  test("invalid password shows the generic message", async ({ page }, info) => {
    const m = monitor(page);
    await page.goto("/login");
    await vis(page.getByLabel("Email")).fill("usman.ali@acousticsense.local");
    await vis(page.getByLabel("Password", { exact: true })).fill("not-the-password");
    await page.getByRole("button", { name: "Sign in" }).click();
    await expect(page.getByText(/Invalid email or password\./)).toBeVisible();
    await shot(page, "01-login-invalid");
    await m.verify(info, ["401 POST", "/api/auth/login"]);
    await sql("UPDATE users SET failed_attempts = 0 WHERE email = 'usman.ali@acousticsense.local'");
  });

  test("lockout message with countdown after repeated failures", async ({ page }, info) => {
    const m = monitor(page);
    const ghost = `lockout.${Date.now()}@acousticsense.local`; // unknown emails lock exactly like real ones
    await page.goto("/login");
    for (let i = 0; i < 5; i++) {
      await vis(page.getByLabel("Email")).fill(ghost);
      await vis(page.getByLabel("Password", { exact: true })).fill(`wrong-${i}`);
      await page.getByRole("button", { name: "Sign in" }).click();
      await page.waitForTimeout(500);
    }
    await expect(page.getByText(/Account locked, try again in/)).toBeVisible();
    await expect(page.getByRole("button", { name: "Sign in" })).toBeDisabled();
    await shot(page, "01-login-locked");
    await m.verify(info, ["401 POST", "423 POST", "/api/auth/login"]);
  });

  test("valid sign in with Remember me lands on the dashboard; persistent refresh cookie", async ({ page }, info) => {
    const m = monitor(page);
    await page.goto("/login");
    await vis(page.getByLabel("Email")).fill("usman.ali@acousticsense.local");
    await vis(page.getByLabel("Password", { exact: true })).fill("AcousticDemo#2026");
    await page.getByText("Remember me on this device").click();
    await page.getByRole("button", { name: "Sign in" }).click();
    await page.waitForURL((u) => u.pathname === "/");
    await expect(page.getByText("Fleet overview").first()).toBeVisible();
    const rt = (await page.context().cookies()).find((c) => c.name === "as_rt");
    expect(rt?.httpOnly).toBe(true);
    expect(rt?.sameSite).toBe("Strict");
    expect(rt!.expires).toBeGreaterThan(Date.now() / 1000 + 29 * 86400); // 30 days
    await m.verify(info);
  });

  test("forgot password -> email link -> reset -> sign in; reused and expired links rejected", async ({ page }, info) => {
    const m = monitor(page);
    // Forgot-password is limited to 5 per hour per IP; give this run its own address so repeated
    // test runs from the same machine do not hit the (correct) 429.
    await page.setExtraHTTPHeaders({ "x-forwarded-for": freshIp() });
    const email = await createUser(page, { password: "Pump#Seal-Ring-41" });
    await page.goto("/login");
    await page.getByRole("link", { name: "Forgot password?" }).click();
    await page.waitForURL(/forgot-password/);
    const t0 = Date.now();
    await vis(page.getByLabel("Email")).fill(email);
    await page.getByRole("button", { name: "Send reset link" }).click();
    await expect(page.getByText(/If an account exists for that email/)).toBeVisible();
    await shot(page, "01-forgot-sent");
    const link = await mailLink(email, t0, "/reset-password");
    await page.goto(link);
    await vis(page.getByLabel("New password")).fill("Pump#Seal-Ring-42");
    await vis(page.getByLabel("Confirm new password")).fill("Pump#Seal-Ring-42");
    await shot(page, "01-reset-form");
    await page.getByRole("button", { name: "Update password" }).click();
    await page.waitForURL(/\/login\?reset=1/);
    await expect(page.getByText("Your password was updated.")).toBeVisible();
    await vis(page.getByLabel("Email")).fill(email);
    await vis(page.getByLabel("Password", { exact: true })).fill("Pump#Seal-Ring-42");
    await page.getByRole("button", { name: "Sign in" }).click();
    await page.waitForURL((u) => u.pathname === "/");
    // reused link
    await page.goto(link);
    await expect(page.getByRole("heading", { name: "Link not valid" })).toBeVisible();
    await shot(page, "01-reset-reused");
    // expired link
    const t1 = Date.now();
    await page.request.post("/api/auth/forgot", { data: { email }, headers: { "x-requested-with": "acoustic-sense", "x-forwarded-for": freshIp() } });
    const link2 = await mailLink(email, t1, "/reset-password");
    await sql("UPDATE email_tokens SET expires_at = now() - interval '1 minute' WHERE type = 'reset' AND used_at IS NULL");
    await page.goto(link2);
    await expect(page.getByRole("heading", { name: "Link expired" })).toBeVisible();
    await expect(page.getByRole("link", { name: "Request a new link" })).toBeVisible();
    await shot(page, "01-reset-expired");
    await m.verify(info);
  });

  test("session expiry redirects to sign in with a message and returns to the previous page", async ({ page }, info) => {
    const m = monitor(page);
    await apiLogin(page, "engineer");
    await page.goto("/alerts?status=Open");
    await expect(page.getByText("Alert centre").first()).toBeVisible();
    await page.context().clearCookies(); // both access and refresh token gone = session over
    await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    await page.getByRole("link", { name: "Machines" }).click();
    await page.waitForURL(/\/login\?expired=1/);
    await expect(page.getByText("Your session expired. Please sign in again.")).toBeVisible();
    const next = new URL(page.url()).searchParams.get("next")!;
    expect(next).toMatch(/^\/(alerts|machines)/); // the page the user was on when the session ended
    await shot(page, "01-session-expired");
    await vis(page.getByLabel("Email")).fill("faaiz.khan@acousticsense.local");
    await vis(page.getByLabel("Password", { exact: true })).fill("AcousticDemo#2026");
    await page.getByRole("button", { name: "Sign in" }).click();
    await page.waitForURL((u) => u.pathname + u.search === next);
    await m.verify(info, ["401 GET", "401 POST", "/api/auth/refresh"]);
  });

  test("unknown URL shows the 404 page", async ({ page }) => {
    await apiLogin(page, "viewer");
    await page.goto("/this-does-not-exist");
    await expect(page.getByText("This page could not be found")).toBeVisible();
    await shot(page, "01-404");
  });

  test("disabled account gets a clear message", async ({ page }) => {
    await page.goto("/login");
    await vis(page.getByLabel("Email")).fill("bilal.ahmed@acousticsense.local");
    await vis(page.getByLabel("Password", { exact: true })).fill("AcousticDemo#2026");
    await page.getByRole("button", { name: "Sign in" }).click();
    await expect(page.getByText("Account disabled. Contact your administrator.")).toBeVisible();
    await shot(page, "01-login-disabled");
  });
});
