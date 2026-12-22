/**
 * Phase D: MQTT pipeline with the real Python simulator (scenarios, heartbeat timeout, offline sync,
 * duplicates). Requires db, broker and dev server running, and NO other simulator running.
 *   node tests/verify/pipeline-verify.mjs
 * Writes docs/verification/pipeline-results.json. Takes about 9 minutes.
 */
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import pg from "pg";

const BASE = "http://localhost:3000";
const ROOT = process.cwd();
const results = [];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const db = new pg.Client(process.env.DATABASE_URL ?? "postgres://postgres:postgres@127.0.0.1:5432/postgres");
const sql = async (s, p = []) => (await db.query(s, p)).rows;
function check(module, name, ok, evidence, notes = "") {
  results.push({ module, check: name, result: ok ? "PASS" : "FAIL", evidence: String(evidence).slice(0, 500), notes });
  console.log(`${ok ? "PASS" : "FAIL"}  [${module}] ${name}  -- ${String(evidence).slice(0, 220)}`);
}

let cookie = "";
async function api(method, url, body) {
  const r = await fetch(BASE + url, { method, headers: { "x-requested-with": "acoustic-sense", "content-type": "application/json", cookie, "x-forwarded-for": "10.250.0.1" }, body: body ? JSON.stringify(body) : undefined });
  return { status: r.status, json: await r.json().catch(() => ({})) };
}

function startSim(args) {
  const p = spawn("python", ["scripts/simulator.py", ...args], { cwd: ROOT, env: { ...process.env, PYTHONUNBUFFERED: "1" } });
  p.log = "";
  p.stdout.on("data", (d) => (p.log += d));
  p.stderr.on("data", (d) => (p.log += d));
  return p;
}
async function stopSim(p) {
  if (p.exitCode !== null) return;
  p.kill();
  await new Promise((r) => p.once("exit", r));
}
async function waitFor(fn, timeoutMs, everyMs = 2000) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    const v = await fn();
    if (v) return { v, ms: Date.now() - t0 };
    await sleep(everyMs);
  }
  return { v: null, ms: Date.now() - t0 };
}
const machineStatus = async (nodeId) => (await sql("SELECT m.status FROM machines m JOIN nodes n ON n.machine_id = m.id WHERE n.id = $1", [nodeId]))[0]?.status;

