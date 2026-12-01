import { expect, test } from "@playwright/test";
import { apiLogin, mailLink, monitor, shot, sql, vis } from "./helpers";

test("sign-up journey: request -> verify via dev-mail -> pending -> Admin approves -> user sees only approved sites", async ({ browser }, info) => {
  const email = `e2e.signup.${Date.now().toString(36)}@wahplant.pk`;
  const pw = "Gearbox&Bearing-77";
  const userCtx = await browser.newContext();
  const u = await userCtx.newPage();
  const mu = monitor(u);

  await u.goto("/login");
  await u.getByRole("link", { name: "Request access" }).click();
  await u.waitForURL(/\/signup$/);
  await vis(u.getByLabel("Full name")).fill("E2E Signup");
  await vis(u.getByLabel("Work email")).fill(email);
  await vis(u.getByLabel("Password", { exact: true })).fill("password123");
  await expect(u.getByText("Not a common password")).toBeVisible();
  await vis(u.getByLabel("Password", { exact: true })).fill(pw);
  await vis(u.getByLabel("Confirm password")).fill(pw);
  await vis(u.getByLabel("Wah Plant")).check();
  await vis(u.getByLabel(/Why do you need access/)).fill("E2E verification run");
  await vis(u.getByLabel(/I understand this system/)).check();
  await shot(u, "02-signup-form");
  await u.waitForTimeout(3200); // minimum form-fill time (bot check)
  const t0 = Date.now();
  await u.getByRole("button", { name: "Request access" }).click();
  await u.waitForURL(/\/signup\/sent/);
  await expect(u.getByText(email)).toBeVisible();
  await expect(u.getByRole("button", { name: /Resend email in \d+s/ })).toBeDisabled();
  await shot(u, "02-signup-sent");

  const [row] = await sql<{ role: string; status: string }>("SELECT role, status FROM users WHERE email = $1", [email]);
  expect(row).toEqual({ role: "viewer", status: "pending_verification" });

  const link = await mailLink(email, t0, "/verify-email");
  await u.goto(link);
  await expect(u.getByText("Email verified. Your request is waiting for administrator approval.")).toBeVisible();
  await shot(u, "02-verify-success");
  await u.goto(link);
  await expect(u.getByRole("heading", { name: "Link not valid" })).toBeVisible();
  await shot(u, "02-verify-reused");

  await u.goto("/login");
  await vis(u.getByLabel("Email")).fill(email);
  await vis(u.getByLabel("Password", { exact: true })).fill(pw);
  await u.getByRole("button", { name: "Sign in" }).click();
  await u.waitForURL(/\/pending/);
  await expect(u.getByRole("heading", { name: "Waiting for approval" })).toBeVisible();
  await shot(u, "02-pending");

  // Admin approves
  const adminCtx = await browser.newContext();
  const a = await adminCtx.newPage();
  const ma = monitor(a);
  await apiLogin(a, "admin");
  await a.goto("/users?tab=requests");
  const reqRow = a.getByRole("row").filter({ hasText: email });
  await expect(reqRow).toBeVisible();
  await expect(reqRow.getByText("Verified")).toBeVisible();
  await shot(a, "02-admin-pending-requests");
  await reqRow.getByRole("button", { name: "Approve" }).click();
  const dlg = a.getByRole("dialog");
  await dlg.getByLabel("Role").selectOption("engineer");
  await expect(dlg.getByLabel(/^Wah Plant/)).toBeChecked();
  await shot(a, "02-admin-approve-dialog");
  await dlg.getByRole("button", { name: "Approve access" }).click();
  await expect(a.getByText(/approved/).first()).toBeVisible();

  // New user signs in and sees only Wah Plant
  await u.getByRole("button", { name: "Sign out" }).click();
  await u.waitForURL(/\/login/);
  await vis(u.getByLabel("Email")).fill(email);
  await vis(u.getByLabel("Password", { exact: true })).fill(pw);
  await u.getByRole("button", { name: "Sign in" }).click();
  await u.waitForURL((x) => x.pathname === "/");
  await u.goto("/machines?view=table");
  await expect(u.getByText("Pump P-101").first()).toBeVisible();
  await expect(u.getByText("Taxila Pumping Station")).toHaveCount(0);
  await shot(u, "02-new-user-machines");

  await mu.verify(info, ["403 POST", "/api/auth/login", "410 POST", "/api/auth/verify-email", "401 GET"]);
  await ma.verify(info);
  await userCtx.close();
  await adminCtx.close();
});
