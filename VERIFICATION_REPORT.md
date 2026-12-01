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
| **Static checks** | Type-check (tsc --noEmit, strict) | PASS | exit 0, 0 errors, 5 s |  |
|  | Lint (eslint, next config) | PASS | exit 0; 0 problems, 14 s |  |
|  | Unit + integration tests (vitest) | PASS | exit 0; files: 5 passed (5); tests: 88 passed (88); 9 s |  |
|  | Production build (next build; frontend and backend are one Next.js app) | PASS | exit 0; 92 routes; 0 '[api] unhandled' log lines; 0 API routes not dynamic; 13 s | There is no separate backend build: route handlers are compiled by the same next build |
| **API: Auth** | Sign in (valid) returns 200 and sets access + refresh cookies | PASS | HTTP 200 {"ok":true} \|  Path=/; Expires=Tue, 01 Dec 2026 17:33:28 GMT; Max-Age=900; HttpOnly; SameSite=strict \|  Path=/api/auth; HttpOnly; SameSite=strict |  |
|  | Cookies are HttpOnly and SameSite=Strict; refresh cookie scoped to /api/auth | PASS |  Path=/; Expires=Tue, 01 Dec 2026 17:33:28 GMT; Max-Age=900; HttpOnly; SameSite=strict \|\|  Path=/api/auth; HttpOnly; SameSite=strict |  |
|  | Without Remember me the refresh cookie is a browser-session cookie | PASS |  Path=/api/auth; HttpOnly; SameSite=strict |  |
|  | Remember me: refresh cookie persists 30 days | PASS |  Path=/api/auth; Expires=Thu, 31 Dec 2026 17:18:28 GMT; Max-Age=2592000; HttpOnly; SameSite=strict |  |
|  | Invalid password -> 401 generic 'Invalid email or password.' | PASS | HTTP 401 {"error":"Invalid email or password."} |  |
|  | Unknown email -> identical response (no account enumeration) | PASS | HTTP 401 {"error":"Invalid email or password."} vs HTTP 401 {"error":"Invalid email or password."} |  |
|  | Missing password -> 400 with field errors | PASS | HTTP 400 {"error":"Please fix the highlighted fields.","fields":{"password":"Invalid input: expected string, received undefined"}} |  |
|  | Disabled user with correct password -> 403 'Account disabled' | PASS | HTTP 403 {"error":"Account disabled. Contact your administrator.","code":"disabled"} |  |
|  | No token -> 401 on protected API | PASS | HTTP 401 {"error":"Your session expired. Please sign in again.","code":"token_expired"} |  |
|  | Refresh rotates the refresh token | PASS | HTTP 200 {"ok":true} |  |
|  | Reuse of a rotated refresh token -> 401 and the whole family is revoked | PASS | thief HTTP 401 {"error":"Please sign in again.","code":"reuse"} \| owner refresh 401 \| owner /me 401 |  |
|  | Refresh-token reuse is audited | PASS | audit_log auth.refresh_reuse_detected |  |
|  | Sign out revokes the session (copied access token rejected) | PASS | HTTP 200 {"ok":true} |  |
| **API: Users** | Add user (Admin) -> 201 and set-password email | PASS | HTTP 201 {"id":64,"devMail":"dev-mail/2026-12-01T17-18-50-266Z-vfq45j.eml"} |  |
| **API: Auth** | Set-password link (new user) is valid and shows first name only | PASS | HTTP 200 {"valid":true,"name":"QA","email":"qa.tester.mx4ynrz1@acousticsense.local"} |  |
|  | Set password: weak password rejected with field message | PASS | HTTP 400 {"error":"Password does not meet the policy.","fields":{"password":"At least 10 characters"}} |  |
|  | Set password for new user -> 200, then sign in works | PASS | HTTP 200 {"ok":true} |  |
|  | Set-password link is single use (410 used) | PASS | HTTP 410 {"error":"This link is invalid or has already been used.","reason":"used"} |  |
|  | Attempts-left warning only near the limit | PASS | -,-,2,1 |  |
|  | Lockout after 5 failures -> 423 with lockedUntil (correct password also refused) | PASS | HTTP 423 {"error":"Account locked.","lockedUntil":"2026-12-01T17:33:50.845Z"} \| then 423 |  |
|  | Admin unlock -> user can sign in again | PASS | HTTP 200 {"ok":true} |  |
|  | Lockout and unlock are audited | PASS | audit auth.locked + user.unlocked |  |
|  | Forgot password: identical generic response for known and unknown email | PASS | HTTP 200 {"message":"If an account exists for that email, a reset link has been sent."} \| HTTP 200 {"message":"If an account exists for that email, a reset link has been sent."} |  |
|  | Reset link expires after 1 hour; token stored only as sha256 | PASS | ttl=3600s; raw token not found in DB |  |
|  | Reset password -> 200 and all sessions revoked | PASS | HTTP 200 {"ok":true} |  |
|  | Reset link single use (410 used) | PASS | HTTP 410 {"error":"This link is invalid or has already been used.","reason":"used"} |  |
|  | Expired reset link -> 410 expired | PASS | HTTP 410 {"error":"This link has expired.","reason":"expired"} |  |
|  | Tampered reset token -> 410 invalid | PASS | HTTP 410 {"error":"This link is invalid or has already been used.","reason":"invalid"} |  |
|  | Session list shows each device, current one marked | PASS | 3 sessions |  |
|  | Revoke one session -> that device gets 401, others keep working | PASS | HTTP 200 {"ok":true,"current":false} |  |
|  | Cannot revoke another user's session (404) | PASS | DELETE other user's session id |  |
|  | Change password: wrong current password -> 400 | PASS | HTTP 400 {"error":"Current password is incorrect.","fields":{"current":"Current password is incorrect"}} |  |
|  | Change password -> 200, other sessions revoked, this one kept | PASS | HTTP 200 {"ok":true} |  |
| **API: Sign-up** | Sign-up form bootstrap (mode, sites, form token) | PASS | HTTP 200 {"mode":"request","sites":[{"id":2,"name":"Taxila Pumping Station"},{"id":1,"name":"Wah Plant"}],"formToken":"eyJuIjoiVmhNa2JpU3AiLCJwIjoic2lnbnVwLWZvcm0iLCJpYX |  |
|  | Request access -> 200; account is Viewer, pending_verification, no sites (role:'admin' in body ignored) | PASS | HTTP 200 {"ok":true,"message":"Check your email to continue."} \| db {"id":65,"role":"viewer","status":"pending_verification"} |  |
|  | Sign in before verifying -> 403 'Please verify your email' | PASS | HTTP 403 {"error":"Please verify your email. We sent you a link when you requested access.","code":"pending_verification"} |  |
|  | Email verification token -> 200, status pending_approval | PASS | HTTP 200 {"ok":true} |  |
|  | Verification link is single use (410) | PASS | HTTP 410 {"error":"This link is invalid or has already been used.","reason":"used"} |  |
|  | Admins notified in-app of the new request | PASS | notifications row |  |
|  | Verified but unapproved: 403 pending_approval + pending screen data, no session | PASS | HTTP 403 {"error":"Your request is waiting for administrator approval.","code":"pending_approval"} \| pending HTTP 200 {"name":"Nadia","status":"pending_approval","submittedAt":"2026-12-01T17:18:55.499Z","verifiedAt":"2026-12-01T17:18:55.731Z"} |  |
|  | Admin sees the request in Pending requests | PASS | waiting=1 |  |
|  | Pending requests API is Admin-only | PASS | engineer -> 403 |  |
|  | Approve without a site (non-admin role) -> 400 | PASS | HTTP 400 {"error":"Select at least one site.","fields":{"siteIds":"Select at least one site"}} |  |
|  | Approve with role + sites -> new user signs in and sees only approved sites | PASS | HTTP 200 {"ok":true} \| me sites ["Wah Plant"] |  |
|  | Approved user gets 404 for other site's machine | PASS | GET /api/machines/19 |  |
|  | Reject -> polite email, sign in gives 403 'not approved' | PASS | HTTP 403 {"error":"Your request was not approved.","code":"rejected"} |  |
|  | Duplicate email -> byte-identical response to a new email | PASS | HTTP 200 {"ok":true,"message":"Check your email to continue."} \|\| HTTP 200 {"ok":true,"message":"Check your email to continue."} |  |
|  | Duplicate does not change the existing account | PASS | admin still signs in with old password |  |
|  | Validation: bad name/email/ack -> 400 with field messages | PASS | HTTP 400 {"error":"Please fix the highlighted fields.","fields":{"name":"At least 2 characters","email":"Enter a valid work email","ack":"Please confirm you understand a |  |
|  | Mode Off: sign-up API and /signup page return 404; link hidden (branding) | PASS | api 404, page 404 |  |
|  | Mode Invite only: no code -> 400, valid code -> 200, reused code -> 400 | PASS | 400/200/400 |  |
|  | Self-registration mode change is audited | PASS | 2 audit rows |  |
| **API: Users** | List users (Admin) excludes pending sign-ups | PASS | total=22 |  |
|  | Users API: Engineer 403, Viewer 403, no token 401 | PASS | 403/403/401 |  |
|  | Filters: role, search, status | PASS | viewers=5 q=faaiz:1 disabled=1 |  |
|  | Add user validation: duplicate email 400, invalid fields 400 with field messages | PASS | HTTP 400 {"error":"A user with this email already exists.","fields":{"email":"Already in use"}} \| fields name,email,role,notifyVia |  |
|  | Edit user (name + sites) -> 200 and audited with old/new values | PASS | HTTP 200 {"ok":true} |  |
|  | Reset link (Admin) -> 200 and email written | PASS | HTTP 200 {"ok":true,"devMail":"dev-mail/2026-12-01T17-19-10-769Z-fqtlaw.eml"} |  |
|  | Disable -> 200, cannot sign in | PASS | HTTP 200 {"ok":true} |  |
|  | Enable -> 200 | PASS | HTTP 200 {"ok":true} |  |
|  | Last-admin / self protection: cannot demote or disable yourself | PASS | HTTP 400 {"error":"You cannot remove your own Admin role.","fields":{"role":"You cannot remove your own Admin role."}} \| HTTP 400 {"error":"You cannot disable your own account.","fields":{"status":"You cannot disable your own account."}} |  |
|  | Edit non-existent user -> 404 | PASS | PATCH /api/users/999999 |  |
|  | Audit log has an entry for each user action | PASS | auth.locked, auth.login, auth.login_blocked, auth.login_failed, auth.password_changed, auth.password_reset, auth.password_set, auth.reset_requested, auth.session_revoked, user.created, user.disabled, user.enabled, user.password_link_sent, user.unlocked, user.updated |  |
| **API: Machines** | List (Admin) total equals DB count | PASS | api=24 db=24 |  |
|  | Engineer (Wah Plant) sees only own site | PASS | api=18 db(site1)=18 |  |
|  | Filter status=Warning | PASS | 3 items: Warning,Warning,Warning |  |
|  | Filter type=Pump | PASS | 8 pumps |  |
|  | Search by machine name and by node ID | PASS | name:1 node:1 |  |
|  | Sort by name | PASS | Compressor C-501, Compressor C-502, Compressor TX-C1, Conveyor CV-601 |  |
|  | Pagination (pageSize 5, page 2 continues page 1) | PASS | p2[0]=Fan F-201 expected Fan F-201 |  |
|  | Create machine -> 201 | PASS | HTTP 201 {"id":38} |  |
|  | Unique name per site (case-insensitive) -> 400 | PASS | HTTP 400 {"error":"Please fix the highlighted fields.","fields":{"name":"A machine with this name already exists at this site"}} |  |
|  | Same name at another site is allowed | PASS | HTTP 201 {"id":39} |  |
|  | One node per machine: assigning a node that already has a machine -> 400 | PASS | HTTP 400 {"error":"Please fix the highlighted fields.","fields":{"nodeId":"This node is already assigned to another machine"}} |  |
|  | Validation errors -> 400 with field messages | PASS | HTTP 400 {"error":"Please fix the highlighted fields.","fields":{"name":"At least 2 characters","type":"Invalid option: expected one of \"Pump\"\|\"Fan\"\|\"Motor\"\|\"Gear |  |
|  | Edit machine -> 200 | PASS | HTTP 200 {"ok":true} |  |
|  | Detail returns stored text unchanged (rendered escaped by React) | PASS | HTTP 200 {"id":38,"name":"QA Pump mx4ynrz1 B","type":"Pump","notes":"edited","site":{"id":1,"name":"Wah Plant"},"line":null,"node":null,"status":"Offline","score":null," |  |
|  | Viewer cannot create (403); no token 401 | PASS | 403/401 |  |
|  | Other site's machine -> 404 (IDOR) | PASS | GET /api/machines/19 |  |
|  | Non-existent / malformed id -> 404 | PASS | 999999 / abc |  |
|  | Archive machine -> 200 and it disappears from the list | PASS | HTTP 200 {"ok":true} |  |
|  | Machine create/edit/archive audited | PASS | 3 distinct actions |  |
| **API: Nodes** | List KPIs: total and pending equal DB; online + offline = total | PASS | {"total":24,"online":23,"offline":1,"pending":0,"outdated":3} |  |
|  | Firmware-outdated KPI matches nodes below latest version | PASS | outdated=3 latest=v1.2.0 [{"firmware":"v1.1.4","n":2},{"firmware":"v1.1.3","n":1},{"firmware":"v1.2.0","n":21}] |  |
|  | Status derivation: Offline exactly for nodes without heartbeat for > timeout | PASS | db stale=AS-N-019 api offline=AS-N-019 |  |
|  | Detail -> 200 with config, topics, recent events | PASS | HTTP 200 {"id":"AS-N-007","machine":{"id":7,"name":"Pump P-101"},"site":{"id":1,"name":"Wah Plant","slug":"wah-plant"},"line":{"id":1,"name":"Line A"},"status":"Online", |  |
|  | Other site's node -> 404; unknown -> 404 | PASS | AS-N-019 |  |
|  | Register node -> 201, credentials shown once, only a hash stored | PASS | AS-N-028 hash $7$101$wEWNO... |  |
|  | Register: duplicate ID and machine-with-node -> 400 | PASS | dup id / machine already has node |  |
|  | Register: Engineer 403, bad ID pattern 400 | PASS | 403/400 |  |
|  | Config edit (Engineer) -> 200; invalid -> 400 with fields; Viewer 403 | PASS | HTTP 200 {"ok":true} \| HTTP 400 {"error":"Please fix the highlighted fields.","fields":{"threshold":"Must be > 0","persistence":"Min 1","heartbeatInterval":"Min 1 s"}} |  |
|  | Recalibration request sets the flag | PASS | HTTP 200 {"ok":true,"requestedAt":"2026-12-01T17:19:12.428Z"} |  |
|  | Rotate credentials -> new password, new hash; Engineer 403 | PASS | HTTP 200 {"credentials":{"username":"AS-N-028","password":"ES2JyaTdorYTxSC14fWjmhbo"},"topics":{"alert":"acousticsense/wah-plant/AS-N-028/alert","telemetry":"acousticsen |  |
|  | Decommission -> 200, node gone (404), machine released, credentials removed | PASS | HTTP 200 {"ok":true} |  |
|  | RSSI values present for bucket display (buckets unit-tested in tests/domain.test.ts) | PASS | rssi sample -52,-61,-63,-49,-67,-74 |  |
|  | Node actions audited | PASS | registered, config, recalibration, rotated, decommissioned |  |
| **API: Alerts** | List with status filter | PASS | 6 open |  |
|  | Severity filter + 30-day range total equals DB | PASS | api=54 db=54 |  |
|  | Detail -> 200 (Engineer, own site) | PASS | HTTP 200 {"id":165,"severity":"Warning","status":"Open","score":0.05726,"threshold":0.039,"windows":10,"detectedAt":"2026-12-01T17:08:37.353Z","lastEventAt":"2026-12-01T |  |
|  | Other site's alert -> 404 (detail and actions); unknown -> 404 | PASS | alert 3 |  |
|  | Viewer cannot acknowledge/resolve (403) | PASS | 403/403 |  |
|  | Assign to an ineligible user (Viewer) -> 400 | PASS | viewer not eligible |  |
|  | Assign -> 200 and assignee notified | PASS | HTTP 200 {"ok":true,"assignee":{"id":2,"name":"Faaiz Khan"}} |  |
|  | Acknowledge Open -> 200; acknowledging again -> 400 | PASS | 200/HTTP 400 {"error":"Only open alerts can be acknowledged."} |  |
|  | Resolve without 'Action taken' -> 400 'Action taken is required' | PASS | HTTP 400 {"error":"Please fix the highlighted fields.","fields":{"actionTaken":"Action taken is required"}} |  |
|  | Resolve with maintenance record -> 200, Resolved, fields stored verbatim | PASS | {"status":"Resolved","action_taken":"Bearing lubricated","downtime_min":25,"notes":"Lubricated, checked \"coupling\"; =1+1 <script>alert(1)</script> mx4ynrz1"} |  |
|  | Resolved alert cannot be acted on again (400) | PASS | 400/400 |  |
|  | Audit trail: assigned, acknowledged, resolved | PASS | alert.assigned > alert.acknowledged > alert.resolved |  |
|  | Detail shows activity history | PASS | 3 history items |  |
|  | Alerts CSV export (Engineer) with BOM; Viewer 403 | PASS | 129 rows |  |
| **API: Dashboard** | KPI counts equal the machine list (same moment) | PASS | kpi {"monitored":25,"healthy":19,"warning":3,"anomaly":1,"offline":2} list {"Normal":19,"Warning":3,"Anomaly":1,"Offline":2} |  |
|  | KPI counts equal machines.status in the DB | PASS | db {"Anomaly":1,"Warning":3,"Offline":2,"Normal":19} |  |
|  | Recent alerts = 6 newest by detection time | PASS | api 166,165,164,163,162,161 db 166,165,164,163,162,161 |  |
|  | 24 h fleet chart has data points | PASS | 144 points |  |
|  | Engineer dashboard scoped to own site | PASS | monitored=19 |  |
| **API: Reports** | Report 'alerts' (30 days) -> 200 with summary, columns, rows | PASS | Alert summary: 166 rows in 47 ms |  |
|  | Report 'health' (30 days) -> 200 with summary, columns, rows | PASS | Machine health: 24 rows in 690 ms |  |
|  | Report 'downtime' (30 days) -> 200 with summary, columns, rows | PASS | Downtime and maintenance: 118 rows in 27 ms |  |
|  | Report 'availability' (30 days) -> 200 with summary, columns, rows | PASS | Node availability: 24 rows in 245 ms |  |
|  | Alert summary row count equals SQL count for the range | PASS | report=166 sql=166 |  |
|  | Severity filter total equals SQL | PASS | report=54 sql=54 |  |
|  | Site scope total equals SQL | PASS | report=37 sql=37 |  |
|  | Engineer asking for another site's report gets no rows from it | PASS | rows=0 |  |
|  | MTTA/MTTR shown in summary | PASS | [{"label":"Alerts","value":"166"},{"label":"Anomaly","value":"54","tone":"danger"},{"label":"Warning","value":"70","tone":"warning"},{"label":"Offline","value":"42","tone":"offline"},{"label":"Open /  |  |
|  | Invalid range / type -> 400 with messages | PASS | HTTP 400 {"error":"The start date must be before the end date.","fields":{"from":"Must be before the end date"}} \| HTTP 400 {"error":"Please fix the highlighted fields.","fields":{"type":"Invalid option: expected one of \"alerts\"\|\"health\"\|\"downtime\"\|\"availability\"","from":"Inv |  |
|  | CSV export: UTF-8 BOM, header row, all rows (equals SQL count) | PASS | rows=166 sql=166; header: Alert,Detected,Machine,Node,Severity,Score,Threshold,Status,Time to ack. (min),Time to resolve (min) |  |
|  | CSV escaping (alerts export): quotes doubled, fields with commas quoted, text kept verbatim | PASS | A-2345,2026-12-01T22:08:37+05:00,Motor M-304,AS-N-017,Wah Plant,Line B,Warning,0.05726,0.039,184,Offline log sync,Resolved,Faaiz Khan,2026-12-01T22:19:13+05:00,2026-12-01T22:19:13+05:00,Faaiz Khan,Bearing lubricated,25,"Grease, 6205-2RS","Lubricated, checked " | Leading-formula neutralisation (=,+,-,@) is covered by tests/reports-csv.test.ts |
|  | Report CSV: Viewer 403, no token 401 | PASS | 403/401 |  |
| **API: Settings** | Settings: Admin 200, Engineer 403, Viewer 403, no token 401 | PASS | 200/403/403/401 |  |
|  | Tab 'general': save, reload, audit (old/new), validation 400, Engineer 403 | PASS | save 200, reload true, audit {"ip":"10.55.0.10","orgName":{"new":"Acoustic Sense QA mx4ynrz1","old":"Acoustic, bad 400 {"timezone":"Unknown timezone"}, eng 403 |  |
|  | Tab 'detection': save, reload, audit (old/new), validation 400, Engineer 403 | PASS | save 200, reload true, audit {"ip":"10.55.0.10","persistenceWindows":{"new":10,"old":9}}, bad 400 {"persistenceWindows":"Min 1"}, eng 403 |  |
|  | Tab 'notifications': save, reload, audit (old/new), validation 400, Engineer 403 | PASS | save 200, reload true, audit {"ip":"10.55.0.10","escalation":{"new":{"enabled":true,"minutes":45},"old":{"ena, bad 400 {"quietHours.start":"Use HH:MM (24 h)"}, eng 403 |  |
|  | Tab 'security': save, reload, audit (old/new), validation 400, Engineer 403 | PASS | save 200, reload true, audit {"ip":"10.55.0.10","lockoutMinutes":{"new":20,"old":15}}, bad 400 {"minLength":"Min 10"}, eng 403 |  |
|  | Tab 'broker': save, reload, audit (old/new), validation 400, Engineer 403 | PASS | save 200, reload true, audit {"ip":"10.55.0.10","qosAlerts":{"new":2,"old":1}}, bad 400 {"host":"Hostname or IP only"}, eng 403 |  |
|  | Tab 'retention': save, reload, audit (old/new), validation 400, Engineer 403 | PASS | save 200, reload true, audit {"ip":"10.55.0.10","telemetryDays":{"new":120,"old":90}}, bad 400 {"telemetryDays":"Min 7 days"}, eng 403 |  |
|  | Tab 'Sites and lines': add site, add line, duplicate line 400, rename, archive; site with machines cannot be archived | PASS | 201/201/400/200/200/200/busy:400 |  |
|  | Sites API mutations Admin-only | PASS | engineer 403 |  |
|  | Broker status endpoint reports connected | PASS | {"status":"connected","uptimeSec":0,"since":1796145555771,"connectedNodes":23,"messagesPerMin":146,"lastError":"","host":"127.0.0.1","port":1883,"tls":false} |  |
| **API: Notifications** | Unread count endpoint | PASS | eng unread=5 viewer unread=27 |  |
|  | Mark one read: own count -1, other user unchanged | PASS | eng 5->4, viewer 27->27 |  |
|  | Cannot mark someone else's notification | PASS | viewer POST eng id: no change |  |
|  | Mark all read -> 0 | PASS | HTTP 200 {"ok":true} |  |
|  | Severity rule: Warning with in-app OFF creates the alert but no notifications | PASS | alert 167 notifications=0 |  |
|  | Severity rule: upgrade to Anomaly notifies every active user with access to the site | PASS | alert 167 Anomaly: 17 notifications, 17 eligible users |  |
|  | User preference: email sent to users who chose email, not to Push-only users | PASS | email users 16/16; push-only mailed 0/1 |  |
| **API: MQTT pipeline** | Duplicates: same node_id + seq sent 3 times -> stored once | PASS | rows=1 |  |
|  | Invalid payload and topic/node_id mismatch are rejected (nothing stored) | PASS | rows=0 |  |
|  | Late (buffered) telemetry is stored at its original event_time | PASS | {"event_time":"2026-12-01T17:09:25.619Z","received_at":"2026-12-01T17:19:25.622Z"} |  |
|  | Contract: event_time as Unix seconds accepted; optional fields may be omitted | PASS | unix seconds + minimal fields |  |
| **API: Security** | Passwords hashed (argon2id/bcrypt), no plaintext demo password | PASS | 37 hashes, prefixes $argon2id,$2b$11$u2,$2b$11$JW,$2b$11$Ke |  |
|  | Refresh tokens and email tokens stored as sha256 hex | PASS | 50 refresh rows checked |  |
|  | Security headers on pages (CSP, nosniff, frame DENY, referrer, permissions) | PASS | {"content-security-policy":"default-src 'self'; script-src 'self' 'unsafe-inline' 'unsafe-eval'; style-src 'self' 'unsafe-inline'; img-src 'self' blob: data:; font-src 'self' data:; connect-src 'self'; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'","x-content-type-op |  |
|  | No X-Powered-By header | PASS | null |  |
|  | API responses not cacheable (Cache-Control: no-store) | PASS | no-store |  |
|  | CORS: preflight from foreign origin 403, own origin 204 | PASS | evil 403, self 204 |  |
|  | CSRF: cross-origin POST 403; POST without custom header 403 | PASS | 403/403 |  |
|  | Body size limit -> 413 | PASS | HTTP 413 {"error":"Request body too large"} |  |
|  | SQL injection strings in search fields are treated as text | PASS | users=0 alerts=200 machines=0 |  |
|  | XSS string in a name is stored as plain text (React escapes on render; see e2e) | PASS | stored: Hamza <script>alert('x')</script> |  |
|  | No secrets in API responses (password hashes, token hashes, MQTT hashes, AUTH_SECRET) | PASS | scanned /me, /users, /nodes, /settings |  |
|  | Sign-in rate limit per IP -> 429 after 30 attempts | PASS | 1 x 429 in 31 attempts |  |
|  | Forgot-password rate limit -> 429 on the 6th request | PASS | 1 x 429 |  |
|  | Sign-up rate limit -> 429 on the 6th request from one IP | PASS | 200,200,200,200,200,429 |  |
|  | Per-IP limits trust X-Forwarded-For (bypassable without a reverse proxy) | FAIL-open | forged XFF requests accepted: 3/3 after the per-IP limit | Deploy behind a proxy that overwrites X-Forwarded-For; per-email and global limits still apply |
| **Pipeline: Simulator** | Scenario 'normal': all 24 nodes send telemetry, no Anomaly alerts raised | PASS | 24 nodes, 476 telemetry rows, 0 new anomaly alerts in 40 s |  |
|  | A node that comes back online auto-resolves its Offline alert | PASS | open Offline alerts for AS-N-019: 0 |  |
|  | Scenario 'anomaly': P-101 (AS-N-007) ramps up -> telemetry + Anomaly alert stored, machine status Anomaly | PASS | reached Anomaly after 18 s; 9 telemetry rows; alert 131 |  |
|  | Scenario 'offline': the dropped node turns Offline, the others stay online | PASS | {"timeout":30,"offlineAfterSec":38,"othersOffline":0} |  |
| **Pipeline: Settings** | Changing the heartbeat timeout changes when a node turns Offline (30 s vs 60 s) | PASS | timeout 30 s -> Offline after 38 s; timeout 60 s -> after 68 s (monitor ticks every 10 s) |  |
| **Pipeline: Dashboard** | KPI Offline count reflects the offline node | PASS | {"monitored":24,"healthy":23,"warning":0,"anomaly":0,"offline":1} |  |
| **Pipeline: Simulator** | Scenario 'mixed': P-101 Anomaly, F-201 and G-402 Warning/Anomaly as designed | PASS | {"AS-N-012":"Warning","AS-N-007":"Anomaly","AS-N-003":"Warning"} after 20 s |  |
| **Pipeline: Offline sync** | Buffered events replayed after reconnect are recorded in the node's sync history | PASS | events_synced=4, outage 2026-12-01T17:10:51.713Z -> 2026-12-01T17:11:01.761Z |  |
|  | Late telemetry keeps its original event_time (placed correctly on the chart timeline) | PASS | 5 buffered rows; event_time gaps 10, 10, 10, 10 s; received together at 2026-12-01T17:11:41.746Z |  |
|  | The alert raised during the outage is labelled 'Offline log sync' (one alert, not split) | PASS | [{"id":165,"delivered_via":"Offline log sync","windows":10,"severity":"Warning"}] |  |
|  | Machine chart series has points for the outage period (1 h range, 60 s buckets) | PASS | 2 bucket(s) overlapping 2026-12-01T17:10:51.713Z..2026-12-01T17:11:01.761Z: [{"t":"2026-12-01T17:10:00.000Z","v":0.0252225,"max":0.05008},{"t":"2026-12-01T17:11:00.000Z","v":0.046214,"max":0.05716}] |  |
|  | Events table (API) shows 'Offline log sync' in Delivered via | PASS | [{"code":"A-2345","deliveredVia":"Offline log sync"},{"code":"A-2329","deliveredVia":"MQTT live"}] |  |
| **Pipeline: MQTT pipeline** | Duplicates (--duplicates re-sends ~10% with the same seq) are stored once | PASS | duplicate (node_id,seq) groups: telemetry 0, alert messages 0; simulator: [sim] 72 messages sent, 5 duplicates  |  |
| **E2E: visitor** | Signed-out visitor: sign-in page > sign in page renders with all controls | PASS | Playwright 01-visitor.spec.ts:5 passed in 1.5 s |  |
|  | Signed-out visitor: sign-in page > protected page redirects a visitor to sign in | PASS | Playwright 01-visitor.spec.ts:19 passed in 1 s |  |
|  | Signed-out visitor: sign-in page > show-password toggle reveals and hides the password | PASS | Playwright 01-visitor.spec.ts:27 passed in 1.3 s |  |
|  | Signed-out visitor: sign-in page > invalid password shows the generic message | PASS | Playwright 01-visitor.spec.ts:39 passed in 1.4 s |  |
|  | Signed-out visitor: sign-in page > lockout message with countdown after repeated failures | PASS | Playwright 01-visitor.spec.ts:51 passed in 4.2 s |  |
|  | Signed-out visitor: sign-in page > valid sign in with Remember me lands on the dashboard; persistent refresh cookie | PASS | Playwright 01-visitor.spec.ts:67 passed in 1.7 s |  |
|  | Signed-out visitor: sign-in page > forgot password -> email link -> reset -> sign in; reused and expired links rejected | PASS | Playwright 01-visitor.spec.ts:83 passed in 5.3 s |  |
|  | Signed-out visitor: sign-in page > session expiry redirects to sign in with a message and returns to the previous page | PASS | Playwright 01-visitor.spec.ts:125 passed in 2.3 s |  |
|  | Signed-out visitor: sign-in page > unknown URL shows the 404 page | PASS | Playwright 01-visitor.spec.ts:145 passed in 1.3 s |  |
|  | Signed-out visitor: sign-in page > disabled account gets a clear message | PASS | Playwright 01-visitor.spec.ts:152 passed in 1.3 s |  |
| **E2E: signup** | sign-up journey: request -> verify via dev-mail -> pending -> Admin approves -> user sees only approved sites | PASS | Playwright 02-signup.spec.ts:4 passed in 15.3 s |  |
| **E2E: admin** | Admin: every page and its main actions > Dashboard: KPI cards, machine cards, recent alerts, fleet chart | PASS | Playwright 03-admin.spec.ts:9 passed in 2 s |  |
|  | Admin: every page and its main actions > Machines: cards and table views, filters kept in the URL | PASS | Playwright 03-admin.spec.ts:20 passed in 6.2 s |  |
|  | Admin: every page and its main actions > Machine detail: range tabs, events table, acknowledge, CSV export | PASS | Playwright 03-admin.spec.ts:40 passed in 3.7 s |  |
|  | Admin: every page and its main actions > Alerts: filters, detail panel, assign, resolve with maintenance record | PASS | Playwright 03-admin.spec.ts:66 passed in 8.1 s |  |
|  | Admin: every page and its main actions > Nodes: list KPIs, detail, register with copy-once credentials | PASS | Playwright 03-admin.spec.ts:94 passed in 6.1 s |  |
|  | Admin: every page and its main actions > Reports: build, preview, CSV, print view | PASS | Playwright 03-admin.spec.ts:123 passed in 3.9 s |  |
|  | Admin: every page and its main actions > Settings: all 7 tabs render | PASS | Playwright 03-admin.spec.ts:143 passed in 9.6 s |  |
|  | Admin: every page and its main actions > Users: add, edit, reset, disable/enable, pending tab, audit log | PASS | Playwright 03-admin.spec.ts:171 passed in 6.8 s |  |
|  | Admin: every page and its main actions > Bell, account menu, profile, change password, sign out | PASS | Playwright 03-admin.spec.ts:211 passed in 6.7 s |  |
| **E2E: roles** | Role checks in the browser > Viewer sees no action buttons anywhere | PASS | Playwright 04-roles.spec.ts:5 passed in 8.3 s |  |
|  | Role checks in the browser > Viewer and Engineer get the 403 page on Users, Settings and Audit log (direct URL) | PASS | Playwright 04-roles.spec.ts:35 passed in 4 s |  |
|  | Role checks in the browser > Engineer cannot open another site's machine (404 page) | PASS | Playwright 04-roles.spec.ts:50 passed in 1.8 s |  |
|  | Role checks in the browser > Engineer sees operate actions but no Administration menu | PASS | Playwright 04-roles.spec.ts:60 passed in 2.3 s |  |
|  | Role checks in the browser > Admin sees everything | PASS | Playwright 04-roles.spec.ts:74 passed in 2.1 s |  |
| **E2E: states-responsive-a11y** | System states > loading skeleton while data loads | PASS | Playwright 05-states-responsive-a11y.spec.ts:5 passed in 1.6 s |  |
|  | System states > empty state | PASS | Playwright 05-states-responsive-a11y.spec.ts:17 passed in 1.5 s |  |
|  | System states > error state with Retry recovers | PASS | Playwright 05-states-responsive-a11y.spec.ts:24 passed in 5.7 s |  |
|  | Responsive layout (1440 / 1024 / 768) > no horizontal overflow at 1440px | PASS | Playwright 05-states-responsive-a11y.spec.ts:42 passed in 20.8 s |  |
|  | Responsive layout (1440 / 1024 / 768) > no horizontal overflow at 1024px | PASS | Playwright 05-states-responsive-a11y.spec.ts:42 passed in 20.8 s |  |
|  | Responsive layout (1440 / 1024 / 768) > no horizontal overflow at 768px | PASS | Playwright 05-states-responsive-a11y.spec.ts:42 passed in 21 s |  |
|  | Basic accessibility > keyboard-only sign in with visible focus | PASS | Playwright 05-states-responsive-a11y.spec.ts:64 passed in 2.4 s |  |
|  | Basic accessibility > modal is keyboard operable: focus stays inside, Escape closes | PASS | Playwright 05-states-responsive-a11y.spec.ts:86 passed in 2.2 s |  |
|  | Basic accessibility > form inputs have accessible labels; statuses are shown as text | PASS | Playwright 05-states-responsive-a11y.spec.ts:104 passed in 9.6 s |  |
| **E2E: realtime** | Dashboard, Machines, Machine detail, Alert centre and bell update live (no page refresh) | PASS | Playwright 08-realtime.spec.ts:26 passed in 17.1 s |  |
|  | Broker failure: banner appears, app keeps working, recovers on its own | PASS | Playwright 08-realtime.spec.ts:93 passed in 19.1 s |  |
| **Performance** | Dashboard load in Chrome (KPIs + fleet chart visible), production build | PASS | median 458 ms (runs 508, 458, 455, 460 ms) | target < 2000 ms |
|  | API POST /api/reports/preview (health) | PASS | median 789 ms, max 796 ms, HTTP 200 | target < 1000 ms |
|  | API GET /api/reports/export.csv?type=health&from=2026-11-01T17%3A18%3A05.425Z&to=2026-12-01T17%3A18%3A05.425Z | PASS | median 778 ms, max 888 ms, HTTP 200 | target < 1000 ms |
|  | API POST /api/reports/preview (availability) | PASS | median 267 ms, max 275 ms, HTTP 200 | target < 1000 ms |
|  | API GET /api/dashboard | PASS | median 61 ms, max 77 ms, HTTP 200 | target < 1000 ms |
|  | API GET /api/machines?pageSize=200 | PASS | median 26 ms, max 31 ms, HTTP 200 | target < 1000 ms |
|  | API GET /api/machines/1/series?range=30d | PASS | median 24 ms, max 24 ms, HTTP 200 | target < 1000 ms |
|  | API GET /api/nodes/AS-N-007/rssi?range=30d | PASS | median 21 ms, max 22 ms, HTTP 200 | target < 1000 ms |
|  | API GET /api/alerts?range=all&pageSize=100 | PASS | median 16 ms, max 16 ms, HTTP 200 | target < 1000 ms |
|  | API GET /api/alerts?range=30&pageSize=25 | PASS | median 14 ms, max 16 ms, HTTP 200 | target < 1000 ms |
|  | API GET /api/nodes/AS-N-007/heartbeats?range=30d | PASS | median 14 ms, max 15 ms, HTTP 200 | target < 1000 ms |
|  | API GET /api/nodes/AS-N-007 | PASS | median 13 ms, max 14 ms, HTTP 200 | target < 1000 ms |
|  | API POST /api/reports/preview (alerts) | PASS | median 11 ms, max 12 ms, HTTP 200 | target < 1000 ms |
|  | API GET /api/machines/1 | PASS | median 10 ms, max 11 ms, HTTP 200 | target < 1000 ms |
|  | API POST /api/reports/preview (downtime) | PASS | median 9 ms, max 10 ms, HTTP 200 | target < 1000 ms |
|  | API GET /api/machines/1/series?range=24h | PASS | median 8 ms, max 12 ms, HTTP 200 | target < 1000 ms |
|  | API GET /api/audit?days=30 | PASS | median 8 ms, max 9 ms, HTTP 200 | target < 1000 ms |
|  | API GET /api/users | PASS | median 8 ms, max 8 ms, HTTP 200 | target < 1000 ms |
|  | API GET /api/system/status | PASS | median 7 ms, max 8 ms, HTTP 200 | target < 1000 ms |
|  | API GET /api/notifications | PASS | median 7 ms, max 7 ms, HTTP 200 | target < 1000 ms |
|  | API GET /api/nodes | PASS | median 6 ms, max 8 ms, HTTP 200 | target < 1000 ms |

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
