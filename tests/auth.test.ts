/**
 * Authentication & authorization acceptance tests, against real route handlers and a private in-memory
 * Postgres (PGlite). Each "browser" keeps its own cookie jar, so these exercise the same cookies,
 * CSRF header and status codes as the web app.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { PGLiteSocketServer } from "@electric-sql/pglite-socket";
import { NextRequest } from "next/server";

type Handler = (r: NextRequest, c: { params: Promise<Record<string, string>> }) => Promise<Response>;
type Mod = Record<string, Handler>;
const R = {
  login: () => import("@/app/api/auth/login/route"),
  logout: () => import("@/app/api/auth/logout/route"),
  refresh: () => import("@/app/api/auth/refresh/route"),
  me: () => import("@/app/api/auth/me/route"),
  signup: () => import("@/app/api/auth/signup/route"),
  resend: () => import("@/app/api/auth/signup/resend/route"),
  verify: () => import("@/app/api/auth/verify-email/route"),
  pending: () => import("@/app/api/auth/pending/route"),
  forgot: () => import("@/app/api/auth/forgot/route"),
  reset: () => import("@/app/api/auth/reset/route"),
  sessions: () => import("@/app/api/auth/sessions/route"),
  requests: () => import("@/app/api/users/requests/route"),
  approve: () => import("@/app/api/users/[id]/approve/route"),
  reject: () => import("@/app/api/users/[id]/reject/route"),
  user: () => import("@/app/api/users/[id]/route"),
  unlock: () => import("@/app/api/users/[id]/unlock/route"),
  invites: () => import("@/app/api/users/invites/route"),
  machines: () => import("@/app/api/machines/route"),
  machine: () => import("@/app/api/machines/[id]/route"),
  alert: () => import("@/app/api/alerts/[id]/route"),
  ack: () => import("@/app/api/alerts/[id]/acknowledge/route"),
  node: () => import("@/app/api/nodes/[id]/route"),
  settings: () => import("@/app/api/settings/route"),
  reportCsv: () => import("@/app/api/reports/export.csv/route"),
  stream: () => import("@/app/api/stream/route"),
  notifications: () => import("@/app/api/notifications/route"),
};

let db: PGlite;
let server: PGLiteSocketServer;
let q: (sql: string, p?: unknown[]) => Promise<Record<string, unknown>[]>;
const mails: { to: string; subject: string; text: string }[] = [];
const ADMIN_PW = "Adm1n#Secure-2026";
const USER_PW = "Gearbox&Bearing-77";
let ipSeq = 1;

class Browser {
  jar = new Map<string, string>();
  ip = `10.0.0.${ipSeq++}`;
  async call(loader: () => Promise<unknown>, method: string, url: string, body?: unknown, params: Record<string, string> = {}, extra: Record<string, string> = {}) {
    const mod = (await loader()) as Mod;
    const headers: Record<string, string> = {
      "x-requested-with": "acoustic-sense",
      "content-type": "application/json",
      host: "localhost",
      "x-forwarded-for": this.ip,
      ...extra,
    };
    if (this.jar.size) headers.cookie = [...this.jar].map(([k, v]) => `${k}=${v}`).join("; ");
    const res = await mod[method](
      new NextRequest(`http://localhost${url}`, { method, headers, body: body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body) }),
      { params: Promise.resolve(params) },
    );
    for (const c of res.headers.getSetCookie()) {
      const [pair, ...attrs] = c.split(";");
      const i = pair.indexOf("=");
      const name = pair.slice(0, i).trim();
      const value = pair.slice(i + 1).trim();
      if (!value || attrs.some((a) => /max-age=0\b/i.test(a.trim()))) this.jar.delete(name);
      else this.jar.set(name, value);
    }
    let json: Record<string, unknown> = {};
    if (res.headers.get("content-type")?.includes("application/json")) {
      try {
        json = await res.clone().json();
      } catch {}
    }
    return { status: res.status, json, res, setCookies: res.headers.getSetCookie() };
  }
  login(email: string, password: string, remember = false) {
    return this.call(R.login, "POST", "/api/auth/login", { email, password, remember });
  }
}

const lastMailTo = (to: string) => [...mails].reverse().find((m) => m.to === to);
const tokenIn = (text: string, path: string) => new RegExp(`${path}\\?token=([A-Za-z0-9_-]+)`).exec(text)?.[1] ?? "";

let signToken: (purpose: string, payload: Record<string, unknown>, ttlSec: number, now?: number) => string;
const formToken = () => signToken("signup-form", { n: "t" }, 7200, Date.now() - 10_000); // "filled in" 10 s ago

async function signupAndVerify(b: Browser, email: string, name: string, extra: Record<string, unknown> = {}) {
  const r = await b.call(R.signup, "POST", "/api/auth/signup", { name, email, password: USER_PW, sites: [1, 2], note: "Shift lead, line A", ack: true, website: "", formToken: formToken(), ...extra });
  expect(r.status).toBe(200);
  const token = tokenIn(lastMailTo(email)!.text, "/verify-email");
  expect((await b.call(R.verify, "POST", "/api/auth/verify-email", { token })).status).toBe(200);
  return (await q("SELECT id FROM users WHERE email = $1", [email]))[0].id as number;
}

let admin: Browser;
let adminId: number;

beforeAll(async () => {
  db = await PGlite.create();
  server = new PGLiteSocketServer({ db, port: 0, host: "127.0.0.1", maxConnections: 8 });
  await server.start();
  const port = (server as unknown as { port: number }).port;
  process.env.DATABASE_URL = `postgres://postgres:postgres@127.0.0.1:${port}/postgres`;
  process.env.AS_DISABLE_BACKGROUND = "1";
  process.env.DB_POOL_MAX = "3";
  const dbm = await import("@/lib/server/db");
  await dbm.ensureSchema();
  q = dbm.q as never;
  (await import("@/lib/server/mailer")).setMailer({
    async send(m) {
      mails.push(m);
      return { id: String(mails.length) };
    },
  });
  signToken = (await import("@/lib/server/signed")).signToken;
  const { hashPassword } = await import("@/lib/server/password-hash");
  await q("INSERT INTO sites(name, slug) VALUES ('Wah Plant','wah-plant'), ('Taxila','taxila')");
  await q("INSERT INTO machines(name, type, site_id, status) VALUES ('Pump P-101','Pump',1,'Normal'), ('Pump TX-P1','Pump',2,'Normal')");
  await q("INSERT INTO nodes(id, site_id, machine_id, threshold, last_heartbeat_at) VALUES ('AS-N-007',1,1,0.045, now()), ('AS-N-020',2,2,0.04, now())");
  await q("INSERT INTO alerts(node_id, machine_id, site_id, severity, score, threshold, detected_at, last_event_at) VALUES ('AS-N-020',2,2,'Anomaly',0.07,0.04, now(), now())");
  const a = await q("INSERT INTO users(name, email, role, password_hash, created_via) VALUES ('Admin A','admin@wahplant.pk','admin',$1,'seed') RETURNING id", [await hashPassword(ADMIN_PW)]);
  adminId = a[0].id as number;
  admin = new Browser();
  expect((await admin.login("admin@wahplant.pk", ADMIN_PW)).status).toBe(200);
});

beforeEach(() => {
  (globalThis as { __asLimiters?: unknown }).__asLimiters = {};
});

afterAll(async () => {
  const dbm = await import("@/lib/server/db");
  await dbm.pool().end();
  await server?.stop();
  await db?.close();
});

describe("migration", () => {
  it("existing users are Active with email considered verified (re-running the schema is safe)", async () => {
    // A user as the previous version stored it: no created_via, no email_verified_at.
    await q("ALTER TABLE users ALTER COLUMN created_via DROP NOT NULL");
    const [old] = await q("INSERT INTO users(name, email, role, password_hash, created_via) VALUES ('Legacy L','legacy@wahplant.pk','engineer','x', NULL) RETURNING id");
    const { SCHEMA_SQL } = await import("@/lib/server/schema.sql");
    await q(SCHEMA_SQL);
    await q(SCHEMA_SQL); // idempotent
    const [u] = await q("SELECT status, email_verified_at, created_via FROM users WHERE id = $1", [old.id]);
    expect(u.status).toBe("active");
    expect(u.created_via).toBe("seed");
    expect(u.email_verified_at).not.toBeNull();
    await q("UPDATE users SET status = 'disabled' WHERE id = $1", [old.id]);
  });
});

describe("sign-up > verify > pending > approve > sign in", () => {
  it("runs end to end and the new user only sees their approved sites", async () => {
    const b = new Browser();
    const form = await b.call(R.signup, "GET", "/api/auth/signup");
    expect(form.status).toBe(200);
    expect(form.json.mode).toBe("request");

    const r = await b.call(R.signup, "POST", "/api/auth/signup", { name: "Sara Malik", email: "sara@wahplant.pk", password: USER_PW, sites: [1, 2], note: "Night shift", ack: true, website: "", formToken: formToken() });
    expect(r.status).toBe(200);
    const [u] = await q("SELECT id, role, status FROM users WHERE email = 'sara@wahplant.pk'");
    expect(u).toMatchObject({ role: "viewer", status: "pending_verification" });
    expect(await q("SELECT 1 FROM user_sites WHERE user_id = $1", [u.id])).toHaveLength(0);

    // Correct password before verifying: specific message.
    const early = await b.login("sara@wahplant.pk", USER_PW);
    expect(early.status).toBe(403);
    expect(early.json.code).toBe("pending_verification");

    const token = tokenIn(lastMailTo("sara@wahplant.pk")!.text, "/verify-email");
    expect(token.length).toBeGreaterThan(40);
    expect((await b.call(R.verify, "POST", "/api/auth/verify-email", { token })).status).toBe(200);
    expect((await q("SELECT status FROM users WHERE id = $1", [u.id]))[0].status).toBe("pending_approval");
    // Admins are notified in-app and by email.
    expect(await q("SELECT 1 FROM notifications WHERE user_id = $1 AND title = 'New access request'", [adminId])).toHaveLength(1);
    expect(lastMailTo("admin@wahplant.pk")!.subject).toMatch(/New access request/);

    // Verified but not approved: pending screen only, no session.
    const pend = await b.login("sara@wahplant.pk", USER_PW);
    expect(pend.status).toBe(403);
    expect(pend.json.code).toBe("pending_approval");
    expect(b.jar.has("as_at")).toBe(false);
    expect((await b.call(R.pending, "GET", "/api/auth/pending")).json).toMatchObject({ name: "Sara", status: "pending_approval" });
    expect((await b.call(R.machines, "GET", "/api/machines")).status).toBe(401);

    // Admin sees the request and approves it as Engineer for Wah Plant only.
    const list = await admin.call(R.requests, "GET", "/api/users/requests");
    expect(list.json.waiting).toBe(1);
    expect((list.json.items as { email: string; requestedSites: string[] }[])[0]).toMatchObject({ email: "sara@wahplant.pk", requestedSites: ["Taxila", "Wah Plant"] });
    const ap = await admin.call(R.approve, "POST", `/api/users/${u.id}/approve`, { role: "engineer", siteIds: [1], notifyVia: "Email" }, { id: String(u.id) });
    expect(ap.status).toBe(200);
    expect(lastMailTo("sara@wahplant.pk")!.subject).toMatch(/approved/);

    expect((await b.login("sara@wahplant.pk", USER_PW)).status).toBe(200);
    const ms = await b.call(R.machines, "GET", "/api/machines");
    expect((ms.json.items as { name: string }[]).map((m) => m.name)).toEqual(["Pump P-101"]);
    // Another site's machine, node and alert: 404 (no IDOR, existence not revealed).
    expect((await b.call(R.machine, "GET", "/api/machines/2", undefined, { id: "2" })).status).toBe(404);
    expect((await b.call(R.node, "GET", "/api/nodes/AS-N-020", undefined, { id: "AS-N-020" })).status).toBe(404);
    expect((await b.call(R.alert, "GET", "/api/alerts/1", undefined, { id: "1" })).status).toBe(404);
    expect((await b.call(R.ack, "POST", "/api/alerts/1/acknowledge", {}, { id: "1" })).status).toBe(404);
  });

  it("rejected and disabled users cannot sign in", async () => {
    const b = new Browser();
    const rid = await signupAndVerify(b, "rex@wahplant.pk", "Rex Reject");
    expect((await admin.call(R.reject, "POST", `/api/users/${rid}/reject`, { reason: "Not on staff list" }, { id: String(rid) })).status).toBe(200);
    expect(lastMailTo("rex@wahplant.pk")!.text).toMatch(/Not on staff list/);
    const r1 = await b.login("rex@wahplant.pk", USER_PW);
    expect(r1.status).toBe(403);
    expect(r1.json.code).toBe("rejected");

    const d = new Browser();
    const did = await signupAndVerify(d, "dina@wahplant.pk", "Dina Disable");
    await admin.call(R.approve, "POST", `/api/users/${did}/approve`, { role: "viewer", siteIds: [1], notifyVia: "Email" }, { id: String(did) });
    expect((await d.login("dina@wahplant.pk", USER_PW)).status).toBe(200);
    expect((await d.call(R.me, "GET", "/api/auth/me")).status).toBe(200);
    expect((await admin.call(R.user, "PATCH", `/api/users/${did}`, { status: "disabled" }, { id: String(did) })).status).toBe(200);
    expect((await d.call(R.me, "GET", "/api/auth/me")).status).toBe(401); // existing session revoked at once
    const r2 = await d.login("dina@wahplant.pk", USER_PW);
    expect(r2.status).toBe(403);
    expect(r2.json.code).toBe("disabled");
  });
});

describe("sign-up rules", () => {
  it("cannot create an Admin or grant sites, whatever the request body says", async () => {
    const b = new Browser();
    await b.call(R.signup, "POST", "/api/auth/signup", { name: "Mallory", email: "mallory@wahplant.pk", password: USER_PW, sites: [1, 2], role: "admin", status: "active", siteIds: [1, 2], ack: true, formToken: formToken() });
    const [u] = await q("SELECT id, role, status FROM users WHERE email = 'mallory@wahplant.pk'");
    expect(u).toMatchObject({ role: "viewer", status: "pending_verification" });
    expect(await q("SELECT 1 FROM user_sites WHERE user_id = $1", [u.id])).toHaveLength(0);
    // Approve cannot be called on a request that is not verified yet.
    expect((await admin.call(R.approve, "POST", `/api/users/${u.id}/approve`, { role: "admin", siteIds: [], notifyVia: "Email" }, { id: String(u.id) })).status).toBe(400);
  });

  it("a duplicate email gets exactly the same response as a new one", async () => {
    const b = new Browser();
    const fresh = await b.call(R.signup, "POST", "/api/auth/signup", { name: "New Person", email: "newperson@wahplant.pk", password: USER_PW, ack: true, formToken: formToken() });
    const dup = await b.call(R.signup, "POST", "/api/auth/signup", { name: "Someone Else", email: "ADMIN@wahplant.pk", password: USER_PW, ack: true, formToken: formToken() });
    expect(dup.status).toBe(fresh.status);
    expect(dup.json).toEqual(fresh.json);
    expect(await q("SELECT 1 FROM users WHERE lower(email) = 'admin@wahplant.pk'")).toHaveLength(1);
    expect(lastMailTo("admin@wahplant.pk")!.subject).toMatch(/already have/);
    expect((await admin.login("admin@wahplant.pk", ADMIN_PW)).status).toBe(200); // password untouched
  });

  it("silently drops bots (honeypot, too-fast form) and enforces the password policy", async () => {
    const b = new Browser();
    const hp = await b.call(R.signup, "POST", "/api/auth/signup", { name: "Bot One", email: "bot1@wahplant.pk", password: USER_PW, ack: true, website: "http://spam", formToken: formToken() });
    const fast = await b.call(R.signup, "POST", "/api/auth/signup", { name: "Bot Two", email: "bot2@wahplant.pk", password: USER_PW, ack: true, formToken: signToken("signup-form", { n: "t" }, 7200) });
    expect(hp.status).toBe(200);
    expect(fast.status).toBe(200);
    expect(await q("SELECT 1 FROM users WHERE email IN ('bot1@wahplant.pk','bot2@wahplant.pk')")).toHaveLength(0);

    const weak = await b.call(R.signup, "POST", "/api/auth/signup", { name: "Weak Pw", email: "weak@wahplant.pk", password: "Password123!", ack: true, formToken: formToken() });
    expect(weak.status).toBe(400);
    expect((weak.json.fields as Record<string, string>).password).toMatch(/common/);
    const personal = await b.call(R.signup, "POST", "/api/auth/signup", { name: "Zainab Qureshi", email: "zainab@wahplant.pk", password: "Qureshi#Plant-2026", ack: true, formToken: formToken() });
    expect((personal.json.fields as Record<string, string>).password).toMatch(/name or email/);
    const noAck = await b.call(R.signup, "POST", "/api/auth/signup", { name: "No Ack", email: "noack@wahplant.pk", password: USER_PW, ack: false, formToken: formToken() });
    expect(noAck.status).toBe(400);
  });

  it("honours the domain allowlist, Off mode (404) and Invite-only mode", async () => {
    const { saveSetting, getSetting } = await import("@/lib/server/settings");
    const base = await getSetting("security");
    const b = new Browser();

    await saveSetting("security", { ...base, allowedDomains: ["wahplant.pk"] }, adminId);
    const other = await b.call(R.signup, "POST", "/api/auth/signup", { name: "Gmail User", email: "someone@gmail.com", password: USER_PW, ack: true, formToken: formToken() });
    expect(other.status).toBe(400);
    expect(other.json.error).toMatch(/not available for this email/);

    await saveSetting("security", { ...base, selfRegistration: "off" }, adminId);
    expect((await b.call(R.signup, "GET", "/api/auth/signup")).status).toBe(404);
    expect((await b.call(R.signup, "POST", "/api/auth/signup", { name: "Off Mode", email: "off@wahplant.pk", password: USER_PW, ack: true, formToken: formToken() })).status).toBe(404);

    await saveSetting("security", { ...base, selfRegistration: "invite" }, adminId);
    const inv = await admin.call(R.invites, "POST", "/api/users/invites", { role: "engineer", siteIds: [1], expiresDays: 7 });
    expect(inv.status).toBe(201);
    const code = inv.json.code as string;
    const noCode = await b.call(R.signup, "POST", "/api/auth/signup", { name: "Ivy Invite", email: "ivy@wahplant.pk", password: USER_PW, ack: true, formToken: formToken() });
    expect(noCode.status).toBe(400);
    const ok = await b.call(R.signup, "POST", "/api/auth/signup", { name: "Ivy Invite", email: "ivy@wahplant.pk", password: USER_PW, ack: true, inviteCode: code, formToken: formToken() });
    expect(ok.status).toBe(200);
    const [ivy] = await q("SELECT role, status, created_via FROM users WHERE email = 'ivy@wahplant.pk'");
    expect(ivy).toMatchObject({ role: "viewer", status: "pending_verification", created_via: "invite" }); // invite role is only a suggestion
    const reuse = await b.call(R.signup, "POST", "/api/auth/signup", { name: "Second User", email: "second@wahplant.pk", password: USER_PW, ack: true, inviteCode: code, formToken: formToken() });
    expect(reuse.status).toBe(400); // single use

    await saveSetting("security", base, adminId);
  });
});

describe("one-time links: expired, reused and tampered tokens are rejected", () => {
  it("verify-email", async () => {
    const b = new Browser();
    await b.call(R.signup, "POST", "/api/auth/signup", { name: "Tom Token", email: "tom@wahplant.pk", password: USER_PW, ack: true, formToken: formToken() });
    const token = tokenIn(lastMailTo("tom@wahplant.pk")!.text, "/verify-email");
    expect((await b.call(R.verify, "POST", "/api/auth/verify-email", { token: token.slice(0, -2) + "xx" })).json.reason).toBe("invalid");
    await q("UPDATE email_tokens SET expires_at = now() - interval '1 minute' WHERE type = 'verify' AND used_at IS NULL");
    expect((await b.call(R.verify, "POST", "/api/auth/verify-email", { token })).json.reason).toBe("expired");
    // Resend issues a fresh link (and invalidates the old one); using it twice fails the second time.
    expect((await b.call(R.resend, "POST", "/api/auth/signup/resend", { email: "tom@wahplant.pk" })).status).toBe(200);
    expect((await b.call(R.resend, "POST", "/api/auth/signup/resend", { email: "tom@wahplant.pk" })).status).toBe(429); // 60 s cooldown
    const fresh = tokenIn(lastMailTo("tom@wahplant.pk")!.text, "/verify-email");
    expect(fresh).not.toBe(token);
    expect((await b.call(R.verify, "POST", "/api/auth/verify-email", { token: fresh })).status).toBe(200);
    const again = await b.call(R.verify, "POST", "/api/auth/verify-email", { token: fresh });
    expect(again.status).toBe(410);
    expect(again.json.reason).toBe("used");
  });

  it("password reset: 1 hour, single use, revokes sessions", async () => {
    const b = new Browser();
    const uid = await signupAndVerify(b, "rita@wahplant.pk", "Rita Reset");
    await admin.call(R.approve, "POST", `/api/users/${uid}/approve`, { role: "viewer", siteIds: [1], notifyVia: "Email" }, { id: String(uid) });
    expect((await b.login("rita@wahplant.pk", USER_PW)).status).toBe(200);

    const f = await b.call(R.forgot, "POST", "/api/auth/forgot", { email: "rita@wahplant.pk" });
    const unknown = await b.call(R.forgot, "POST", "/api/auth/forgot", { email: "nobody@wahplant.pk" });
    expect(unknown.json).toEqual(f.json); // generic response
    const token = tokenIn(lastMailTo("rita@wahplant.pk")!.text, "/reset-password");
    const [t] = await q("SELECT extract(epoch FROM expires_at - created_at)::int s FROM email_tokens WHERE user_id = $1 AND type = 'reset' AND used_at IS NULL", [uid]);
    expect(t.s).toBe(3600);

    expect((await b.call(R.reset, "POST", "/api/auth/reset", { token: "x" + token, purpose: "reset", password: "New#Valve-Seal-91" })).json.reason).toBe("invalid");
    expect((await b.call(R.reset, "POST", "/api/auth/reset", { token, purpose: "reset", password: "New#Valve-Seal-91" })).status).toBe(200);
    expect((await b.call(R.me, "GET", "/api/auth/me")).status).toBe(401); // all sessions revoked
    expect((await b.call(R.reset, "POST", "/api/auth/reset", { token, purpose: "reset", password: "Another#Valve-92" })).json.reason).toBe("used");
    expect((await b.login("rita@wahplant.pk", "New#Valve-Seal-91")).status).toBe(200);

    await b.call(R.forgot, "POST", "/api/auth/forgot", { email: "rita@wahplant.pk" });
    const t2 = tokenIn(lastMailTo("rita@wahplant.pk")!.text, "/reset-password");
    await q("UPDATE email_tokens SET expires_at = now() - interval '1 second' WHERE user_id = $1 AND used_at IS NULL", [uid]);
    expect((await b.call(R.reset, "POST", "/api/auth/reset", { token: t2, purpose: "reset", password: "Third#Valve-Seal-93" })).json.reason).toBe("expired");
  });
});

describe("sessions: access + rotating refresh tokens", () => {
  it("rotates on refresh; reusing a rotated token revokes the whole family", async () => {
    const b = new Browser();
    expect((await b.login("admin@wahplant.pk", ADMIN_PW)).status).toBe(200);
    const rt1 = b.jar.get("as_rt")!;
    const r = await b.call(R.refresh, "POST", "/api/auth/refresh");
    expect(r.status).toBe(200);
    const rt2 = b.jar.get("as_rt")!;
    expect(rt2).not.toBe(rt1);

    // Within seconds (two tabs racing): tolerated, a new access token but no new refresh token.
    const racer = new Browser();
    racer.jar.set("as_rt", rt1);
    const race = await racer.call(R.refresh, "POST", "/api/auth/refresh");
    expect(race.status).toBe(200);
    expect(race.setCookies.some((c) => c.startsWith("as_rt="))).toBe(false);

    // Later reuse of the rotated token = theft: whole family revoked.
    await q("UPDATE refresh_sessions SET revoked_at = now() - interval '5 minutes' WHERE revoke_reason = 'rotated'");
    const thief = new Browser();
    thief.jar.set("as_rt", rt1);
    const stolen = await thief.call(R.refresh, "POST", "/api/auth/refresh");
    expect(stolen.status).toBe(401);
    expect(stolen.json.code).toBe("reuse");
    expect((await b.call(R.refresh, "POST", "/api/auth/refresh")).status).toBe(401); // legitimate token now dead too
    expect((await b.call(R.me, "GET", "/api/auth/me")).status).toBe(401); // and the access token
    expect((await q("SELECT 1 FROM audit_log WHERE action = 'auth.refresh_reuse_detected'")).length).toBeGreaterThan(0);
  });

  it("rejects tampered, expired and missing access tokens; 401 tells the client to refresh", async () => {
    const b = new Browser();
    await b.login("admin@wahplant.pk", ADMIN_PW);
    const at = b.jar.get("as_at")!;
    b.jar.set("as_at", at.slice(0, -3) + (at.endsWith("A") ? "BBB" : "AAA"));
    expect((await b.call(R.me, "GET", "/api/auth/me")).status).toBe(401);
    const [fam] = await q("SELECT family_id FROM refresh_sessions WHERE token_hash IS NOT NULL ORDER BY id DESC LIMIT 1");
    b.jar.set("as_at", signToken("at", { uid: adminId, fid: fam.family_id }, 900, Date.now() - 3600_000));
    const exp = await b.call(R.me, "GET", "/api/auth/me");
    expect(exp.status).toBe(401);
    expect(exp.json.code).toBe("token_expired");
    // A token for another purpose is not an access token.
    b.jar.set("as_at", signToken("pending", { uid: adminId, fid: fam.family_id }, 900));
    expect((await b.call(R.me, "GET", "/api/auth/me")).status).toBe(401);
  });

  it("sign out revokes this device; sign out everywhere revokes all", async () => {
    const one = new Browser();
    const two = new Browser();
    await one.login("admin@wahplant.pk", ADMIN_PW);
    await two.login("admin@wahplant.pk", ADMIN_PW);
    const access = one.jar.get("as_at")!;
    await one.call(R.logout, "POST", "/api/auth/logout");
    const replay = new Browser();
    replay.jar.set("as_at", access); // even a copied access token stops working at once
    expect((await replay.call(R.me, "GET", "/api/auth/me")).status).toBe(401);
    expect((await two.call(R.me, "GET", "/api/auth/me")).status).toBe(200);
    await two.call(R.logout, "POST", "/api/auth/logout?all=1");
    expect((await admin.call(R.me, "GET", "/api/auth/me")).status).toBe(401);
    expect((await admin.login("admin@wahplant.pk", ADMIN_PW)).status).toBe(200);
  });
});

describe("lockout and rate limits", () => {
  it("locks after the configured failures, shows attempts only near the limit, and an Admin can unlock", async () => {
    const b = new Browser();
    const uid = await signupAndVerify(b, "lola@wahplant.pk", "Lola Lock");
    await admin.call(R.approve, "POST", `/api/users/${uid}/approve`, { role: "viewer", siteIds: [1], notifyVia: "Email" }, { id: String(uid) });
    const first = await b.login("lola@wahplant.pk", "wrong-password-1");
    expect(first.status).toBe(401);
    expect(first.json.attemptsLeft).toBeUndefined();
    const ghost = await b.login("nobody-here@wahplant.pk", "wrong-password-1");
    expect(ghost.json).toEqual(first.json); // unknown email looks identical
    for (let i = 2; i <= 4; i++) await b.login("lola@wahplant.pk", "wrong-password-" + i);
    const fifth = await b.login("lola@wahplant.pk", "wrong-password-5");
    expect(fifth.status).toBe(423);
    expect((await b.login("lola@wahplant.pk", USER_PW)).status).toBe(423); // correct password still locked
    expect((await q("SELECT 1 FROM audit_log WHERE action = 'auth.locked' AND target = 'lola@wahplant.pk'")).length).toBe(1);
    expect((await admin.call(R.unlock, "POST", `/api/users/${uid}/unlock`, {}, { id: String(uid) })).status).toBe(200);
    expect((await b.login("lola@wahplant.pk", USER_PW)).status).toBe(200);
  });

  it("returns 429 when limits are exceeded", async () => {
    const b = new Browser();
    for (let i = 0; i < 5; i++) await b.call(R.signup, "POST", "/api/auth/signup", { name: "Rate Test", email: `rate${i}@wahplant.pk`, password: USER_PW, ack: true, formToken: formToken() });
    expect((await b.call(R.signup, "POST", "/api/auth/signup", { name: "Rate Test", email: "rate6@wahplant.pk", password: USER_PW, ack: true, formToken: formToken() })).status).toBe(429);
    for (let i = 0; i < 5; i++) await b.call(R.forgot, "POST", "/api/auth/forgot", { email: "x@wahplant.pk" });
    expect((await b.call(R.forgot, "POST", "/api/auth/forgot", { email: "x@wahplant.pk" })).status).toBe(429);
    const c = new Browser();
    for (let i = 0; i < 30; i++) await c.login(`spray${i}@wahplant.pk`, "nope-nope-nope");
    expect((await c.login("admin@wahplant.pk", ADMIN_PW)).status).toBe(429);
  });
});

describe("authorization", () => {
  let viewer: Browser;
  beforeAll(async () => {
    viewer = new Browser();
    const id = await signupAndVerify(viewer, "vic@wahplant.pk", "Vic Viewer");
    await admin.call(R.approve, "POST", `/api/users/${id}/approve`, { role: "viewer", siteIds: [1], notifyVia: "Email" }, { id: String(id) });
    await viewer.login("vic@wahplant.pk", USER_PW);
  });

  it("a Viewer gets 403 on Admin and Engineer APIs", async () => {
    expect((await viewer.call(R.settings, "GET", "/api/settings")).status).toBe(403);
    expect((await viewer.call(R.requests, "GET", "/api/users/requests")).status).toBe(403);
    expect((await viewer.call(R.approve, "POST", "/api/users/1/approve", { role: "admin", siteIds: [], notifyVia: "Email" }, { id: "1" })).status).toBe(403);
    expect((await viewer.call(R.invites, "POST", "/api/users/invites", { role: "admin" })).status).toBe(403);
    expect((await viewer.call(R.machines, "POST", "/api/machines", { name: "X", type: "Pump", siteId: 1 })).status).toBe(403);
    expect((await viewer.call(R.reportCsv, "GET", "/api/reports/export.csv?type=alerts&from=2026-01-01&to=2026-02-01")).status).toBe(403);
    expect((await viewer.call(R.machines, "GET", "/api/machines")).status).toBe(200);
  });

  it("last-admin protection and no changing your own role", async () => {
    const self = await admin.call(R.user, "PATCH", `/api/users/${adminId}`, { role: "viewer" }, { id: String(adminId) });
    expect(self.status).toBe(400);
    expect(self.json.error).toMatch(/own Admin role/);
    expect((await admin.call(R.user, "PATCH", `/api/users/${adminId}`, { status: "disabled" }, { id: String(adminId) })).status).toBe(400);
  });

  it("CSRF: state-changing requests need the custom header and a same-origin Origin", async () => {
    const b = new Browser();
    expect((await b.call(R.login, "POST", "/api/auth/login", { email: "admin@wahplant.pk", password: ADMIN_PW }, {}, { "x-requested-with": "" })).status).toBe(403);
    expect((await b.call(R.login, "POST", "/api/auth/login", { email: "admin@wahplant.pk", password: ADMIN_PW }, {}, { origin: "https://evil.example" })).status).toBe(403);
    expect((await admin.call(R.user, "PATCH", "/api/users/1", { role: "viewer" }, { id: "1" }, { "sec-fetch-site": "cross-site" })).status).toBe(403);
    const { proxy } = await import("@/proxy");
    const pre = await proxy(new NextRequest("http://localhost/api/users/1", { method: "OPTIONS", headers: { origin: "https://evil.example" } }));
    expect(pre.status).toBe(403);
    const big = await proxy(new NextRequest("http://localhost/api/auth/signup", { method: "POST", headers: { "content-length": String(5 * 1024 * 1024) } }));
    expect(big.status).toBe(413);
  });

  it("rejects oversized JSON bodies", async () => {
    const b = new Browser();
    const r = await b.call(R.signup, "POST", "/api/auth/signup", JSON.stringify({ name: "x".repeat(70_000) }));
    expect(r.status).toBe(413);
  });
});

describe("real-time channel", () => {
  it("only delivers events from the user's sites, and closes on sign-out", async () => {
    const { publish } = await import("@/lib/server/realtime");
    const b = new Browser();
    const uid = await signupAndVerify(b, "sam@wahplant.pk", "Sam Stream");
    await admin.call(R.approve, "POST", `/api/users/${uid}/approve`, { role: "engineer", siteIds: [1], notifyVia: "Email" }, { id: String(uid) });
    await b.login("sam@wahplant.pk", USER_PW);
    const s = await b.call(R.stream, "GET", "/api/stream");
    expect(s.status).toBe(200);
    const reader = s.res.body!.getReader();
    const dec = new TextDecoder();
    const next = async () => {
      const r = await Promise.race([reader.read(), new Promise<{ done: true; value: undefined; timeout: true }>((res) => setTimeout(() => res({ done: true, value: undefined, timeout: true }), 1500))]);
      return { ...r, text: r.value ? dec.decode(r.value) : "" };
    };
    expect((await next()).text).toMatch(/event: hello/);
    publish({ type: "machine", machineId: 2, siteId: 2, status: "Anomaly", score: 0.9 }); // other site
    publish({ type: "alert", alertId: 1, siteId: 2, severity: "Anomaly", action: "created" }); // other site
    publish({ type: "notification", userId: adminId, title: "x", body: "y", severity: "Info", alertId: null }); // other user
    publish({ type: "access-requests", adminOnly: true }); // admins only
    publish({ type: "machine", machineId: 1, siteId: 1, status: "Warning", score: 0.04 }); // allowed
    const got = await next();
    expect(got.text).toMatch(/event: machine/);
    expect(got.text).toContain('"siteId":1');
    expect(got.text).not.toContain('"siteId":2');
    // Sign out on this device: the stream is told and closed.
    await b.call(R.logout, "POST", "/api/auth/logout");
    const bye = await next();
    expect(bye.text).toMatch(/event: session-revoked/);
    expect((await next()).done).toBe(true);
  });

  it("the stream rejects unauthenticated connections", async () => {
    expect((await new Browser().call(R.stream, "GET", "/api/stream")).status).toBe(401);
  });
});
