import fs from "node:fs";
import path from "node:path";
import { expect, type Locator, type Page, type TestInfo } from "@playwright/test";
import pg from "pg";

// Demo password from the environment (the same DEMO_PASSWORD the seed used); never hard-coded.
export const PW = process.env.DEMO_PASSWORD ?? "";
if (!PW) throw new Error("Set DEMO_PASSWORD (the value used by npm run seed) before running the e2e tests.");
export const USERS = {
  admin: "hamza.ranjha@acousticsense.local",
  engineer: "faaiz.khan@acousticsense.local", // Wah Plant only
  viewer: "usman.ali@acousticsense.local", // Wah Plant only
  disabled: "bilal.ahmed@acousticsense.local",
} as const;
export type Role = keyof typeof USERS;

export const ROOT = process.cwd();
export const SHOTS = path.join(ROOT, "docs", "verification", "screens");
const MAIL = path.join(ROOT, "dev-mail");
fs.mkdirSync(SHOTS, { recursive: true });

/** Next keeps the previous route mounted but hidden after client navigation: always target the visible one. */
export const vis = (l: Locator) => l.locator("visible=true").first();

let ipSeq = 1;
const IP_BLOCK = 30 + Math.floor(Math.random() * 200);
export const freshIp = () => `10.${IP_BLOCK}.${Math.floor(ipSeq / 250)}.${ipSeq++ % 250}`;

/** Sign in through the API (fast); cookies land in the page's browser context. */
export async function apiLogin(page: Page, who: Role | string, password = PW) {
  const email = who in USERS ? USERS[who as Role] : who;
  const r = await page.request.post("/api/auth/login", {
    data: { email, password },
    headers: { "x-requested-with": "acoustic-sense", "x-forwarded-for": freshIp() },
  });
  expect(r.status(), `login ${email}`).toBe(200);
}

export async function shot(page: Page, name: string) {
  await page.waitForTimeout(300);
  await page.screenshot({ path: path.join(SHOTS, `${name}.png`), fullPage: false });
}

// ---- console + network monitor -------------------------------------------------------------
export interface Issue {
  kind: "console-error" | "console-warning" | "page-error" | "request-failed" | "http-error";
  text: string;
}
const LOG = path.join(ROOT, "docs", "verification", "browser-issues.json");

/**
 * Records console errors/warnings, uncaught page errors, failed requests and HTTP >= 400 responses.
 * `expected` lists URL fragments or statuses the test deliberately triggers (e.g. a 403 page).
 */
export function monitor(page: Page) {
  const issues: Issue[] = [];
  page.on("console", (m) => {
    if (m.type() === "error") issues.push({ kind: "console-error", text: m.text() });
    if (m.type() === "warning") issues.push({ kind: "console-warning", text: m.text() });
  });
  page.on("pageerror", (e) => issues.push({ kind: "page-error", text: String(e) }));
  page.on("requestfailed", (r) => {
    const f = r.failure()?.errorText ?? "";
    // Aborted SSE/prefetch requests on navigation are normal browser behaviour.
    if (/ERR_ABORTED|NS_BINDING_ABORTED/.test(f)) return;
    issues.push({ kind: "request-failed", text: `${r.method()} ${r.url()} ${f}` });
  });
  page.on("response", (r) => {
    if (r.status() >= 400) issues.push({ kind: "http-error", text: `${r.status()} ${r.request().method()} ${r.url()}` });
  });
  return {
    issues,
    /** Fails the test on unexpected issues; writes everything to docs/verification/browser-issues.json. */
    async verify(info: TestInfo, expected: (string | RegExp)[] = []) {
      const isExpected = (t: string) => expected.some((e) => (typeof e === "string" ? t.includes(e) : e.test(t)));
      // The browser also logs every expected 4xx as "Failed to load resource"; those mirror http-error entries.
      const unexpected = issues.filter((i) => {
        if (isExpected(i.text)) return false;
        if (i.kind === "console-error" && /Failed to load resource: the server responded with a status of (4\d\d)/.test(i.text)) {
          const st = /status of (\d+)/.exec(i.text)![1];
          return !issues.some((h) => h.kind === "http-error" && h.text.startsWith(st) && isExpected(h.text));
        }
        return true;
      });
      const all = fs.existsSync(LOG) ? JSON.parse(fs.readFileSync(LOG, "utf8")) : {};
      all[info.titlePath.slice(1).join(" > ")] = { issues, unexpected };
      fs.writeFileSync(LOG, JSON.stringify(all, null, 2));
      expect(unexpected, `unexpected browser issues:\n${unexpected.map((u) => `${u.kind}: ${u.text}`).join("\n")}`).toEqual([]);
    },
  };
}

// ---- database + mock mailbox ----------------------------------------------------------------
export async function sql<T = Record<string, unknown>>(q: string, p: unknown[] = []): Promise<T[]> {
  const c = new pg.Client(process.env.DATABASE_URL ?? "postgres://postgres:postgres@127.0.0.1:5432/postgres");
  await c.connect();
  try {
    return (await c.query(q, p)).rows as T[];
  } finally {
    await c.end();
  }
}

export async function mailLink(to: string, after: number, linkPath: string): Promise<string> {
  for (let i = 0; i < 60; i++) {
    const files = fs.existsSync(MAIL) ? fs.readdirSync(MAIL).filter((f) => f.endsWith(".eml")) : [];
    const recent = files
      .map((f) => ({ f, t: fs.statSync(path.join(MAIL, f)).mtimeMs }))
      .filter((x) => x.t >= after - 1000)
      .sort((a, b) => b.t - a.t);
    for (const r of recent) {
      const text = fs.readFileSync(path.join(MAIL, r.f), "utf8");
      if (!text.includes(`To: ${to}`)) continue;
      const m = new RegExp(`${linkPath.replace(/[/]/g, "\\/")}\\?token=([A-Za-z0-9_-]+)`).exec(text);
      if (m) return `${linkPath}?token=${m[1]}`;
    }
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error(`no ${linkPath} email for ${to}`);
}

/** Creates an active user with a known password (Admin API + set-password link), returns email. */
export async function createUser(page: Page, opts: { role?: "engineer" | "viewer"; name?: string; password: string }) {
  const email = `e2e.${Date.now().toString(36)}${Math.floor(Math.random() * 1e4)}@acousticsense.local`;
  const t0 = Date.now();
  const ctx = page.context();
  const admin = await ctx.request.post("/api/auth/login", { data: { email: USERS.admin, password: PW }, headers: { "x-requested-with": "acoustic-sense", "x-forwarded-for": freshIp() } });
  expect(admin.status()).toBe(200);
  const site = (await sql<{ id: number }>("SELECT id FROM sites WHERE slug='wah-plant'"))[0].id;
  const r = await ctx.request.post("/api/users", {
    data: { name: opts.name ?? "E2E Person", email, role: opts.role ?? "engineer", notifyVia: "Email", siteIds: [site] },
    headers: { "x-requested-with": "acoustic-sense" },
  });
  expect(r.status()).toBe(201);
  const link = await mailLink(email, t0, "/set-password");
  const token = link.split("token=")[1];
  const s = await ctx.request.post("/api/auth/reset", { data: { token, purpose: "set", password: opts.password }, headers: { "x-requested-with": "acoustic-sense" } });
  expect(s.status()).toBe(200);
  await ctx.clearCookies();
  return email;
}

/** True when the page has no horizontal scrollbar (layout fits the viewport). */
export async function noHorizontalOverflow(page: Page) {
  return page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1);
}
