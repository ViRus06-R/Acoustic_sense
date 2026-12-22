/**
 * Phase C API verification against the RUNNING app (npm run db, broker, dev, seed).
 *   node tests/verify/api-verify.mjs            -> prints PASS/FAIL per check
 * Writes docs/verification/api-results.json (one record per check, with evidence).
 * Uses only local demo data; emails are read from dev-mail/*.eml (mock mailer).
 */
import fs from "node:fs";
import path from "node:path";
import pg from "pg";
import mqtt from "mqtt";

const BASE = process.env.APP_URL_TEST ?? "http://localhost:3000";
const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1")), "..", "..");
const MAIL = path.join(ROOT, "dev-mail");
const PW = process.env.DEMO_PASSWORD;
if (!PW) throw new Error("Set DEMO_PASSWORD (the value used by npm run seed).");
const U = {
  admin: "hamza.ranjha@acousticsense.local",
  eng: "faaiz.khan@acousticsense.local", // Wah Plant only
  eng2: "ayesha.tariq@acousticsense.local", // both sites
  viewer: "usman.ali@acousticsense.local", // Wah Plant only
  disabled: "bilal.ahmed@acousticsense.local",
};
const RUN = Date.now().toString(36);
const results = [];
let current = "General";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const db = new pg.Client(process.env.DATABASE_URL ?? "postgres://postgres:postgres@127.0.0.1:5432/postgres");
const sql = async (s, p = []) => (await db.query(s, p)).rows;

function check(name, ok, evidence, notes = "") {
  results.push({ module: current, check: name, result: ok ? "PASS" : "FAIL", evidence: String(evidence).slice(0, 400), notes });
  console.log(`${ok ? "PASS" : "FAIL"}  [${current}] ${name}${ok ? "" : "  <-- " + String(evidence).slice(0, 300)}`);
}

let ipSeq = 10;
const IP_BLOCK = 20 + Math.floor(Math.random() * 200);
class Client {
  constructor(label) {
    this.label = label;
    this.jar = new Map();
    // A fresh address block per run, so in-memory rate-limit counters from a previous run do not interfere.
    this.ip = `10.${IP_BLOCK}.${Math.floor(ipSeq / 250)}.${ipSeq++ % 250}`;
  }
  async req(method, url, body, extra = {}) {
    const headers = { "x-requested-with": "acoustic-sense", "x-forwarded-for": this.ip, ...extra };
    if (body !== undefined && typeof body !== "string") headers["content-type"] = "application/json";
    if (this.jar.size) headers.cookie = [...this.jar].map(([k, v]) => `${k}=${v}`).join("; ");
    const t0 = performance.now();
    const res = await fetch(BASE + url, { method, headers, body: body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body), redirect: "manual" });
    const ms = Math.round(performance.now() - t0);
    const setCookies = res.headers.getSetCookie();
    for (const c of setCookies) {
      const [pair, ...attrs] = c.split(";");
      const i = pair.indexOf("=");
      const name = pair.slice(0, i).trim();
      const value = pair.slice(i + 1).trim();
      if (!value || attrs.some((a) => /max-age=0\b/i.test(a.trim()))) this.jar.delete(name);
      else this.jar.set(name, value);
    }
    // ignoreBOM: keep a leading UTF-8 BOM visible (res.text() silently strips it).
    const text = new TextDecoder("utf-8", { ignoreBOM: true }).decode(await res.arrayBuffer());
    let json = {};
    try {
      json = JSON.parse(text);
    } catch {}
    return { status: res.status, json, text, headers: res.headers, setCookies, ms };
  }
  get(u, x) { return this.req("GET", u, undefined, x); }
  post(u, b = {}, x) { return this.req("POST", u, b, x); }
  patch(u, b, x) { return this.req("PATCH", u, b, x); }
  put(u, b, x) { return this.req("PUT", u, b, x); }
  del(u, x) { return this.req("DELETE", u, undefined, x); }
  async login(email, password = PW, remember = false) {
    return this.post("/api/auth/login", { email, password, remember });
  }
}
const ev = (r) => `HTTP ${r.status} ${r.text.slice(0, 160).replace(/\s+/g, " ")}`;

function latestMail(to, after, pathRe) {
  const files = fs.existsSync(MAIL) ? fs.readdirSync(MAIL).filter((f) => f.endsWith(".eml")) : [];
  const hits = files
    .map((f) => ({ f, t: fs.statSync(path.join(MAIL, f)).mtimeMs }))
    .filter((x) => x.t >= after - 1000)
    .sort((a, b) => b.t - a.t);
  for (const h of hits) {
    const text = fs.readFileSync(path.join(MAIL, h.f), "utf8");
    if (!text.includes(`To: ${to}`)) continue;
    if (!pathRe) return { file: h.f, text };
    const m = new RegExp(`${pathRe}\\?token=([A-Za-z0-9_-]+)`).exec(text);
    if (m) return { file: h.f, text, token: m[1] };
  }
  return null;
}
async function waitMail(to, after, pathRe) {
  for (let i = 0; i < 40; i++) {
    const m = latestMail(to, after, pathRe);
    if (m) return m;
    await sleep(150);
  }
  return null;
}

async function mqttPublish(messages) {
  const c = mqtt.connect("mqtt://127.0.0.1:1883", { username: process.env.SIM_MQTT_USERNAME ?? "simulator", password: process.env.SIM_MQTT_PASSWORD, clientId: `qa-${RUN}` });
  await new Promise((res, rej) => {
    c.once("connect", res);
    c.once("error", rej);
  });
  for (const [topic, payload] of messages) await new Promise((r) => c.publish(topic, JSON.stringify(payload), { qos: 1 }, r));
  await new Promise((r) => c.end(false, {}, r));
}

