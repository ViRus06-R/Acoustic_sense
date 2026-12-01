/**
 * Builds the check table of VERIFICATION_REPORT.md from the machine-readable results:
 *   docs/verification/{static-results,api-results,pipeline-results,e2e-results,perf-results}.json
 *   node tests/verify/make-report.mjs > docs/verification/check-table.md
 */
import fs from "node:fs";
import path from "node:path";

const V = path.join(process.cwd(), "docs", "verification");
const read = (f) => (fs.existsSync(path.join(V, f)) ? JSON.parse(fs.readFileSync(path.join(V, f), "utf8")) : null);
const esc = (s) => String(s ?? "").replace(/\|/g, "\\|").replace(/\r?\n/g, " ").slice(0, 300);
const rows = [];
const add = (module, check, result, evidence, notes = "") => rows.push({ module, check, result, evidence, notes });

for (const r of read("static-results.json")?.results ?? []) add(r.module, r.check, r.result, r.evidence, r.notes);
for (const r of read("api-results.json")?.results ?? []) add(`API: ${r.module}`, r.check, r.result, r.evidence, r.notes);
for (const r of read("pipeline-results.json")?.results ?? []) add(`Pipeline: ${r.module}`, r.check, r.result, r.evidence, r.notes);

const e2e = read("e2e-results.json");
const walk = (suite, trail) => {
  for (const s of suite.suites ?? []) walk(s, [...trail, s.title]);
  for (const spec of suite.specs ?? []) {
    for (const t of spec.tests ?? []) {
      const res = t.results?.[t.results.length - 1];
      const st = res?.status === "passed" ? "PASS" : res?.status === "skipped" ? "BLOCKED" : "FAIL";
      const file = trail[0] ?? "";
      add(`E2E: ${file.replace(/^\d+-/, "").replace(/\.spec\.ts$/, "")}`, [...trail.slice(1), spec.title].filter(Boolean).join(" > "), st, `Playwright ${file}:${spec.line} ${res?.status ?? "?"} in ${Math.round((res?.duration ?? 0) / 100) / 10} s`, res?.errors?.[0]?.message ? esc(res.errors[0].message.split("\n")[0]) : "");
    }
  }
};
if (e2e) for (const s of e2e.suites ?? []) walk(s, [s.title]);

const perf = read("perf-results.json");
if (perf) {
  add("Performance", "Dashboard load in Chrome (KPIs + fleet chart visible), production build", perf.dashboard.medianMs < 2000 ? "PASS" : "FAIL", `median ${perf.dashboard.medianMs} ms (runs ${perf.dashboard.runsMs.join(", ")} ms)`, "target < 2000 ms");
  const slow = [...perf.api].sort((a, b) => b.medianMs - a.medianMs);
  for (const a of slow) add("Performance", `API ${a.endpoint}`, a.status < 400 && a.medianMs < 1000 ? "PASS" : "FAIL", `median ${a.medianMs} ms, max ${a.maxMs} ms, HTTP ${a.status}`, "target < 1000 ms");
}

const counts = rows.reduce((m, r) => ((m[r.result] = (m[r.result] ?? 0) + 1), m), {});
let out = `| Module | Check | Result | Evidence | Notes |\n|---|---|---|---|---|\n`;
let last = "";
for (const r of rows) {
  out += `| ${r.module === last ? "" : `**${esc(r.module)}**`} | ${esc(r.check)} | ${r.result} | ${esc(r.evidence)} | ${esc(r.notes)} |\n`;
  last = r.module;
}
fs.writeFileSync(path.join(V, "check-table.md"), out);
fs.writeFileSync(path.join(V, "check-counts.json"), JSON.stringify(counts, null, 2));
console.log(JSON.stringify(counts));