async function main() {
  await db.connect();
  const login = await fetch(BASE + "/api/auth/login", { method: "POST", headers: { "x-requested-with": "acoustic-sense", "content-type": "application/json", "x-forwarded-for": "10.250.0.1" }, body: JSON.stringify({ email: "hamza.ranjha@acousticsense.local", password: process.env.DEMO_PASSWORD }) });
  cookie = login.headers.getSetCookie().map((c) => c.split(";")[0]).join("; ");
  const det = (await api("GET", "/api/settings")).json.settings.detection;

  const ONLY_SYNC = process.env.ONLY === "sync"; // re-run only section 5
  if (!ONLY_SYNC) {
  // ---- 1. normal scenario --------------------------------------------------------------
  var t0 = new Date();
  var sim = startSim(["--scenario", "normal", "--speed", "5"]);
  await sleep(40_000);
  await stopSim(sim);
  const n1 = (await sql("SELECT count(DISTINCT node_id)::int n, count(*)::int msgs FROM telemetry WHERE received_at >= $1", [t0]))[0];
  const a1 = (await sql("SELECT count(*)::int n FROM alerts WHERE received_at >= $1 AND severity = 'Anomaly'", [t0]))[0].n;
  check("Simulator", "Scenario 'normal': all 24 nodes send telemetry, no Anomaly alerts raised", n1.n === 24 && a1 === 0, `${n1.n} nodes, ${n1.msgs} telemetry rows, ${a1} new anomaly alerts in 40 s`);
  const off019 = (await sql("SELECT count(*)::int n FROM alerts WHERE node_id='AS-N-019' AND severity='Offline' AND status <> 'Resolved'"))[0].n;
  check("Simulator", "A node that comes back online auto-resolves its Offline alert", off019 === 0, `open Offline alerts for AS-N-019: ${off019}`);

  // ---- 2. anomaly scenario --------------------------------------------------------------
  t0 = new Date();
  sim = startSim(["--scenario", "anomaly", "--speed", "5"]);
  const an = await waitFor(async () => (await machineStatus("AS-N-007")) === "Anomaly" && (await sql("SELECT id FROM alerts WHERE node_id='AS-N-007' AND severity='Anomaly' AND last_event_at >= $1", [t0]))[0], 120_000);
  await stopSim(sim);
  const tel7 = (await sql("SELECT count(*)::int n FROM telemetry WHERE node_id='AS-N-007' AND received_at >= $1", [t0]))[0].n;
  check("Simulator", "Scenario 'anomaly': P-101 (AS-N-007) ramps up -> telemetry + Anomaly alert stored, machine status Anomaly", !!an.v, `reached Anomaly after ${Math.round(an.ms / 1000)} s; ${tel7} telemetry rows; alert ${an.v?.id ?? "-"}`);

  // ---- 3. offline scenario + heartbeat timeout setting -----------------------------------
  var measures = [];
  for (const timeout of [30, 60]) {
    await api("PUT", "/api/settings/detection", { ...det, heartbeatTimeoutSec: timeout });
    sim = startSim(["--scenario", "normal"]); // bring AS-N-019 online first
    await waitFor(async () => (await machineStatus("AS-N-019")) !== "Offline", 60_000);
    await sleep(12_000);
    await stopSim(sim);
    sim = startSim(["--scenario", "offline"]); // AS-N-019 goes silent, others keep reporting
    const lastBeat = (await sql("SELECT last_heartbeat_at FROM nodes WHERE id='AS-N-019'"))[0].last_heartbeat_at;
    const r = await waitFor(async () => (await machineStatus("AS-N-019")) === "Offline", (timeout + 60) * 1000, 1000);
    const afterSec = Math.round((Date.now() - new Date(lastBeat).getTime()) / 1000);
    const others = (await sql("SELECT count(*)::int n FROM machines m JOIN nodes n ON n.machine_id = m.id WHERE n.id <> 'AS-N-019' AND m.status = 'Offline' AND m.archived_at IS NULL"))[0].n;
    await stopSim(sim);
    measures.push({ timeout, offlineAfterSec: r.v ? afterSec : null, othersOffline: others });
  }
  await api("PUT", "/api/settings/detection", det); // restore 120 s
  const [m30, m60] = measures;
  check("Simulator", "Scenario 'offline': the dropped node turns Offline, the others stay online", m30.offlineAfterSec !== null && m30.othersOffline === 0, JSON.stringify(m30));
  check("Settings", "Changing the heartbeat timeout changes when a node turns Offline (30 s vs 60 s)", m30.offlineAfterSec >= 30 && m30.offlineAfterSec <= 45 && m60.offlineAfterSec >= 60 && m60.offlineAfterSec <= 75, `timeout 30 s -> Offline after ${m30.offlineAfterSec} s; timeout 60 s -> after ${m60.offlineAfterSec} s (monitor ticks every 10 s)`);
  const kpi = (await api("GET", "/api/dashboard")).json.kpi;
  check("Dashboard", "KPI Offline count reflects the offline node", kpi.offline >= 1, JSON.stringify(kpi));

  // ---- 4. mixed scenario ----------------------------------------------------------------
  t0 = new Date();
  sim = startSim(["--scenario", "mixed", "--speed", "5"]);
  const mixed = await waitFor(async () => {
    const st = Object.fromEntries((await sql("SELECT n.id, m.status FROM nodes n JOIN machines m ON m.id = n.machine_id WHERE n.id IN ('AS-N-007','AS-N-003','AS-N-012')")).map((r) => [r.id, r.status]));
    return st["AS-N-007"] === "Anomaly" && st["AS-N-003"] !== "Normal" && st["AS-N-012"] !== "Normal" ? st : null;
  }, 150_000);
  await stopSim(sim);
  check("Simulator", "Scenario 'mixed': P-101 Anomaly, F-201 and G-402 Warning/Anomaly as designed", !!mixed.v, `${JSON.stringify(mixed.v)} after ${Math.round(mixed.ms / 1000)} s`);

  } // end of sections 1-4

  // ---- 5. offline log sync + duplicates --------------------------------------------------
  t0 = new Date();
  sim = startSim(["--scenario", "normal", "--offline-burst", "AS-N-017", "--burst-seconds", "45", "--duplicates"]);
  const synced = await waitFor(async () => (await sql("SELECT * FROM sync_history WHERE node_id='AS-N-017' AND received_at >= $1", [t0]))[0], 150_000);
  await sleep(8000);
  await stopSim(sim);
  const sync = synced.v;
  check("Offline sync", "Buffered events replayed after reconnect are recorded in the node's sync history", !!sync && sync.events_synced > 0, sync ? `events_synced=${sync.events_synced}, outage ${new Date(sync.outage_start).toISOString()} -> ${new Date(sync.outage_end).toISOString()}` : "no sync row");
  // Buffered rows were all received together after reconnect; each must keep its own measurement time
  // (about one heartbeat interval apart), not the time it arrived.
  const late = await sql("SELECT event_time, received_at FROM telemetry WHERE node_id='AS-N-017' AND received_at >= $1 AND received_at - event_time > interval '5 seconds' ORDER BY event_time", [t0]);
  const gaps = late.slice(1).map((r, i) => (new Date(r.event_time) - new Date(late[i].event_time)) / 1000);
  const distinctReceive = new Set(late.map((r) => Math.round(new Date(r.received_at).getTime() / 2000))).size;
  check("Offline sync", "Late telemetry keeps its original event_time (placed correctly on the chart timeline)", late.length >= 3 && gaps.every((g) => g >= 8 && g <= 12) && distinctReceive <= 2, `${late.length} buffered rows; event_time gaps ${gaps.map(Math.round).join(", ")} s; received together at ${late[0] ? new Date(late[0].received_at).toISOString() : "-"}`);
  const al = (await sql("SELECT id, delivered_via, windows, severity FROM alerts WHERE node_id='AS-N-017' AND last_event_at >= $1 ORDER BY id DESC", [t0]));
  check("Offline sync", "The alert raised during the outage is labelled 'Offline log sync' (one alert, not split)", al.length === 1 && al[0].delivered_via === "Offline log sync", JSON.stringify(al));
  const mid = (await sql("SELECT machine_id FROM nodes WHERE id='AS-N-017'"))[0].machine_id;
  const series = (await api("GET", `/api/machines/${mid}/series?range=1h`)).json;
  // 1 h range = 60 s buckets labelled by their start: a bucket covers [t, t + 60 s).
  const pts = (series.points ?? []).filter((p) => sync && new Date(p.t).getTime() + 60_000 > new Date(sync.outage_start).getTime() && new Date(p.t) <= new Date(sync.outage_end));
  check("Offline sync", "Machine chart series has points for the outage period (1 h range, 60 s buckets)", pts.length > 0, `${pts.length} bucket(s) overlapping ${sync ? new Date(sync.outage_start).toISOString() : "?"}..${sync ? new Date(sync.outage_end).toISOString() : "?"}: ${JSON.stringify(pts.slice(0, 3))}`);
  const events = (await api("GET", `/api/alerts?node=AS-N-017&range=1`)).json.items ?? [];
  check("Offline sync", "Events table (API) shows 'Offline log sync' in Delivered via", events.some((e) => e.deliveredVia === "Offline log sync"), JSON.stringify(events.slice(0, 2).map((e) => ({ code: e.code, deliveredVia: e.deliveredVia }))));
  const dupes = Number(/dupes?\D*(\d+)/i.exec(sim.log)?.[1] ?? NaN);
  const dup = (await sql("SELECT count(*)::int n FROM (SELECT node_id, seq FROM telemetry WHERE received_at >= $1 GROUP BY 1,2 HAVING count(*) > 1) x", [t0]))[0].n;
  const dupA = (await sql("SELECT count(*)::int n FROM (SELECT node_id, seq FROM alert_messages WHERE received_at >= $1 GROUP BY 1,2 HAVING count(*) > 1) x", [t0]))[0].n;
  check("MQTT pipeline", "Duplicates (--duplicates re-sends ~10% with the same seq) are stored once", dup === 0 && dupA === 0 && /dup/i.test(sim.log), `duplicate (node_id,seq) groups: telemetry ${dup}, alert messages ${dupA}; simulator: ${(/.*dup.*/i.exec(sim.log) ?? ["(no dup line)"])[0].trim()} ${isNaN(dupes) ? "" : ""}`);

  const outFile = path.join(ROOT, "docs", "verification", "pipeline-results.json");
  const prev = ONLY_SYNC && fs.existsSync(outFile) ? JSON.parse(fs.readFileSync(outFile, "utf8")) : null;
  const merged = prev ? [...prev.results.filter((r) => !results.some((x) => x.check === r.check)), ...results] : results;
  fs.writeFileSync(outFile, JSON.stringify({ at: new Date().toISOString(), measures: prev?.measures ?? measures, results: merged }, null, 2));
  console.log(`\n${results.filter((r) => r.result === "PASS").length}/${results.length} passed`);
  await db.end();
}
main().catch((e) => {
  console.error("FATAL", e);
  process.exit(2);
});
