
## 4. How to re-run everything

```bash
# with db, broker, dev running (and the simulator, for the browser tests)
node tests/verify/static-verify.mjs     # type-check, lint, 88 tests, production build
npm run verify:api                      # 164 API checks + 1 recorded limitation
npm run verify:pipeline                 # stop the simulator first; about 9 minutes
npm run test:e2e                        # 36 Playwright tests, 94 screenshots
PERF_BASE=http://localhost:3100 node tests/verify/perf-verify.mjs   # against `next start -p 3100`
node tests/verify/make-report.mjs       # rebuilds docs/verification/check-table.md
```

The suites change demo data (they resolve alerts, create and disable test users, register and decommission a node). Run `npm run seed -- --reset` afterwards.

## 5. Bugs found and fixed

| # | Bug | Root cause | Fix | Files |
|---|---|---|---|---|
| 1 | `next build` logged 32 false "unhandled" API errors; the route wrapper turned Next.js's internal "bail out of prerendering" signal into a logged 500 | `errorResponse` in the shared route wrapper caught every error, including Next.js control-flow errors that must be re-thrown | `unstable_rethrow(e)` at the top of `errorResponse` (documented Next.js API) | `lib/server/http.ts` |
| 2 | With Self-registration **Off**, `/signup` showed the 404 page but with HTTP status 200 | The page calls `notFound()` after the auth layout's Suspense boundary started streaming, so the status was already sent (documented Next.js behaviour) | `proxy.ts` checks the setting for `/signup*` and rewrites to the not-found page with status 404 before rendering; the auth test now awaits the async proxy | `proxy.ts`, `tests/auth.test.ts` |
| 3 | Nodes and Users pages could be scrolled sideways at 1024 px and 768 px | Absolutely positioned `sr-only` labels inside table cells had `<body>` as containing block, so they escaped the table's `overflow-x-auto` scroller and widened the page | `relative` on the table scroll wrapper | `components/ui/data.tsx` |
| 4 | Keyboard focus could leave an open dialog | The focus trap only wrapped from the last to the first element; if focus was still on the page behind (Tab pressed before autofocus ran), Tab moved on outside | On Tab, if focus is outside the dialog, move it to the first (or last) element | `components/ui/overlay.tsx` |
| 5 | Machine health report and its CSV took about 7 s for 30 days | No planner statistics (PGlite has no autovacuum daemon) -> the planner estimated 1 row and re-ran the window function over all telemetry once per machine | Seed runs `ANALYZE`; the report query aggregates per node in a materialised CTE before joining machines, so it stays fast even with stale statistics | `lib/server/reports.ts`, `scripts/seed.ts` |
| 6 | README said Node.js 20+ | Password hashing uses `crypto.argon2` (Node >= 24.7) | README "Start everything" + `engines` field | `README.md`, `package.json` |

Test-tooling problems found and corrected along the way (not app bugs, listed for transparency): `fetch().text()` strips a UTF-8 BOM so the first CSV check falsely failed (now reads raw bytes); the Downtime report has no Notes column so CSV escaping is checked on the alerts export; chart buckets are labelled by their start time so the outage-overlap check now tests overlap; the session-expiry test now follows the `next` parameter; per-run forwarded IPs keep back-to-back runs from hitting the (correct) rate limits; the API run now archives the test records it creates.

### Every file changed in this verification

App and docs: `lib/server/http.ts`, `proxy.ts`, `components/ui/data.tsx`, `components/ui/overlay.tsx`, `lib/server/reports.ts`, `scripts/seed.ts`, `README.md`, `package.json` (engines, scripts, `@playwright/test` dev dependency), `package-lock.json`, `eslint.config.mjs` (ignore the local `.qa/` folder), `.gitignore` (`/.qa/`), `tests/auth.test.ts`.
Added: `playwright.config.ts`, `tests/e2e/*.spec.ts` + `helpers.ts`, `tests/verify/{api-verify,pipeline-verify,perf-verify,static-verify,make-report}.mjs`, `docs/verification/` (results JSON, screenshots, this report's parts), `VERIFICATION_REPORT.md`.

## 6. Blocked and open items

| Item | Status | What you need to do |
|---|---|---|
| Rate limits trust `X-Forwarded-For` (a client without a proxy can forge it and get a fresh per-IP budget) | FAIL-open | Production only: run behind a reverse proxy (nginx, Caddy) that overwrites `X-Forwarded-For`. Per-email lockout, per-email limits and the global sign-up limit still apply. Not a demo risk |
| Real Mosquitto (password file, ACL, TLS) | BLOCKED | Install Mosquitto, `npm run broker:sync-users`, follow `docs/broker.md`, then re-run `npm run verify:pipeline` |
| Standalone PostgreSQL server | BLOCKED | Install PostgreSQL 16+, set `DATABASE_URL`, run `npm run seed -- --reset` and the suites |
| docker-compose | BLOCKED | Not part of this project; nothing to do unless you want containers |

## 7. Top 5 remaining risks for the demo

1. **Demo state drifts.** Test runs and rehearsals resolve alerts and add users; without the simulator every node turns Offline after 120 s. Run `npm run seed -- --reset` and start `npm run simulate` straight away, 2 minutes before you present.
2. **In-memory counters.** Rate limits and lockout counters for unknown emails live in the dev server's memory: everyone on one machine is one "IP", so more than 30 sign-in attempts in 15 minutes from the presenting laptop gets "Too many sign-in attempts". Restart `npm run dev` before the demo; avoid repeated wrong-password demos.
3. **Stand-in infrastructure.** The demo runs on PGlite and Aedes. Behaviour matches the documented contract, but Mosquitto ACL/TLS and a real PostgreSQL server were not tested here (section 6). Say so if asked, and point to `docs/broker.md`.
4. **Development-mode first loads.** `npm run dev` compiles each page on its first visit (about 0.5 to 2 s). Click through every page once before presenting; production (`next build && next start`) loads the dashboard in 0.46 s.
5. **Machine status vs. a single alert message.** Machine status follows the shared severity rule over recent telemetry scores, so a single alert message without matching telemetry shows up as an alert but does not by itself turn the machine red. The simulator always sends both, so the demo is unaffected; real firmware must send telemetry with `score` (documented in `docs/mqtt-contract.md`).