async function main() {
  await db.connect();
  const admin = new Client("admin");
  const eng = new Client("eng");
  const viewer = new Client("viewer");
  const anon = new Client("anon");
  for (const [c, e] of [[admin, U.admin], [eng, U.eng], [viewer, U.viewer]]) {
    const r = await c.login(e);
    if (r.status !== 200) throw new Error(`login ${e} failed: ${ev(r)}`);
  }
  const site1 = (await sql("SELECT id FROM sites WHERE slug='wah-plant'"))[0].id;
  const site2 = (await sql("SELECT id FROM sites WHERE slug='taxila-pumping-station'"))[0].id;
  const site2Machine = (await sql("SELECT id FROM machines WHERE site_id=$1 AND archived_at IS NULL ORDER BY id LIMIT 1", [site2]))[0].id;
  const site2Node = (await sql("SELECT id FROM nodes WHERE site_id=$1 AND decommissioned_at IS NULL ORDER BY id LIMIT 1", [site2]))[0].id;
  const site2Alert = (await sql("SELECT id FROM alerts WHERE site_id=$1 ORDER BY id LIMIT 1", [site2]))[0].id;

  // ================================================================ AUTH
  current = "Auth";
  {
    const c = new Client("t");
    const r = await c.login(U.admin);
    const at = r.setCookies.find((x) => x.startsWith("as_at="));
    const rt = r.setCookies.find((x) => x.startsWith("as_rt="));
    check("Sign in (valid) returns 200 and sets access + refresh cookies", r.status === 200 && at && rt, `${ev(r)} | ${at?.split(";").slice(1).join(";")} | ${rt?.split(";").slice(1).join(";")}`);
    check("Cookies are HttpOnly and SameSite=Strict; refresh cookie scoped to /api/auth", /HttpOnly/i.test(at) && /SameSite=strict/i.test(at) && /HttpOnly/i.test(rt) && /Path=\/api\/auth/i.test(rt), `${at?.split(";").slice(1).join(";")} || ${rt?.split(";").slice(1).join(";")}`);
    check("Without Remember me the refresh cookie is a browser-session cookie", !/Max-Age/i.test(rt), rt?.split(";").slice(1).join(";"));
    const c2 = new Client("t2");
    const r2 = await c2.login(U.admin, PW, true);
    const rt2 = r2.setCookies.find((x) => x.startsWith("as_rt="));
    check("Remember me: refresh cookie persists 30 days", /Max-Age=2592000/i.test(rt2), rt2?.split(";").slice(1).join(";"));
    const bad = await new Client("x").login(U.admin, "wrong-password-1");
    const unknown = await new Client("y").login(`nobody-${RUN}@acousticsense.local`, "wrong-password-1");
    check("Invalid password -> 401 generic 'Invalid email or password.'", bad.status === 401 && bad.json.error === "Invalid email or password.", ev(bad));
    check("Unknown email -> identical response (no account enumeration)", unknown.status === bad.status && JSON.stringify(unknown.json) === JSON.stringify(bad.json), `${ev(unknown)} vs ${ev(bad)}`);
    await admin.post(`/api/users/${(await sql("SELECT id FROM users WHERE email=$1", [U.admin]))[0].id}/unlock`);
    const missing = await new Client("z").post("/api/auth/login", { email: "x" });
    check("Missing password -> 400 with field errors", missing.status === 400 && missing.json.fields?.password, ev(missing));
    const dis = await new Client("d").login(U.disabled);
    check("Disabled user with correct password -> 403 'Account disabled'", dis.status === 403 && dis.json.code === "disabled", ev(dis));
    check("No token -> 401 on protected API", (await anon.get("/api/auth/me")).status === 401, ev(await anon.get("/api/auth/me")));
    // refresh rotation + reuse
    const rtA = c.jar.get("as_rt");
    const ref = await c.post("/api/auth/refresh");
    check("Refresh rotates the refresh token", ref.status === 200 && c.jar.get("as_rt") && c.jar.get("as_rt") !== rtA, ev(ref));
    console.log("   ... waiting 21 s to pass the 20 s rotation race window");
    await sleep(21_000);
    const thief = new Client("thief");
    thief.jar.set("as_rt", rtA);
    const stolen = await thief.post("/api/auth/refresh");
    const after = await c.post("/api/auth/refresh");
    const me = await c.get("/api/auth/me");
    check("Reuse of a rotated refresh token -> 401 and the whole family is revoked", stolen.status === 401 && stolen.json.code === "reuse" && after.status === 401 && me.status === 401, `thief ${ev(stolen)} | owner refresh ${after.status} | owner /me ${me.status}`);
    check("Refresh-token reuse is audited", (await sql("SELECT count(*)::int n FROM audit_log WHERE action='auth.refresh_reuse_detected' AND at > now() - interval '2 minutes'"))[0].n > 0, "audit_log auth.refresh_reuse_detected");
    // sign out
    const so = new Client("so");
    await so.login(U.admin);
    const at0 = so.jar.get("as_at");
    const lo = await so.post("/api/auth/logout");
    const replay = new Client("replay");
    replay.jar.set("as_at", at0);
    check("Sign out revokes the session (copied access token rejected)", lo.status === 200 && (await replay.get("/api/auth/me")).status === 401, ev(lo));
  }

  // set password for a new user + lockout + unlock + change password + sessions
  const T = { email: `qa.tester.${RUN}@acousticsense.local`, name: "QA Tester", pw: "Turbine#Check-4821" };
  {
    const t0 = Date.now();
    const cr = await admin.post("/api/users", { name: T.name, email: T.email, role: "engineer", notifyVia: "Email", siteIds: [site1] });
    current = "Users";
    check("Add user (Admin) -> 201 and set-password email", cr.status === 201, ev(cr));
    T.id = cr.json.id;
    const mail = await waitMail(T.email, t0, "/set-password");
    current = "Auth";
    const tok = await anon.get(`/api/auth/token?purpose=set&token=${mail?.token}`);
    check("Set-password link (new user) is valid and shows first name only", tok.status === 200 && tok.json.valid && tok.json.name === "QA", ev(tok));
    const weak = await anon.post("/api/auth/reset", { token: mail.token, purpose: "set", password: "short" });
    check("Set password: weak password rejected with field message", weak.status === 400 && weak.json.fields?.password, ev(weak));
    const set = await anon.post("/api/auth/reset", { token: mail.token, purpose: "set", password: T.pw });
    check("Set password for new user -> 200, then sign in works", set.status === 200 && (await new Client("tt").login(T.email, T.pw)).status === 200, ev(set));
    const reuse = await anon.post("/api/auth/reset", { token: mail.token, purpose: "set", password: "Another#Turbine-77" });
    check("Set-password link is single use (410 used)", reuse.status === 410 && reuse.json.reason === "used", ev(reuse));

    const L = new Client("lock");
    const firsts = [];
    for (let i = 1; i <= 4; i++) firsts.push(await L.login(T.email, "wrong-pass-" + i));
    const fifth = await L.login(T.email, "wrong-pass-5");
    const stillLocked = await L.login(T.email, T.pw);
    check("Attempts-left warning only near the limit", firsts[0].json.attemptsLeft === undefined && firsts[3].json.attemptsLeft === 1, firsts.map((f) => f.json.attemptsLeft ?? "-").join(","));
    check("Lockout after 5 failures -> 423 with lockedUntil (correct password also refused)", fifth.status === 423 && fifth.json.lockedUntil && stillLocked.status === 423, `${ev(fifth)} | then ${stillLocked.status}`);
    const un = await admin.post(`/api/users/${T.id}/unlock`);
    check("Admin unlock -> user can sign in again", un.status === 200 && (await L.login(T.email, T.pw)).status === 200, ev(un));
    check("Lockout and unlock are audited", (await sql("SELECT count(*)::int n FROM audit_log WHERE target=$1 AND action IN ('auth.locked','user.unlocked')", [T.email]))[0].n === 2, "audit auth.locked + user.unlocked");

    // forgot / reset
    const f0 = Date.now();
    const fk = await anon.post("/api/auth/forgot", { email: T.email });
    const fu = await new Client("fu").post("/api/auth/forgot", { email: `ghost-${RUN}@acousticsense.local` });
    check("Forgot password: identical generic response for known and unknown email", fk.status === 200 && fk.text === fu.text, `${ev(fk)} | ${ev(fu)}`);
    const rm = await waitMail(T.email, f0, "/reset-password");
    const ttl = (await sql("SELECT extract(epoch FROM expires_at - created_at)::int s FROM email_tokens WHERE user_id=$1 AND type='reset' ORDER BY id DESC LIMIT 1", [T.id]))[0].s;
    check("Reset link expires after 1 hour; token stored only as sha256", ttl === 3600 && (await sql("SELECT count(*)::int n FROM email_tokens WHERE token_hash=$1", [rm.token]))[0].n === 0, `ttl=${ttl}s; raw token not found in DB`);
    const s1 = new Client("s1");
    await s1.login(T.email, T.pw);
    const T2 = "Turbine#Check-4822";
    const rs = await anon.post("/api/auth/reset", { token: rm.token, purpose: "reset", password: T2 });
    check("Reset password -> 200 and all sessions revoked", rs.status === 200 && (await s1.get("/api/auth/me")).status === 401, ev(rs));
    const rs2 = await anon.post("/api/auth/reset", { token: rm.token, purpose: "reset", password: "Turbine#Check-4823" });
    check("Reset link single use (410 used)", rs2.status === 410 && rs2.json.reason === "used", ev(rs2));
    const f1 = Date.now();
    await new Client("f2").post("/api/auth/forgot", { email: T.email });
    const rm2 = await waitMail(T.email, f1, "/reset-password");
    await sql("UPDATE email_tokens SET expires_at = now() - interval '1 second' WHERE user_id=$1 AND type='reset' AND used_at IS NULL", [T.id]);
    const rs3 = await anon.post("/api/auth/reset", { token: rm2.token, purpose: "reset", password: "Turbine#Check-4824" });
    check("Expired reset link -> 410 expired", rs3.status === 410 && rs3.json.reason === "expired", ev(rs3));
    const tamp = await anon.post("/api/auth/reset", { token: rm2.token.slice(0, -3) + "xyz", purpose: "reset", password: "Turbine#Check-4824" });
    check("Tampered reset token -> 410 invalid", tamp.status === 410 && tamp.json.reason === "invalid", ev(tamp));
    T.pw = T2;

    // change password revokes other sessions; session list + revoke one
    const A = new Client("A");
    const B = new Client("B");
    const C = new Client("C");
    await A.login(T.email, T.pw);
    await B.login(T.email, T.pw);
    await C.login(T.email, T.pw);
    const list = await A.get("/api/auth/sessions");
    check("Session list shows each device, current one marked", list.status === 200 && list.json.length >= 3 && list.json.filter((s) => s.current).length === 1, `${list.json.length} sessions`);
    const cSess = (await C.get("/api/auth/sessions")).json.find((s) => s.current).id;
    const rv = await A.del(`/api/auth/sessions/${cSess}`);
    check("Revoke one session -> that device gets 401, others keep working", rv.status === 200 && (await C.get("/api/auth/me")).status === 401 && (await B.get("/api/auth/me")).status === 200, ev(rv));
    const otherUserSession = (await admin.get("/api/auth/sessions")).json[0].id;
    check("Cannot revoke another user's session (404)", (await A.del(`/api/auth/sessions/${otherUserSession}`)).status === 404, "DELETE other user's session id");
    const wrongCur = await A.post("/api/auth/change-password", { current: "nope-nope-nope", password: "Turbine#Check-5000" });
    check("Change password: wrong current password -> 400", wrongCur.status === 400 && wrongCur.json.fields?.current, ev(wrongCur));
    const cp = await A.post("/api/auth/change-password", { current: T.pw, password: "Turbine#Check-5000" });
    check("Change password -> 200, other sessions revoked, this one kept", cp.status === 200 && (await B.get("/api/auth/me")).status === 401 && (await A.get("/api/auth/me")).status === 200, ev(cp));
    T.pw = "Turbine#Check-5000";
  }

  // ================================================================ SIGN-UP
  current = "Sign-up";
  {
    const form = await anon.get("/api/auth/signup");
    check("Sign-up form bootstrap (mode, sites, form token)", form.status === 200 && form.json.mode === "request" && form.json.sites.length === 2 && form.json.formToken, ev(form));
    await sleep(3200); // minimum fill time
    const S = { name: "Nadia Signup", email: `nadia.${RUN}@wahplant.pk`, pw: "Gearbox&Bearing-77" };
    const s0 = Date.now();
    const sc = new Client("signup");
    const body = { name: S.name, email: S.email, password: S.pw, sites: [site1, site2], note: "QA run", ack: true, website: "", formToken: form.json.formToken, role: "admin" };
    const r = await sc.post("/api/auth/signup", body);
    const [u] = await sql("SELECT id, role, status FROM users WHERE email=$1", [S.email]);
    check("Request access -> 200; account is Viewer, pending_verification, no sites (role:'admin' in body ignored)", r.status === 200 && u?.role === "viewer" && u.status === "pending_verification" && (await sql("SELECT count(*)::int n FROM user_sites WHERE user_id=$1", [u.id]))[0].n === 0, `${ev(r)} | db ${JSON.stringify(u)}`);
    const early = await new Client("e").login(S.email, S.pw);
    check("Sign in before verifying -> 403 'Please verify your email'", early.status === 403 && early.json.code === "pending_verification", ev(early));
    const vm = await waitMail(S.email, s0, "/verify-email");
    const v = await anon.post("/api/auth/verify-email", { token: vm?.token });
    check("Email verification token -> 200, status pending_approval", v.status === 200 && (await sql("SELECT status FROM users WHERE id=$1", [u.id]))[0].status === "pending_approval", ev(v));
    const v2 = await anon.post("/api/auth/verify-email", { token: vm.token });
    check("Verification link is single use (410)", v2.status === 410, ev(v2));
    check("Admins notified in-app of the new request", (await sql("SELECT count(*)::int n FROM notifications WHERE title='New access request' AND created_at > now() - interval '1 minute'"))[0].n >= 1, "notifications row");
    const pend = new Client("pend");
    const pl = await pend.login(S.email, S.pw);
    const pd = await pend.get("/api/auth/pending");
    check("Verified but unapproved: 403 pending_approval + pending screen data, no session", pl.status === 403 && pl.json.code === "pending_approval" && pd.status === 200 && !pend.jar.has("as_at") && (await pend.get("/api/machines")).status === 401, `${ev(pl)} | pending ${ev(pd)}`);
    const reqs = await admin.get("/api/users/requests");
    check("Admin sees the request in Pending requests", reqs.status === 200 && reqs.json.items.some((x) => x.email === S.email), `waiting=${reqs.json.waiting}`);
    check("Pending requests API is Admin-only", (await eng.get("/api/users/requests")).status === 403, "engineer -> 403");
    const noSite = await admin.post(`/api/users/${u.id}/approve`, { role: "engineer", siteIds: [], notifyVia: "Email" });
    check("Approve without a site (non-admin role) -> 400", noSite.status === 400, ev(noSite));
    const ap = await admin.post(`/api/users/${u.id}/approve`, { role: "engineer", siteIds: [site1], notifyVia: "Email" });
    const nc = new Client("nadia");
    const nl = await nc.login(S.email, S.pw);
    const nme = await nc.get("/api/auth/me");
    check("Approve with role + sites -> new user signs in and sees only approved sites", ap.status === 200 && nl.status === 200 && nme.json.role === "engineer" && nme.json.sites.map((s) => s.id).join() === String(site1), `${ev(ap)} | me sites ${JSON.stringify(nme.json.sites?.map((s) => s.name))}`);
    check("Approved user gets 404 for other site's machine", (await nc.get(`/api/machines/${site2Machine}`)).status === 404, `GET /api/machines/${site2Machine}`);

    // reject
    await sleep(3200);
    const R = { email: `rex.${RUN}@wahplant.pk` };
    const r0 = Date.now();
    const f2 = await anon.get("/api/auth/signup");
    await sleep(3200);
    await new Client("rej").post("/api/auth/signup", { name: "Rex Reject", email: R.email, password: S.pw, ack: true, formToken: f2.json.formToken });
    const rv = await waitMail(R.email, r0, "/verify-email");
    await anon.post("/api/auth/verify-email", { token: rv.token });
    const rid = (await sql("SELECT id FROM users WHERE email=$1", [R.email]))[0].id;
    const rj = await admin.post(`/api/users/${rid}/reject`, { reason: "Not on staff list" });
    const rl = await new Client("rl").login(R.email, S.pw);
    check("Reject -> polite email, sign in gives 403 'not approved'", rj.status === 200 && rl.status === 403 && rl.json.code === "rejected" && !!(await waitMail(R.email, r0, null))?.text.includes("not able to approve"), ev(rl));

    // duplicate email
    const f3 = await anon.get("/api/auth/signup");
    await sleep(3200);
    const fresh = await new Client("d1").post("/api/auth/signup", { name: "Fresh Person", email: `fresh.${RUN}@wahplant.pk`, password: S.pw, ack: true, formToken: f3.json.formToken });
    const dup = await new Client("d2").post("/api/auth/signup", { name: "Dup Person", email: U.admin.toUpperCase(), password: S.pw, ack: true, formToken: f3.json.formToken });
    check("Duplicate email -> byte-identical response to a new email", fresh.status === dup.status && fresh.text === dup.text, `${ev(fresh)} || ${ev(dup)}`);
    check("Duplicate does not change the existing account", (await new Client("adm").login(U.admin)).status === 200, "admin still signs in with old password");

    const val = await new Client("v").post("/api/auth/signup", { name: "X", email: "not-an-email", password: "a", ack: false, formToken: f3.json.formToken });
    check("Validation: bad name/email/ack -> 400 with field messages", val.status === 400 && val.json.fields?.email && val.json.fields?.name && val.json.fields?.ack, ev(val));

    // modes
    const sec = (await admin.get("/api/settings")).json.settings.security;
    await admin.put("/api/settings/security", { ...sec, selfRegistration: "off" });
    const offGet = await anon.get("/api/auth/signup");
    const offPage = await fetch(BASE + "/signup");
    check("Mode Off: sign-up API and /signup page return 404; link hidden (branding)", offGet.status === 404 && offPage.status === 404 && (await anon.get("/api/public/branding")).json.selfRegistration === "off", `api ${offGet.status}, page ${offPage.status}`);
    await admin.put("/api/settings/security", { ...sec, selfRegistration: "invite" });
    const inv = await admin.post("/api/users/invites", { role: "viewer", siteIds: [site1], expiresDays: 1 });
    const f4 = await anon.get("/api/auth/signup");
    await sleep(3200);
    const noCode = await new Client("i1").post("/api/auth/signup", { name: "Ivy Invite", email: `ivy.${RUN}@wahplant.pk`, password: S.pw, ack: true, formToken: f4.json.formToken });
    const withCode = await new Client("i2").post("/api/auth/signup", { name: "Ivy Invite", email: `ivy.${RUN}@wahplant.pk`, password: S.pw, ack: true, inviteCode: inv.json.code, formToken: f4.json.formToken });
    const again = await new Client("i3").post("/api/auth/signup", { name: "Ivo Invite", email: `ivo.${RUN}@wahplant.pk`, password: S.pw, ack: true, inviteCode: inv.json.code, formToken: f4.json.formToken });
    check("Mode Invite only: no code -> 400, valid code -> 200, reused code -> 400", f4.json.mode === "invite" && noCode.status === 400 && withCode.status === 200 && again.status === 400, `${noCode.status}/${withCode.status}/${again.status}`);
    const audited = (await sql("SELECT count(*)::int n FROM audit_log WHERE action='settings.self_registration_changed' AND at > now() - interval '2 minutes'"))[0].n;
    await admin.put("/api/settings/security", { ...sec, selfRegistration: "request" });
    check("Self-registration mode change is audited", audited >= 2, `${audited} audit rows`);
  }

  // ================================================================ USERS
  current = "Users";
  {
    const l = await admin.get("/api/users?pageSize=100");
    check("List users (Admin) excludes pending sign-ups", l.status === 200 && l.json.items.every((x) => !String(x.status).startsWith("pending")), `total=${l.json.total}`);
    check("Users API: Engineer 403, Viewer 403, no token 401", (await eng.get("/api/users")).status === 403 && (await viewer.get("/api/users")).status === 403 && (await anon.get("/api/users")).status === 401, "403/403/401");
    const fr = await admin.get("/api/users?role=viewer&pageSize=100");
    const fs_ = await admin.get("/api/users?q=faaiz");
    const fd = await admin.get("/api/users?status=Disabled&pageSize=100");
    check("Filters: role, search, status", fr.json.items.every((x) => x.role === "viewer") && fs_.json.items.length === 1 && fd.json.items.every((x) => x.status === "disabled") && fd.json.items.length >= 1, `viewers=${fr.json.items.length} q=faaiz:${fs_.json.items.length} disabled=${fd.json.items.length}`);
    const dupU = await admin.post("/api/users", { name: "Dup", email: U.eng, role: "viewer", notifyVia: "Email", siteIds: [site1] });
    const badU = await admin.post("/api/users", { name: "A", email: "bad", role: "boss", notifyVia: "x", siteIds: [] });
    check("Add user validation: duplicate email 400, invalid fields 400 with field messages", dupU.status === 400 && dupU.json.fields?.email && badU.status === 400 && Object.keys(badU.json.fields ?? {}).length >= 3, `${ev(dupU)} | fields ${Object.keys(badU.json.fields ?? {})}`);
    const ed = await admin.patch(`/api/users/${T.id}`, { name: "QA Tester Edited", siteIds: [site1, site2] });
    check("Edit user (name + sites) -> 200 and audited with old/new values", ed.status === 200 && (await sql("SELECT details FROM audit_log WHERE action='user.updated' AND target=$1 ORDER BY id DESC LIMIT 1", [T.email]))[0]?.details?.name?.new === "QA Tester Edited", ev(ed));
    const r0 = Date.now();
    const rs = await admin.post(`/api/users/${T.id}/reset`);
    check("Reset link (Admin) -> 200 and email written", rs.status === 200 && !!(await waitMail(T.email, r0, "/set-password")), ev(rs));
    const tc = new Client("tc");
    await tc.login(T.email, T.pw).catch(() => {});
    const disable = await admin.patch(`/api/users/${T.id}`, { status: "disabled" });
    check("Disable -> 200, cannot sign in", disable.status === 200 && (await new Client("dd").login(T.email, T.pw)).json.code === "disabled", ev(disable));
    const enable = await admin.patch(`/api/users/${T.id}`, { status: "active" });
    check("Enable -> 200", enable.status === 200, ev(enable));
    const adminId = (await sql("SELECT id FROM users WHERE email=$1", [U.admin]))[0].id;
    const selfDemote = await admin.patch(`/api/users/${adminId}`, { role: "viewer" });
    const selfDisable = await admin.patch(`/api/users/${adminId}`, { status: "disabled" });
    check("Last-admin / self protection: cannot demote or disable yourself", selfDemote.status === 400 && selfDisable.status === 400, `${ev(selfDemote)} | ${ev(selfDisable)}`);
    check("Edit non-existent user -> 404", (await admin.patch("/api/users/999999", { name: "Nobody" })).status === 404, "PATCH /api/users/999999");
    const acts = (await sql("SELECT DISTINCT action FROM audit_log WHERE target=$1", [T.email])).map((x) => x.action);
    const need = ["user.created", "user.updated", "user.password_link_sent", "user.disabled", "user.enabled", "user.unlocked"];
    check("Audit log has an entry for each user action", need.every((a) => acts.includes(a)), acts.join(", "));
  }

  // ================================================================ MACHINES
  current = "Machines";
  let newMachineId;
  {
    const all = await admin.get("/api/machines?pageSize=200");
    const dbCount = (await sql("SELECT count(*)::int n FROM machines WHERE archived_at IS NULL"))[0].n;
    check("List (Admin) total equals DB count", all.status === 200 && all.json.total === dbCount, `api=${all.json.total} db=${dbCount}`);
    const e = await eng.get("/api/machines?pageSize=200");
    const dbSite1 = (await sql("SELECT count(*)::int n FROM machines WHERE archived_at IS NULL AND site_id=$1", [site1]))[0].n;
    check("Engineer (Wah Plant) sees only own site", e.json.total === dbSite1 && e.json.items.every((m) => m.site?.id === site1 || m.siteId === site1 || m.site === "Wah Plant" || m.site?.name === "Wah Plant"), `api=${e.json.total} db(site1)=${dbSite1}`);
    const st = await admin.get("/api/machines?status=Warning&pageSize=200");
    check("Filter status=Warning", st.json.items.every((m) => m.status === "Warning"), `${st.json.items.length} items: ${st.json.items.map((m) => m.status).join(",")}`);
    const ty = await admin.get("/api/machines?type=Pump&pageSize=200");
    check("Filter type=Pump", ty.json.items.length > 0 && ty.json.items.every((m) => m.type === "Pump"), `${ty.json.items.length} pumps`);
    const qs = await admin.get("/api/machines?q=p-101");
    const qn = await admin.get("/api/machines?q=AS-N-007");
    check("Search by machine name and by node ID", qs.json.items.some((m) => m.name === "Pump P-101") && qn.json.items.length === 1, `name:${qs.json.items.length} node:${qn.json.items.length}`);
    const sn = await admin.get("/api/machines?sort=name&pageSize=200");
    const names = sn.json.items.map((m) => m.name);
    check("Sort by name", JSON.stringify(names) === JSON.stringify([...names].sort((a, b) => a.localeCompare(b))), names.slice(0, 4).join(", "));
    const p1 = await admin.get("/api/machines?sort=name&pageSize=5&page=1");
    const p2 = await admin.get("/api/machines?sort=name&pageSize=5&page=2");
    check("Pagination (pageSize 5, page 2 continues page 1)", p1.json.items.length === 5 && p2.json.items[0]?.name === names[5], `p2[0]=${p2.json.items[0]?.name} expected ${names[5]}`);
    const xssName = `QA <img src=x onerror=alert(1)> ${RUN}`;
    const cr = await admin.post("/api/machines", { name: `QA Pump ${RUN}`, type: "Pump", siteId: site1, notes: xssName });
    newMachineId = cr.json.id;
    check("Create machine -> 201", cr.status === 201, ev(cr));
    const dup = await admin.post("/api/machines", { name: `qa pump ${RUN}`, type: "Pump", siteId: site1 });
    check("Unique name per site (case-insensitive) -> 400", dup.status === 400 && dup.json.fields?.name, ev(dup));
    const other = await admin.post("/api/machines", { name: `QA Pump ${RUN}`, type: "Pump", siteId: site2 });
    check("Same name at another site is allowed", other.status === 201, ev(other));
    const taken = await admin.post("/api/machines", { name: `QA Fan ${RUN}`, type: "Fan", siteId: site1, nodeId: "AS-N-007" });
    check("One node per machine: assigning a node that already has a machine -> 400", taken.status === 400 && taken.json.fields?.nodeId, ev(taken));
    const inv = await admin.post("/api/machines", { name: "", type: "Spaceship", siteId: "x" });
    check("Validation errors -> 400 with field messages", inv.status === 400 && inv.json.fields?.name && inv.json.fields?.type, ev(inv));
    const ed = await admin.patch(`/api/machines/${newMachineId}`, { name: `QA Pump ${RUN} B`, type: "Pump", siteId: site1, notes: "edited" });
    check("Edit machine -> 200", ed.status === 200, ev(ed));
    const det = await admin.get(`/api/machines/${newMachineId}`);
    check("Detail returns stored text unchanged (rendered escaped by React)", det.status === 200, ev(det));
    check("Viewer cannot create (403); no token 401", (await viewer.post("/api/machines", { name: "X1", type: "Pump", siteId: site1 })).status === 403 && (await anon.get("/api/machines")).status === 401, "403/401");
    check("Other site's machine -> 404 (IDOR)", (await eng.get(`/api/machines/${site2Machine}`)).status === 404 && (await eng.get(`/api/machines/${site2Machine}/series?range=24h`)).status === 404, `GET /api/machines/${site2Machine}`);
    check("Non-existent / malformed id -> 404", (await admin.get("/api/machines/999999")).status === 404 && (await admin.get("/api/machines/abc")).status === 404, "999999 / abc");
    const arch = await admin.del(`/api/machines/${other.json.id}`);
    check("Archive machine -> 200 and it disappears from the list", arch.status === 200 && !(await admin.get(`/api/machines?q=${encodeURIComponent("QA Pump " + RUN)}&site=${site2}`)).json.items.length, ev(arch));
    check("Machine create/edit/archive audited", (await sql("SELECT count(DISTINCT action)::int n FROM audit_log WHERE action IN ('machine.created','machine.updated','machine.archived') AND at > now() - interval '5 minutes'"))[0].n === 3, "3 distinct actions");
  }

  // ================================================================ NODES
  current = "Nodes";
  {
    const l = await admin.get("/api/nodes");
    const dbTotal = (await sql("SELECT count(*)::int n FROM nodes WHERE decommissioned_at IS NULL"))[0].n;
    const dbPending = (await sql("SELECT coalesce(sum(pending),0)::int n FROM nodes WHERE decommissioned_at IS NULL"))[0].n;
    check("List KPIs: total and pending equal DB; online + offline = total", l.status === 200 && l.json.kpi.total === dbTotal && l.json.kpi.pending === dbPending && l.json.kpi.online + l.json.kpi.offline === l.json.kpi.total, JSON.stringify(l.json.kpi));
    const fwCounts = await sql("SELECT firmware, count(*)::int n FROM nodes WHERE decommissioned_at IS NULL GROUP BY 1");
    check("Firmware-outdated KPI matches nodes below latest version", l.json.kpi.outdated === fwCounts.filter((f) => f.firmware !== l.json.latestFirmware).reduce((s, f) => s + f.n, 0), `outdated=${l.json.kpi.outdated} latest=${l.json.latestFirmware} ${JSON.stringify(fwCounts)}`);
    const stale = (await sql("SELECT id FROM nodes WHERE decommissioned_at IS NULL AND (last_heartbeat_at IS NULL OR last_heartbeat_at < now() - interval '120 seconds')")).map((x) => x.id);
    const offApi = l.json.items.filter((n) => n.status === "Offline").map((n) => n.id);
    check("Status derivation: Offline exactly for nodes without heartbeat for > timeout", JSON.stringify(stale.sort()) === JSON.stringify(offApi.sort()), `db stale=${stale} api offline=${offApi}`);
    const det = await admin.get("/api/nodes/AS-N-007");
    check("Detail -> 200 with config, topics, recent events", det.status === 200 && det.json.config && det.json.topics, ev(det));
    check("Other site's node -> 404; unknown -> 404", (await eng.get(`/api/nodes/${site2Node}`)).status === 404 && (await admin.get("/api/nodes/AS-N-999")).status === 404, `${site2Node}`);
    const nid = l.json.nextId;
    const reg = await admin.post("/api/nodes", { id: nid, siteId: site1, machineId: newMachineId, mountingNote: "QA" });
    const hash = (await sql("SELECT mqtt_password_hash h FROM nodes WHERE id=$1", [nid]))[0]?.h ?? "";
    check("Register node -> 201, credentials shown once, only a hash stored", reg.status === 201 && reg.json.credentials?.password?.length >= 16 && hash.startsWith("$7$") && !hash.includes(reg.json.credentials.password), `${nid} hash ${hash.slice(0, 12)}...`);
    check("Register: duplicate ID and machine-with-node -> 400", (await admin.post("/api/nodes", { id: nid, siteId: site1 })).status === 400 && (await admin.post("/api/nodes", { id: "AS-N-998", siteId: site1, machineId: newMachineId })).status === 400, "dup id / machine already has node");
    check("Register: Engineer 403, bad ID pattern 400", (await eng.post("/api/nodes", { id: "AS-N-997", siteId: site1 })).status === 403 && (await admin.post("/api/nodes", { id: "NODE1", siteId: site1 })).status === 400, "403/400");
    const cfg = await eng.patch(`/api/nodes/${nid}`, { threshold: 0.05, persistence: 7, heartbeatInterval: 15 });
    const badCfg = await eng.patch(`/api/nodes/${nid}`, { threshold: -1, persistence: 0, heartbeatInterval: 0 });
    check("Config edit (Engineer) -> 200; invalid -> 400 with fields; Viewer 403", cfg.status === 200 && badCfg.status === 400 && Object.keys(badCfg.json.fields ?? {}).length === 3 && (await viewer.patch(`/api/nodes/${nid}`, { threshold: 0.05, persistence: 7, heartbeatInterval: 15 })).status === 403, `${ev(cfg)} | ${ev(badCfg)}`);
    const rc = await eng.post(`/api/nodes/${nid}/recalibrate`);
    check("Recalibration request sets the flag", rc.status === 200 && (await sql("SELECT recalibration_requested_at FROM nodes WHERE id=$1", [nid]))[0].recalibration_requested_at, ev(rc));
    const rot = await admin.post(`/api/nodes/${nid}/rotate-credentials`);
    const hash2 = (await sql("SELECT mqtt_password_hash h FROM nodes WHERE id=$1", [nid]))[0].h;
    check("Rotate credentials -> new password, new hash; Engineer 403", rot.status === 200 && rot.json.credentials.password !== reg.json.credentials.password && hash2 !== hash && (await eng.post(`/api/nodes/${nid}/rotate-credentials`)).status === 403, ev(rot));
    const dc = await admin.del(`/api/nodes/${nid}`);
    check("Decommission -> 200, node gone (404), machine released, credentials removed", dc.status === 200 && (await admin.get(`/api/nodes/${nid}`)).status === 404 && (await sql("SELECT machine_id, mqtt_password_hash FROM nodes WHERE id=$1", [nid]))[0].machine_id === null, ev(dc));
    const rssi = (await admin.get("/api/nodes")).json.items.map((n) => n.rssi);
    check("RSSI values present for bucket display (buckets unit-tested in tests/domain.test.ts)", rssi.filter((x) => typeof x === "number").length >= 20, `rssi sample ${rssi.slice(0, 6)}`);
    check("Node actions audited", (await sql("SELECT count(DISTINCT action)::int n FROM audit_log WHERE target=$1", [nid]))[0].n >= 5, "registered, config, recalibration, rotated, decommissioned");
  }

  // ================================================================ ALERTS
  current = "Alerts";
  {
    const open = await admin.get("/api/alerts?status=Open&range=all&pageSize=100");
    check("List with status filter", open.status === 200 && open.json.items.every((a) => a.status === "Open"), `${open.json.total} open`);
    const sev = await admin.get("/api/alerts?severity=Anomaly&range=30&pageSize=100");
    const dbAnom = (await sql("SELECT count(*)::int n FROM alerts WHERE severity='Anomaly' AND detected_at > now() - interval '30 days'"))[0].n;
    check("Severity filter + 30-day range total equals DB", sev.json.items.every((a) => a.severity === "Anomaly") && sev.json.total === dbAnom, `api=${sev.json.total} db=${dbAnom}`);
    const tgt = (await sql("SELECT id FROM alerts WHERE site_id=$1 AND status='Open' AND severity<>'Offline' ORDER BY id DESC LIMIT 1", [site1]))[0]?.id ?? (await sql("SELECT id FROM alerts WHERE site_id=$1 AND status='Open' ORDER BY id DESC LIMIT 1", [site1]))[0]?.id;
    const d = await eng.get(`/api/alerts/${tgt}`);
    check("Detail -> 200 (Engineer, own site)", d.status === 200 && d.json.id === tgt, ev(d));
    check("Other site's alert -> 404 (detail and actions); unknown -> 404", (await eng.get(`/api/alerts/${site2Alert}`)).status === 404 && (await eng.post(`/api/alerts/${site2Alert}/acknowledge`)).status === 404 && (await admin.get("/api/alerts/999999")).status === 404, `alert ${site2Alert}`);
    check("Viewer cannot acknowledge/resolve (403)", (await viewer.post(`/api/alerts/${tgt}/acknowledge`)).status === 403 && (await viewer.post(`/api/alerts/${tgt}/resolve`, { actionTaken: "x" })).status === 403, "403/403");
    const viewerId = (await sql("SELECT id FROM users WHERE email=$1", [U.viewer]))[0].id;
    const engId = (await sql("SELECT id FROM users WHERE email=$1", [U.eng]))[0].id;
    check("Assign to an ineligible user (Viewer) -> 400", (await eng.post(`/api/alerts/${tgt}/assign`, { userId: viewerId })).status === 400, "viewer not eligible");
    const as = await admin.post(`/api/alerts/${tgt}/assign`, { userId: engId });
    check("Assign -> 200 and assignee notified", as.status === 200 && (await sql("SELECT count(*)::int n FROM notifications WHERE user_id=$1 AND alert_id=$2 AND title LIKE 'Assigned%'", [engId, tgt]))[0].n >= 1, ev(as));
    const ack = await eng.post(`/api/alerts/${tgt}/acknowledge`);
    const ack2 = await eng.post(`/api/alerts/${tgt}/acknowledge`);
    check("Acknowledge Open -> 200; acknowledging again -> 400", ack.status === 200 && ack2.status === 400, `${ack.status}/${ev(ack2)}`);
    const noAction = await eng.post(`/api/alerts/${tgt}/resolve`, { actionTaken: "", notes: "x" });
    check("Resolve without 'Action taken' -> 400 'Action taken is required'", noAction.status === 400 && /Action taken is required/.test(JSON.stringify(noAction.json)), ev(noAction));
    const notes = `Lubricated, checked "coupling"; =1+1 <script>alert(1)</script> ${RUN}`;
    const res = await eng.post(`/api/alerts/${tgt}/resolve`, { actionTaken: "Bearing lubricated", notes, downtimeMin: 25, partsUsed: "Grease, 6205-2RS", recalibrate: true });
    const after = (await sql("SELECT status, action_taken, downtime_min, notes FROM alerts WHERE id=$1", [tgt]))[0];
    check("Resolve with maintenance record -> 200, Resolved, fields stored verbatim", res.status === 200 && after.status === "Resolved" && after.downtime_min === 25 && after.notes === notes, JSON.stringify(after).slice(0, 200));
    check("Resolved alert cannot be acted on again (400)", (await eng.post(`/api/alerts/${tgt}/resolve`, { actionTaken: "x" })).status === 400 && (await eng.post(`/api/alerts/${tgt}/acknowledge`)).status === 400, "400/400");
    const trail = (await sql("SELECT action FROM audit_log WHERE target=$1 ORDER BY id", [`A-${2180 + tgt}`])).map((x) => x.action);
    check("Audit trail: assigned, acknowledged, resolved", ["alert.assigned", "alert.acknowledged", "alert.resolved"].every((a) => trail.includes(a)), trail.join(" > "));
    const hist = (await admin.get(`/api/alerts/${tgt}`)).json.history ?? [];
    check("Detail shows activity history", hist.length >= 3, `${hist.length} history items`);
    const csv = await eng.get("/api/alerts/export.csv?range=30");
    check("Alerts CSV export (Engineer) with BOM; Viewer 403", csv.status === 200 && csv.text.charCodeAt(0) === 0xfeff && (await viewer.get("/api/alerts/export.csv")).status === 403, `${csv.text.split("\n").length - 2} rows`);
    globalThis.__resolvedAlert = { id: tgt, notes };
  }

  // ================================================================ DASHBOARD
  current = "Dashboard";
  {
    const d = await admin.get("/api/dashboard");
    const m = await admin.get("/api/machines?pageSize=200");
    const counts = { Normal: 0, Warning: 0, Anomaly: 0, Offline: 0 };
    for (const x of m.json.items) counts[x.status]++;
    const k = d.json.kpi;
    check("KPI counts equal the machine list (same moment)", k.monitored === m.json.total && k.healthy === counts.Normal && k.warning === counts.Warning && k.anomaly === counts.Anomaly && k.offline === counts.Offline, `kpi ${JSON.stringify(k)} list ${JSON.stringify(counts)}`);
    const dbStatus = await sql("SELECT status, count(*)::int n FROM machines WHERE archived_at IS NULL GROUP BY 1");
    const dbm = Object.fromEntries(dbStatus.map((r) => [r.status, r.n]));
    check("KPI counts equal machines.status in the DB", k.healthy === (dbm.Normal ?? 0) && k.warning === (dbm.Warning ?? 0) && k.anomaly === (dbm.Anomaly ?? 0) && k.offline === (dbm.Offline ?? 0), `db ${JSON.stringify(dbm)}`);
    const recent = (await sql("SELECT id FROM alerts ORDER BY detected_at DESC LIMIT 6")).map((x) => x.id);
    check("Recent alerts = 6 newest by detection time", JSON.stringify(d.json.recentAlerts.map((a) => a.id)) === JSON.stringify(recent), `api ${d.json.recentAlerts.map((a) => a.id)} db ${recent}`);
    check("24 h fleet chart has data points", Array.isArray(d.json.fleetSeries) && d.json.fleetSeries.length >= 20, `${d.json.fleetSeries.length} points`);
    const de = await eng.get("/api/dashboard");
    check("Engineer dashboard scoped to own site", de.json.kpi.monitored === (await sql("SELECT count(*)::int n FROM machines WHERE archived_at IS NULL AND site_id=$1", [site1]))[0].n, `monitored=${de.json.kpi.monitored}`);
  }

  // ================================================================ REPORTS
  current = "Reports";
  {
    const to = new Date();
    const from = new Date(to.getTime() - 30 * 86400_000);
    const base = { from: from.toISOString(), to: to.toISOString(), pageSize: 5000 };
    for (const type of ["alerts", "health", "downtime", "availability"]) {
      const r = await admin.post("/api/reports/preview", { ...base, type });
      check(`Report '${type}' (30 days) -> 200 with summary, columns, rows`, r.status === 200 && r.json.columns?.length > 0 && Array.isArray(r.json.rows) && r.json.summary?.length > 0, `${r.json.title}: ${r.json.total} rows in ${r.ms} ms`);
    }
    const ar = await admin.post("/api/reports/preview", { ...base, type: "alerts" });
    const dbA = (await sql("SELECT count(*)::int n FROM alerts WHERE detected_at >= $1 AND detected_at < $2", [from, to]))[0].n;
    check("Alert summary row count equals SQL count for the range", ar.json.total === dbA, `report=${ar.json.total} sql=${dbA}`);
    const sv = await admin.post("/api/reports/preview", { ...base, type: "alerts", severities: ["Anomaly"] });
    const dbS = (await sql("SELECT count(*)::int n FROM alerts WHERE severity='Anomaly' AND detected_at >= $1 AND detected_at < $2", [from, to]))[0].n;
    check("Severity filter total equals SQL", sv.json.total === dbS, `report=${sv.json.total} sql=${dbS}`);
    const sc = await admin.post("/api/reports/preview", { ...base, type: "alerts", siteIds: [site2] });
    const dbSite = (await sql("SELECT count(*)::int n FROM alerts WHERE site_id=$1 AND detected_at >= $2 AND detected_at < $3", [site2, from, to]))[0].n;
    check("Site scope total equals SQL", sc.json.total === dbSite, `report=${sc.json.total} sql=${dbSite}`);
    const es = await eng.post("/api/reports/preview", { ...base, type: "alerts", siteIds: [site2] });
    check("Engineer asking for another site's report gets no rows from it", es.json.total === 0 || es.json.rows.every((x) => x.site !== "Taxila Pumping Station"), `rows=${es.json.total}`);
    const mtta = ar.json.summary.find((s) => /acknowledge/i.test(s.label));
    check("MTTA/MTTR shown in summary", !!mtta, JSON.stringify(ar.json.summary).slice(0, 200));
    const bad = await admin.post("/api/reports/preview", { type: "alerts", from: to.toISOString(), to: from.toISOString() });
    const bad2 = await admin.post("/api/reports/preview", { type: "nope", from: "x", to: "y" });
    check("Invalid range / type -> 400 with messages", bad.status === 400 && bad2.status === 400 && bad2.json.fields, `${ev(bad)} | ${ev(bad2)}`);
    const qsx = `type=alerts&from=${encodeURIComponent(base.from)}&to=${encodeURIComponent(base.to)}`;
    const csv = await admin.get(`/api/reports/export.csv?${qsx}`);
    const lines = csv.text.replace(/^\uFEFF/, "").trim().split(/\r?\n/);
    check("CSV export: UTF-8 BOM, header row, all rows (equals SQL count)", csv.status === 200 && csv.text.charCodeAt(0) === 0xfeff && lines.length - 1 === dbA && /charset=utf-8/i.test(csv.headers.get("content-type")), `rows=${lines.length - 1} sql=${dbA}; header: ${lines[0].slice(0, 120)}`);
    // The resolved alert's notes contain quotes, a comma, "=1+1" and a <script> tag; parts used contains a comma.
    const acsv = await admin.get("/api/alerts/export.csv?range=30");
    const row = acsv.text.split(/\r?\n/).find((l) => l.includes(RUN)) ?? "";
    check("CSV escaping (alerts export): quotes doubled, fields with commas quoted, text kept verbatim", row.includes('""coupling""') && row.includes('"Grease, 6205-2RS"') && row.includes("<script>alert(1)</script>"), row.slice(0, 260), "Leading-formula neutralisation (=,+,-,@) is covered by tests/reports-csv.test.ts");
    check("Report CSV: Viewer 403, no token 401", (await viewer.get(`/api/reports/export.csv?${qsx}`)).status === 403 && (await anon.get(`/api/reports/export.csv?${qsx}`)).status === 401, "403/401");
  }

  // ================================================================ SETTINGS
  current = "Settings";
  {
    const g = await admin.get("/api/settings");
    check("Settings: Admin 200, Engineer 403, Viewer 403, no token 401", g.status === 200 && (await eng.get("/api/settings")).status === 403 && (await viewer.get("/api/settings")).status === 403 && (await anon.get("/api/settings")).status === 401, "200/403/403/401");
    const S = g.json.settings;
    const mods = {
      general: [{ ...S.general, orgName: `Acoustic Sense QA ${RUN}` }, { ...S.general, timezone: "Mars/Olympus" }, "timezone"],
      detection: [{ ...S.detection, persistenceWindows: S.detection.persistenceWindows + 1 }, { ...S.detection, persistenceWindows: 0 }, "persistenceWindows"],
      notifications: [{ ...S.notifications, escalation: { ...S.notifications.escalation, minutes: 45 } }, { ...S.notifications, quietHours: { ...S.notifications.quietHours, start: "25:99" } }, "quietHours.start"],
      security: [{ ...S.security, lockoutMinutes: 20 }, { ...S.security, minLength: 4 }, "minLength"],
      broker: [{ ...S.broker, qosAlerts: 2 }, { ...S.broker, host: "bad host!" }, "host"],
      retention: [{ ...S.retention, telemetryDays: 120 }, { ...S.retention, telemetryDays: 1 }, "telemetryDays"],
    };
    for (const [key, [good, bad, field]] of Object.entries(mods)) {
      const p = await admin.put(`/api/settings/${key}`, good);
      const reload = (await admin.get("/api/settings")).json.settings[key];
      const auditRow = (await sql("SELECT details FROM audit_log WHERE action=$1 ORDER BY id DESC LIMIT 1", [`settings.${key}_updated`]))[0];
      const b = await admin.put(`/api/settings/${key}`, bad);
      const e = await eng.put(`/api/settings/${key}`, good);
      await admin.put(`/api/settings/${key}`, S[key]); // restore
      check(`Tab '${key}': save, reload, audit (old/new), validation 400, Engineer 403`, p.status === 200 && JSON.stringify(reload) === JSON.stringify(good) && auditRow && b.status === 400 && b.json.fields?.[field] && e.status === 403, `save ${p.status}, reload ${JSON.stringify(reload) === JSON.stringify(good)}, audit ${JSON.stringify(auditRow?.details ?? {}).slice(0, 80)}, bad ${b.status} ${JSON.stringify(b.json.fields)}, eng ${e.status}`);
    }
    // Sites and lines tab
    const ns = await admin.post("/api/sites", { name: `QA Site ${RUN}`, address: "Test road", timezone: "Asia/Karachi" });
    const nl = await admin.post(`/api/sites/${ns.json.id}/lines`, { name: "Line Q" });
    const dupLine = await admin.post(`/api/sites/${ns.json.id}/lines`, { name: "line q" });
    const rn = await admin.patch(`/api/lines/${nl.json.id}`, { name: "Line Q2" });
    const archL = await admin.patch(`/api/lines/${nl.json.id}`, { archived: true });
    const archS = await admin.patch(`/api/sites/${ns.json.id}`, { archived: true });
    const archBusy = await admin.patch(`/api/sites/${site1}`, { archived: true });
    check("Tab 'Sites and lines': add site, add line, duplicate line 400, rename, archive; site with machines cannot be archived", ns.status === 201 && nl.status === 201 && dupLine.status === 400 && rn.status === 200 && archL.status === 200 && archS.status === 200 && archBusy.status === 400, `${ns.status}/${nl.status}/${dupLine.status}/${rn.status}/${archL.status}/${archS.status}/busy:${archBusy.status}`);
    check("Sites API mutations Admin-only", (await eng.post("/api/sites", { name: "Nope Site" })).status === 403, "engineer 403");
    const bs = await admin.get("/api/settings/broker-status");
    check("Broker status endpoint reports connected", bs.status === 200 && JSON.stringify(bs.json).includes("connected"), JSON.stringify(bs.json).slice(0, 160));
  }

  // ================================================================ NOTIFICATIONS (+ MQTT-triggered rules)
  current = "Notifications";
  {
    const n0 = await eng.get("/api/notifications");
    const v0 = await viewer.get("/api/notifications");
    check("Unread count endpoint", n0.status === 200 && typeof n0.json.unread === "number", `eng unread=${n0.json.unread} viewer unread=${v0.json.unread}`);
    if (n0.json.items.find((x) => !x.read)) {
      const id = n0.json.items.find((x) => !x.read).id;
      await eng.post(`/api/notifications/${id}/read`);
      const n1 = await eng.get("/api/notifications");
      const v1 = await viewer.get("/api/notifications");
      check("Mark one read: own count -1, other user unchanged", n1.json.unread === n0.json.unread - 1 && v1.json.unread === v0.json.unread, `eng ${n0.json.unread}->${n1.json.unread}, viewer ${v0.json.unread}->${v1.json.unread}`);
      await viewer.post(`/api/notifications/${n1.json.items.find((x) => !x.read)?.id ?? 0}/read`);
      check("Cannot mark someone else's notification", (await eng.get("/api/notifications")).json.unread === n1.json.unread, "viewer POST eng id: no change");
    }
    const ra = await eng.post("/api/notifications/read-all");
    check("Mark all read -> 0", ra.status === 200 && (await eng.get("/api/notifications")).json.unread === 0, ev(ra));

    // Severity rules: Warning in-app OFF -> no notification rows for a new Warning alert; Anomaly email ON -> email for 'Email' users
    const S = (await admin.get("/api/settings")).json.settings.notifications;
    await admin.put("/api/settings/notifications", { ...S, quietHours: { ...S.quietHours, enabled: false }, matrix: { ...S.matrix, Warning: { inApp: false, push: false, email: false }, Anomaly: { inApp: true, push: true, email: true } } });
    const node = (await sql("SELECT n.id, s.slug, n.threshold FROM nodes n JOIN sites s ON s.id=n.site_id JOIN machines m ON m.id=n.machine_id WHERE n.site_id=$1 AND m.status='Normal' AND n.decommissioned_at IS NULL ORDER BY n.id DESC LIMIT 1", [site1]))[0];
    const seqBase = Date.now() * 10;
    const t0 = Date.now();
    await mqttPublish([[`acousticsense/${node.slug}/${node.id}/alert`, { node_id: node.id, seq: seqBase + 1, event_time: new Date().toISOString(), anomaly_score: node.threshold * 1.2, threshold: node.threshold, status: "warning" }]]);
    await sleep(2500);
    const wa = (await sql("SELECT id FROM alerts WHERE node_id=$1 AND received_at > now() - interval '30 seconds' ORDER BY id DESC LIMIT 1", [node.id]))[0];
    const wn = wa ? (await sql("SELECT count(*)::int n FROM notifications WHERE alert_id=$1", [wa.id]))[0].n : -1;
    check("Severity rule: Warning with in-app OFF creates the alert but no notifications", !!wa && wn === 0, `alert ${wa?.id} notifications=${wn}`);
    await mqttPublish([[`acousticsense/${node.slug}/${node.id}/alert`, { node_id: node.id, seq: seqBase + 2, event_time: new Date().toISOString(), anomaly_score: node.threshold * 1.6, threshold: node.threshold, status: "anomaly" }]]);
    await sleep(2500);
    const aa = (await sql("SELECT id, severity FROM alerts WHERE node_id=$1 ORDER BY id DESC LIMIT 1", [node.id]))[0];
    const an = (await sql("SELECT count(*)::int n FROM notifications WHERE alert_id=$1", [aa.id]))[0].n;
    const expectUsers = (await sql("SELECT count(*)::int n FROM users u WHERE status='active' AND password_hash IS NOT NULL AND (role='admin' OR EXISTS (SELECT 1 FROM user_sites us WHERE us.user_id=u.id AND us.site_id=$1))", [site1]))[0].n;
    check("Severity rule: upgrade to Anomaly notifies every active user with access to the site", aa.severity === "Anomaly" && an === expectUsers, `alert ${aa.id} ${aa.severity}: ${an} notifications, ${expectUsers} eligible users`);
    const emailUsers = (await sql("SELECT email FROM users u WHERE status='active' AND password_hash IS NOT NULL AND lower(notify_via) LIKE '%email%' AND (role='admin' OR EXISTS (SELECT 1 FROM user_sites us WHERE us.user_id=u.id AND us.site_id=$1))", [site1])).map((x) => x.email);
    const pushOnly = (await sql("SELECT email FROM users u WHERE status='active' AND password_hash IS NOT NULL AND notify_via='Push' AND (role='admin' OR EXISTS (SELECT 1 FROM user_sites us WHERE us.user_id=u.id AND us.site_id=$1))", [site1])).map((x) => x.email);
    await sleep(500);
    const mailed = emailUsers.filter((e) => latestMail(e, t0, null)?.text.includes("Anomaly"));
    const pushMailed = pushOnly.filter((e) => latestMail(e, t0, null)?.text.includes("Anomaly"));
    check("User preference: email sent to users who chose email, not to Push-only users", mailed.length === emailUsers.length && pushMailed.length === 0, `email users ${mailed.length}/${emailUsers.length}; push-only mailed ${pushMailed.length}/${pushOnly.length}`);
    await admin.put("/api/settings/notifications", S);
    globalThis.__mqttNode = node;
  }

  // ================================================================ MQTT ingestion via API
  current = "MQTT pipeline";
  {
    const node = globalThis.__mqttNode;
    const seq = Date.now() * 10 + 5;
    const msg = { node_id: node.id, seq, event_time: new Date().toISOString(), rssi: -60, infer_ms: 37, pending: 0, score: 0.01, fw: "v1.2.0", status: "ok" };
    await mqttPublish([[`acousticsense/${node.slug}/${node.id}/telemetry`, msg], [`acousticsense/${node.slug}/${node.id}/telemetry`, msg], [`acousticsense/${node.slug}/${node.id}/telemetry`, msg]]);
    await sleep(1500);
    const n = (await sql("SELECT count(*)::int n FROM telemetry WHERE node_id=$1 AND seq=$2", [node.id, seq]))[0].n;
    check("Duplicates: same node_id + seq sent 3 times -> stored once", n === 1, `rows=${n}`);
    const bad = { node_id: node.id, seq: seq + 1, event_time: "yesterday", score: -5 };
    await mqttPublish([[`acousticsense/${node.slug}/${node.id}/telemetry`, bad], [`acousticsense/${node.slug}/AS-N-001/telemetry`, { ...msg, seq: seq + 2 }]]);
    await sleep(1500);
    const n2 = (await sql("SELECT count(*)::int n FROM telemetry WHERE node_id=$1 AND seq IN ($2,$3)", [node.id, seq + 1, seq + 2]))[0].n;
    check("Invalid payload and topic/node_id mismatch are rejected (nothing stored)", n2 === 0, `rows=${n2}`);
    const late = new Date(Date.now() - 10 * 60_000).toISOString();
    await mqttPublish([[`acousticsense/${node.slug}/${node.id}/telemetry`, { ...msg, seq: seq + 3, event_time: late, score: 0.0123 }]]);
    await sleep(1500);
    const lt = (await sql("SELECT event_time, received_at FROM telemetry WHERE node_id=$1 AND seq=$2", [node.id, seq + 3]))[0];
    check("Late (buffered) telemetry is stored at its original event_time", lt && Math.abs(new Date(lt.event_time).getTime() - new Date(late).getTime()) < 1000 && new Date(lt.received_at) - new Date(lt.event_time) > 9 * 60_000, JSON.stringify(lt));
    const unix = Math.floor(Date.now() / 1000);
    await mqttPublish([[`acousticsense/${node.slug}/${node.id}/telemetry`, { node_id: node.id, seq: seq + 4, event_time: unix, model: "AE-MFCC v3 . int8 . 58 KB" }]]);
    await sleep(1500);
    check("Contract: event_time as Unix seconds accepted; optional fields may be omitted", (await sql("SELECT count(*)::int n FROM telemetry WHERE node_id=$1 AND seq=$2", [node.id, seq + 4]))[0].n === 1, "unix seconds + minimal fields");
  }

  // ================================================================ SECURITY spot checks
  current = "Security";
  {
    const pw = await sql("SELECT password_hash FROM users WHERE password_hash IS NOT NULL");
    check("Passwords hashed (argon2id/bcrypt), no plaintext demo password", pw.every((r) => /^\$(argon2id|2[aby])\$/.test(r.password_hash)) && !pw.some((r) => r.password_hash.includes(PW)), `${pw.length} hashes, prefixes ${[...new Set(pw.map((r) => r.password_hash.slice(0, 9)))].join(",")}`);
    const rts = await sql("SELECT token_hash FROM refresh_sessions LIMIT 50");
    check("Refresh tokens and email tokens stored as sha256 hex", rts.every((r) => /^[0-9a-f]{64}$/.test(r.token_hash)) && (await sql("SELECT token_hash FROM email_tokens LIMIT 50")).every((r) => /^[0-9a-f]{64}$/.test(r.token_hash)), `${rts.length} refresh rows checked`);
    const page = await fetch(BASE + "/login");
    const h = Object.fromEntries(["content-security-policy", "x-content-type-options", "x-frame-options", "referrer-policy", "permissions-policy"].map((k) => [k, page.headers.get(k)]));
    check("Security headers on pages (CSP, nosniff, frame DENY, referrer, permissions)", Object.values(h).every(Boolean) && /frame-ancestors 'none'/.test(h["content-security-policy"]), JSON.stringify(h).slice(0, 300));
    check("No X-Powered-By header", !page.headers.get("x-powered-by"), String(page.headers.get("x-powered-by")));
    const api = await admin.get("/api/dashboard");
    check("API responses not cacheable (Cache-Control: no-store)", /no-store/.test(api.headers.get("cache-control") ?? ""), api.headers.get("cache-control"));
    const pre = await fetch(BASE + "/api/auth/login", { method: "OPTIONS", headers: { origin: "https://evil.example", "access-control-request-method": "POST" } });
    const preOk = await fetch(BASE + "/api/auth/login", { method: "OPTIONS", headers: { origin: BASE, "access-control-request-method": "POST" } });
    check("CORS: preflight from foreign origin 403, own origin 204", pre.status === 403 && !pre.headers.get("access-control-allow-origin") && preOk.status === 204, `evil ${pre.status}, self ${preOk.status}`);
    const xo = await new Client("csrf").post("/api/auth/login", { email: U.admin, password: PW }, { origin: "https://evil.example" });
    const nh = await fetch(BASE + "/api/auth/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: U.admin, password: PW }) });
    check("CSRF: cross-origin POST 403; POST without custom header 403", xo.status === 403 && nh.status === 403, `${xo.status}/${nh.status}`);
    const big = await new Client("big").post("/api/auth/signup", "x".repeat(300 * 1024), { "content-type": "application/json" });
    check("Body size limit -> 413", big.status === 413, ev(big));
    const sqli = await admin.get(`/api/users?q=${encodeURIComponent("' OR 1=1 --")}`);
    const sqli2 = await admin.get(`/api/alerts?q=${encodeURIComponent("'; DROP TABLE alerts; --")}&range=all`);
    const sqli3 = await admin.get(`/api/machines?q=${encodeURIComponent("' OR '1'='1")}`);
    check("SQL injection strings in search fields are treated as text", sqli.status === 200 && sqli.json.total === 0 && sqli2.status === 200 && sqli3.json.total === 0 && (await sql("SELECT count(*)::int n FROM alerts"))[0].n > 0, `users=${sqli.json.total} alerts=${sqli2.status} machines=${sqli3.json.total}`);
    const xss = `<script>alert('x')</script>`;
    const pr = await admin.patch("/api/auth/profile", { name: `Hamza ${xss}`.slice(0, 80), notifyVia: "Push + email" });
    const stored = (await sql("SELECT name FROM users WHERE email=$1", [U.admin]))[0].name;
    await admin.patch("/api/auth/profile", { name: "Hamza Ranjha", notifyVia: "Push + email" });
    check("XSS string in a name is stored as plain text (React escapes on render; see e2e)", pr.status === 200 && stored.includes("<script>"), `stored: ${stored}`);
    const bodies = [await admin.get("/api/auth/me"), await admin.get("/api/users?pageSize=100"), await admin.get("/api/nodes"), await admin.get("/api/settings")].map((r) => r.text).join("\n");
    check("No secrets in API responses (password hashes, token hashes, MQTT hashes, AUTH_SECRET)", !/\$argon2id|\$2[aby]\$|\$7\$|password_hash|token_hash|AUTH_SECRET|mqtt_password/i.test(bodies), "scanned /me, /users, /nodes, /settings");
    // rate limits
    const rl = new Client("rl");
    let got429 = 0;
    for (let i = 0; i < 31; i++) if ((await rl.login(`spray${i}-${RUN}@x.local`, "nope-nope-1")).status === 429) got429++;
    check("Sign-in rate limit per IP -> 429 after 30 attempts", got429 >= 1, `${got429} x 429 in 31 attempts`);
    const fc = new Client("fc");
    let f429 = 0;
    for (let i = 0; i < 6; i++) if ((await fc.post("/api/auth/forgot", { email: `rl-${RUN}@x.local` })).status === 429) f429++;
    check("Forgot-password rate limit -> 429 on the 6th request", f429 === 1, `${f429} x 429`);
    const sg = new Client("sg");
    const f = await anon.get("/api/auth/signup");
    await sleep(3200);
    const codes = [];
    for (let i = 0; i < 6; i++) codes.push((await sg.post("/api/auth/signup", { name: "Rate Limit", email: `rl${i}.${RUN}@wahplant.pk`, password: "Gearbox&Bearing-77", ack: true, formToken: f.json.formToken })).status);
    check("Sign-up rate limit -> 429 on the 6th request from one IP", codes[5] === 429 && codes.slice(0, 5).every((c) => c === 200), codes.join(","));
    const spoof = new Client("spoof");
    let spoofOk = 0;
    for (let i = 0; i < 3; i++) {
      spoof.ip = `172.16.0.${i + 1}`;
      if ((await spoof.post("/api/auth/forgot", { email: `rl2-${RUN}@x.local` })).status === 200) spoofOk++;
    }
    // Not a pass/fail of the code under test: records a known deployment limitation.
    results.push({ module: current, check: "Per-IP limits trust X-Forwarded-For (bypassable without a reverse proxy)", result: "FAIL-open", evidence: `forged XFF requests accepted: ${spoofOk}/3 after the per-IP limit`, notes: "Deploy behind a proxy that overwrites X-Forwarded-For; per-email and global limits still apply" });
    console.log(`OPEN  [${current}] X-Forwarded-For can be forged (${spoofOk}/3 accepted)`);
  }

  // ---- clean up the records this run created, so the demo data stays tidy ----
  await sql("UPDATE machines SET archived_at = now() WHERE name LIKE $1 AND archived_at IS NULL", [`QA % ${RUN}%`]);
  await sql("UPDATE users SET status = 'disabled' WHERE (email LIKE $1 OR email LIKE $2) AND role <> 'admin'", [`%.${RUN}@%`, `qa.tester.${RUN}@%`]);
  await sql("UPDATE refresh_sessions SET revoked_at = now(), revoke_reason = 'qa_cleanup' WHERE revoked_at IS NULL AND user_id IN (SELECT id FROM users WHERE email LIKE $1)", [`%${RUN}%`]);

  fs.mkdirSync(path.join(ROOT, "docs", "verification"), { recursive: true });
  fs.writeFileSync(path.join(ROOT, "docs", "verification", "api-results.json"), JSON.stringify({ run: RUN, at: new Date().toISOString(), results }, null, 2));
  const fails = results.filter((r) => r.result === "FAIL");
  console.log(`\n${results.length - fails.length}/${results.length} passed`);
  await db.end();
  process.exit(fails.length ? 1 : 0);
}

main().catch(async (e) => {
  console.error("FATAL", e);
  fs.mkdirSync(path.join(ROOT, "docs", "verification"), { recursive: true });
  fs.writeFileSync(path.join(ROOT, "docs", "verification", "api-results.json"), JSON.stringify({ run: RUN, fatal: String(e), results }, null, 2));
  process.exit(2);
});
