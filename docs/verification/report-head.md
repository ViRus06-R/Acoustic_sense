# Acoustic Sense: verification report

Date: 1 December 2026. Commit under test: `5ca05d7` plus the fixes listed in section 5 (uncommitted working tree).
Everything below was run on this machine against the running app; every row links to evidence (command output, HTTP status/body, test name, or a screenshot in `docs/verification/screens/`).

## 1. Verdict

**Ready for the final-year demo, with conditions.** 247 of 251 checks pass, 6 bugs were found and fixed (each re-tested), 1 known limitation is open (rate limits trust `X-Forwarded-For`), and 3 items are blocked because Docker, Mosquitto and a PostgreSQL server are not installed here (the project's own stand-ins, Aedes and PGlite, were tested instead). Before the demo: `npm run seed -- --reset`, restart `npm run dev`, start `npm run simulate` immediately (see the risks in section 7).

| Result | Count |
|---|---|
| PASS | 241 |
| FAIL-fixed | 6 |
| FAIL-open | 1 |
| BLOCKED | 3 |
| **Total** | **251** |

## 2. Environment

| Item | Version |
|---|---|
| OS | Windows 11 Pro (10.0.26300) |
| Node.js / npm | 26.13.0 / 12.2.3 (the app needs Node >= 24.7: built-in argon2id) |
| Python / paho-mqtt | 3.13.14 / 2.2.0 |
| Next.js / React | 16.4.6 (App Router, Turbopack) / 19.3.0 |
| Database | PGlite 0.6.0 (PostgreSQL 17 in WASM) over the Postgres wire protocol, `pg` 8.23.1 |
| MQTT | Aedes 1.2.0 broker, `mqtt` 5.16.1 client |
| Tests | Vitest 4.1.12, Playwright 1.65.1 with Google Chrome 158 |

### Commands used to start everything

```bash
cp .env.example .env.local                 # demo values; git-ignored (.gitignore: .env*)
npm ci --dry-run                           # dependencies already in sync with package-lock.json
python -c "import paho.mqtt, playwright"   # simulator dependencies present
npm run db                                 # [db] PGlite Postgres listening on 127.0.0.1:5432
npm run broker                             # [broker] Aedes MQTT broker listening on :1883
npm run seed -- --reset                    # schema (idempotent migrations) + 30 days of history, 8.4 s
npm run dev                                # [mqtt] connected to 127.0.0.1:1883 ; GET /login 200
python scripts/simulator.py --scenario mixed
```

Health evidence: `GET /login` 200 (frontend), `GET /api/public/branding` 200 in 0.33 s (API + DB), dev log `[mqtt] connected to 127.0.0.1:1883` and `/api/settings/broker-status` reports `connected` (broker), 23 of 24 nodes online with the mixed scenario (AS-N-019 is silent by design).

### Phase A summary (project discovery)

1. Stack: one Next.js 16 app (React 19 pages + Route Handlers as the backend API) in TypeScript, Tailwind 4, TanStack Query, Recharts, Zod.
2. Not a separate React/Vite frontend + backend: `npm run build` builds both; there is no docker-compose or Dockerfile in the repo.
3. Database: PostgreSQL schema in `lib/server/schema.sql.ts`, applied idempotently at start-up and by the seed; local server = PGlite (`npm run db`).
4. MQTT: Aedes dev broker (`npm run broker`); Mosquitto + ACL/TLS setup documented in `docs/broker.md`; backend subscribes and relays to browsers over SSE.
5. Package scripts: dev, build, start, lint, typecheck, test, db, broker, broker:sync-users, seed, simulate, demo, create-admin, and (new) test:e2e, verify:api, verify:pipeline.
6. Env: `.env.example` (DATABASE_URL, DB_POOL_MAX, MQTT_USERNAME/PASSWORD, APP_URL, DEMO_PASSWORD, AUTH_SECRET); `.env*` git-ignored.
7. Seed (`scripts/seed.ts`): 2 sites, 6 lines, 24 machines, 24 nodes, 5 demo users, 30 days of telemetry (about 207 000 rows) and 131 alerts.
8. Simulator (`scripts/simulator.py`): scenarios normal / anomaly / offline / mixed, `--drop-node`, `--offline-burst`, `--duplicates`, `--speed`.
9. Existing tests: 88 Vitest unit + integration tests (5 files), integration tests on a private in-memory PGlite.
10. Docs: README (setup, demo script), `docs/mqtt-contract.md`, `docs/broker.md`, `DEMO-CREDENTIALS.md`.

Seeded data confirmed by SQL: 24 machines, 24 nodes, telemetry from 31 Oct to 30 Nov (30 days, 207 222 rows), 131 seeded alerts, users Admin (Hamza Ranjha), Maintenance Engineers (Faaiz Khan, Ayesha Tariq), Viewer (Usman Ali), Disabled (Bilal Ahmed). **2 sites, not 3**: the project specification (`Prompt.md`) defines exactly two (Wah Plant, Taxila Pumping Station), so this matches the design.

## 3. Check table

Rows from `npm test`, `node tests/verify/static-verify.mjs`, `npm run verify:api`, `npm run verify:pipeline`, `npm run test:e2e` and `tests/verify/perf-verify.mjs` are generated from their JSON results (`docs/verification/*.json`) by `tests/verify/make-report.mjs`. The first rows (Run, Bugs, Contract, Blocked) were recorded by hand from the evidence quoted.

| Module | Check | Result | Evidence | Notes |
|---|---|---|---|---|
| **Run (Phase A)** | Services start: database, broker, web app/API, simulator | PASS | db, broker, dev and simulator logs quoted in section 2 | One command each; `npm run demo` combines three |
|  | Health: frontend, API + DB, broker connection | PASS | `/login` 200; `/api/public/branding` 200; `[mqtt] connected`; broker-status `connected` |  |
|  | Seeded demo data present | PASS | SQL counts in section 2 | 2 sites by design (Prompt.md) |
|  | README start steps | FAIL-fixed | Before: README said "Node.js 20+", but `crypto.argon2` (used for every password) only exists from Node 24.7. After: README "Start everything" section + `package.json` `engines.node >=24.7.0` | See bug 6 |
| **Bugs (fixed, re-tested)** | Production build logged 32 false `[api] unhandled` errors | FAIL-fixed | Before: `next build` printed 32 lines `[api] unhandled Error: Route /api/... needs to bail out of prerendering`. After: 0 lines, all 92 routes built, every API route dynamic (ƒ), 88/88 tests pass | Bug 1 |
|  | `/signup` answered HTTP 200 when Self-registration is Off | FAIL-fixed | Before: `api 404, page 200` (404 UI streamed with status 200). After: `/signup` 404, `/signup/sent` 404 when Off; 200 again in Request mode (`.qa/modeoff.mjs` output) | Bug 2 |
|  | Nodes and Users pages scroll sideways at 1024 px and 768 px | FAIL-fixed | Before: document width 1025 px / 1137 px at a 768 px viewport (sr-only spans escaped the table scroller). After: `no horizontal overflow at 1024px` and `at 768px` pass for 8 pages | Bug 3 |
|  | Dialog focus could escape on the first Tab | FAIL-fixed | Before: `focus left the dialog after 1 Tab presses`. After: 25 Tab presses stay inside, Escape closes (e2e `modal is keyboard operable`) | Bug 4 |
|  | Machine health report took 6.8 s for 30 days | FAIL-fixed | Before: `POST /api/reports/preview (health)` median 6798 ms, CSV 6854 ms; EXPLAIN: `rows=1` estimate, window over 212 916 rows `loops=24`. After: 789 ms / 778 ms (production build) | Bug 5 |
| **MQTT contract (D6)** | `docs/mqtt-contract.md` matches what the backend accepts | PASS | Field-by-field comparison with the Zod schemas in `lib/server/ingest.ts`: same names, types, required/optional, `status` enum, ISO or Unix event_time; live checks in the API and pipeline rows below | Doc does not state upper bounds (score <= 1000, infer_ms <= 100000, rssi -127..0 is stated). Per-node topic ACL is only enforced by Mosquitto or `BROKER_ACL=1` |
| **Blocked** | Real Mosquitto broker (password file, ACL, TLS on 8883) | BLOCKED | `which mosquitto` -> not installed; no Docker | Tested with the project's Aedes dev broker instead (connect, QoS, broker failure + recovery). To unblock: install Mosquitto, `npm run broker:sync-users`, follow `docs/broker.md` |
|  | Standalone PostgreSQL server | BLOCKED | `which psql docker` -> not installed | PGlite is real PostgreSQL 17 compiled to WASM, so SQL behaviour matches; autovacuum and concurrency of a real server untested. To unblock: point `DATABASE_URL` at PostgreSQL 16+ and run the suites |
|  | docker-compose start-up | BLOCKED | No Docker on this machine and no compose file in the repo | Not part of this project's setup; README uses npm scripts |
