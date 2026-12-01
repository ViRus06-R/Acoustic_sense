/**
 * Phase B static checks: type-check, lint, unit/integration tests, production build.
 *   node tests/verify/static-verify.mjs     (run from D:\acoustic_sense with a capital drive letter on Windows)
 * Writes docs/verification/static-results.json.
 */
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const run = (cmd) => {
  const t0 = Date.now();
  const r = spawnSync(cmd, { shell: true, encoding: "utf8", maxBuffer: 64 * 1024 * 1024, env: { ...process.env, FORCE_COLOR: "0" } });
  return { code: r.status, out: (r.stdout ?? "") + (r.stderr ?? ""), sec: Math.round((Date.now() - t0) / 1000) };
};
const results = [];
const add = (check, ok, evidence, notes = "") => {
  results.push({ module: "Static checks", check, result: ok ? "PASS" : "FAIL", evidence, notes });
  console.log(`${ok ? "PASS" : "FAIL"}  ${check}: ${evidence}`);
};

let r = run("npx tsc --noEmit -p .");
add("Type-check (tsc --noEmit, strict)", r.code === 0, `exit ${r.code}, ${(r.out.match(/error TS/g) ?? []).length} errors, ${r.sec} s`);
r = run("npx eslint .");
add("Lint (eslint, next config)", r.code === 0, `exit ${r.code}; ${(/(\d+) problems?/.exec(r.out) ?? ["0 problems"])[0]}, ${r.sec} s`);
r = run("npx vitest run");
const tests = /Tests\s+(.+)/.exec(r.out)?.[1]?.trim() ?? "?";
const files = /Test Files\s+(.+)/.exec(r.out)?.[1]?.trim() ?? "?";
add("Unit + integration tests (vitest)", r.code === 0, `exit ${r.code}; files: ${files}; tests: ${tests}; ${r.sec} s`);
r = run("npx next build");
const routes = (r.out.match(/^[├└┌]/gm) ?? []).length;
const unhandled = (r.out.match(/\[api\] unhandled/g) ?? []).length;
const nonDynamicApi = r.out.split(/\r?\n/).filter((l) => /^[├└┌]/.test(l) && l.includes("/api/") && !l.includes("ƒ")).length;
add("Production build (next build; frontend and backend are one Next.js app)", r.code === 0 && unhandled === 0, `exit ${r.code}; ${routes} routes; ${unhandled} '[api] unhandled' log lines; ${nonDynamicApi} API routes not dynamic; ${r.sec} s`, "There is no separate backend build: route handlers are compiled by the same next build");

fs.mkdirSync(path.join(process.cwd(), "docs", "verification"), { recursive: true });
fs.writeFileSync(path.join(process.cwd(), "docs", "verification", "static-results.json"), JSON.stringify({ at: new Date().toISOString(), results }, null, 2));
