# Acoustic Sense: web dashboard

Engineer-facing web app for **Acoustic Sense**, an edge-ML industrial acoustic health monitor. ESP32-S3 nodes run an int8 autoencoder on-device and publish only small alert and telemetry messages over MQTT. Raw audio never leaves the node.

Final-year project, COMSATS University Islamabad, Wah Campus, 2026.

## Stack

| Part | Technology |
|---|---|
| Web app + API | Next.js 16 (App Router, Route Handlers), React 19, TypeScript, Tailwind CSS 4 |
| Data fetching / charts | TanStack Query, Recharts |
| Validation | Zod (every API body and every Settings section) |
| Database | PostgreSQL via `pg`. For the demo, `npm run db` serves **PGlite** (real Postgres compiled to WASM) on port 5432, so nothing needs installing. Point `DATABASE_URL` at a real Postgres to switch. |
| MQTT | `mqtt` client in the backend. For the demo, `npm run broker` runs a built-in broker on 1883. Mosquitto with per-node credentials, ACLs and TLS: see [docs/broker.md](docs/broker.md). |
| Real-time | Server-Sent Events (`/api/stream`) with automatic reconnect and backoff |
| Email | Mocked: written to the console and `dev-mail/*.eml`, behind a `Mailer` interface (`lib/server/mailer.ts`) |
| Simulator | Python + paho-mqtt (`scripts/simulator.py`) |
| Tests | Vitest: unit tests plus integration tests on a private in-memory Postgres |

## Start everything

**Requirements:** Node.js **24.7 or newer** (password hashing uses Node's built-in argon2id; tested on Node 26.13), npm, Python 3.10+. No Docker, PostgreSQL or Mosquitto install is needed for the demo.

**Deploying to Vercel** (web app, API, sign-in and the self-registration flow with real email): see [docs/deploy-vercel.md](docs/deploy-vercel.md).

### One-time setup

```bash
npm install
python -m pip install paho-mqtt
cp .env.example .env.local          # then set DEMO_PASSWORD (required by the seed); AUTH_SECRET may stay empty in development
```

### Every time (five terminals, in this order)

```bash
# 1. Database: PGlite (real Postgres compiled to WASM) on 127.0.0.1:5432, data in .data/pg
npm run db                          # ready when it prints "PGlite Postgres listening on 127.0.0.1:5432"

# 2. MQTT broker on 1883 (Aedes; Mosquitto for production: docs/broker.md)
npm run broker                      # ready when it prints "Aedes MQTT broker listening on :1883"

# 3. Schema + demo data (about 10 s). Applies the schema (migrations are idempotent) and
#    regenerates 30 days of history. Safe to re-run.
npm run seed -- --reset

# 4. Web app + API + MQTT ingestion on http://localhost:3000
npm run dev                         # ready when it prints "[mqtt] connected to 127.0.0.1:1883"

# 5. Node simulator (24 nodes, mixed scenario). Start it right after the seed.
npm run simulate
```

`npm run demo` starts terminals 1, 2 and 4 in one window if you prefer (then run the seed and the simulator).

### Health check (all should succeed)

```bash
curl -s -o /dev/null -w "%{http_code}\n" http://localhost:3000/login               # 200: frontend
curl -s http://localhost:3000/api/public/branding                                     # JSON: API + database
# Signed in as Admin, the sidebar shows "Broker connected . 23 nodes online" (MQTT ingestion).
```

> **Start the simulator soon after seeding.** Without it, nodes stop sending heartbeats and turn Offline after the heartbeat timeout (120 s). That is correct behaviour, and the Offline alerts resolve by themselves once the simulator runs, but it is not what you want on screen. For a clean demo: `npm run seed -- --reset`, then immediately `npm run simulate`.

### Verification suites

| Command | What it checks | Needs |
|---|---|---|
| `npm test` | 88 unit + integration tests (private in-memory database) | nothing running |
| `npm run verify:api` | 160+ API checks against the running app (auth, sign-up, RBAC, every module, CSV, security) | db, broker, dev |
| `npm run verify:pipeline` | Simulator scenarios, heartbeat timeout, offline log sync, duplicates (about 9 min) | db, broker, dev; **stop** the simulator first |
| `npm run test:e2e` | Playwright browser tests in Google Chrome; screenshots in `docs/verification/screens/` | db, broker, dev, simulator |

Results and evidence are summarised in [VERIFICATION_REPORT.md](VERIFICATION_REPORT.md).

### Demo accounts (DEMO ONLY)

All accounts use the password you set in `DEMO_PASSWORD` before seeding (see `.env.example`).

| Name | Email | Role | Sites |
|---|---|---|---|
| Hamza Ranjha | hamza.ranjha@acousticsense.local | Admin | all |
| Faaiz Khan | faaiz.khan@acousticsense.local | Maintenance Engineer | Wah Plant |
| Ayesha Tariq | ayesha.tariq@acousticsense.local | Maintenance Engineer | Wah Plant, Taxila |
| Usman Ali | usman.ali@acousticsense.local | Viewer | Wah Plant |
| Bilal Ahmed | bilal.ahmed@acousticsense.local | Engineer, **disabled** | Taxila |

To change the admin's name, edit `USERS` in `scripts/seed.ts`. The fleet (24 machines and nodes AS-N-001 to AS-N-024) is defined in `scripts/fleet.json`, shared by the seed and the simulator.

## Simulator

```bash
python scripts/simulator.py [options]
  --scenario normal|anomaly|offline|mixed   default mixed: P-101 anomaly, F-201 and G-402 warning,
                                            TX-M1 rising trend, TX-P4 (AS-N-019) offline
  --speed 5                                 time compression (5x faster ramps and reports)
  --nodes 6                                 simulate only the first N nodes
  --drop-node AS-N-019                      stop publishing for a node (turns Offline after the timeout)
  --offline-burst AS-N-007                  go silent ~150 s, buffer, then replay out of order
                                            (appears as "Offline log sync" + node sync history)
  --burst-seconds 60                        length of the burst
  --duplicates                              re-send ~10% of messages with the same seq (must be ignored)
```

Each scenario shows up in the UI within about a minute. The message format is in [docs/mqtt-contract.md](docs/mqtt-contract.md); the firmware must match it.

## Scripts

| Command | What it does |
|---|---|
| `npm run dev` | Web app + API + MQTT ingestion + offline/escalation monitor |
| `npm run db` | Local Postgres (PGlite) on 5432 |
| `npm run broker` | Development MQTT broker on 1883 (`BROKER_ACL=1` enforces per-node topics) |
| `npm run broker:sync-users` | Writes `mosquitto/passwd` and `mosquitto/acl` from node credentials |
| `npm run seed` / `npm run seed -- --reset` | Demo data (idempotent) / regenerate history |
| `npm run simulate` | Node simulator |
| `npm run create-admin -- --email you@x.pk --name "Full Name"` | One-time: create the first Admin on an empty database (prints a 24 h set-password link; refuses if an Admin exists) |
| `npm test` | Unit + integration tests |
| `npm run lint` / `npm run typecheck` | ESLint / TypeScript |

**Windows note:** run `npm test` from a terminal whose current folder is `D:\acoustic_sense` with a capital drive letter. Vitest loads twice and fails with `Cannot read properties of undefined (reading 'config')` when the folder is spelled `d:\...`.

## Accounts and security

- **Self-registration** (Settings > Security): *Off* (sign-up page is 404), *Request access* (default), or *Invite only* (single-use, expiring code from Users > Pending requests). Optional allowlist of email domains.
- **Flow:** `/signup` > verification email (24 h, single use) > `/pending` > an Admin approves on **Users > Pending requests** and chooses the role and sites. Sign-up itself always creates a Viewer with **no** site access; requested sites and invite roles are only suggestions. The response is identical for new and already-registered emails.
- **First Admin:** created only by `npm run seed` or `npm run create-admin`, never by sign-up.
- **Passwords:** argon2id (Node's built-in `crypto.argon2`); older bcrypt hashes are upgraded at the next sign-in. Minimum 10 characters, not a common password, must not contain your name or email.
- **Sessions:** 15-minute access token (HMAC-signed, `AUTH_SECRET`) plus a refresh token rotated on every use (7 days, or 30 with *Remember me*), both in HttpOnly SameSite=Strict cookies. Reusing an old refresh token revokes that device's whole session family. Sign out, Sign out everywhere, and per-device sign-out in My profile.
- **Authorization:** every API route goes through `route()` in `lib/server/http.ts` (`requireAuth`, `requireRole`, `requireSiteAccess`). Another site's machine, node or alert answers **404**. The SSE stream filters every event by site and closes on sign-out, disable or role change.
- **Hardening:** CSP and security headers (`next.config.ts`), CORS and body-size limits for `/api` (`proxy.ts`), CSRF header + Origin check, Zod on every input, rate limits (sign-in, sign-up 5/h per IP, reset, resend 60 s cooldown), audit log with IP. Application logs never contain tokens, passwords or full emails.
- **Production:** set `AUTH_SECRET` (32+ characters) and `APP_URL`, serve over HTTPS, and put a reverse proxy in front that overwrites `X-Forwarded-For` so per-IP limits see the real client address.

## 5-minute demo script (defence)

**Before you start (2 minutes ahead):** terminals 1-4 running, then `npm run seed -- --reset` and **immediately** `npm run simulate` (mixed scenario). The simulator should keep running the whole time: P-101 stays anomalous, F-201 and G-402 hover in Warning, TX-M1 rises slowly, TX-P4 (node AS-N-019) is silent so it shows Offline. Open a normal browser window (Admin) and a private window (for the sign-up and the Viewer). Have `dev-mail/` open in Explorer.

| Time | Click | What to say |
|---|---|---|
| 0:00 | Sign in as **Hamza (Admin)**. | "Access is role-based and approved by an administrator. The server checks the role and the site on every API call, not only in the UI." |
| 0:20 | **Dashboard**: KPI row (19 healthy, 3 warning, 1 anomaly, 1 offline), Pump P-101 in red. | "Each ESP32-S3 runs an int8 autoencoder and sends only a score and a heartbeat, never audio. Cards update live over MQTT and server-sent events; watch the scores change without a refresh." |
| 0:50 | Click **Pump P-101**: chart crossing the dashed threshold, range tabs 1 h / 24 h / 7 d / 30 d, Edge node card. | "Anomaly means the score stayed above the node's calibrated threshold for 9 consecutive windows. One shared rule is used by the pipeline and the UI." |
| 1:20 | **Alert centre** > #A-2311: **Assign to... Faaiz Khan**, **Acknowledge**, then **Mark as resolved** without an action (show the error), choose *Bearing lubricated*, 25 min, tick *Recalibrate*, resolve. | "Every step is logged with user and time; Faaiz got an in-app and email notification." |
| 2:00 | **Nodes**: KPIs (firmware outdated 3), RSSI bars; **Register node** shows the MQTT password once. | "Only a PBKDF2 hash is stored; if the password is lost we rotate it." |
| 2:30 | Terminal: `python scripts/simulator.py --scenario mixed --offline-burst AS-N-017 --burst-seconds 60` (stop the running simulator first, start this one). After about 90 s open node **AS-N-017**. | "The node lost Wi-Fi, buffered its events with their original timestamps, and synced them when it came back: labelled *Offline log sync*, placed at the right time on the chart, listed under Offline log sync history. Duplicates are ignored by sequence number." |
| 3:10 | Private window: **Request access** as a new engineer, open the link from `dev-mail/`, sign in -> *Waiting for approval*. Admin window: **Users > Pending requests > Approve** as Maintenance Engineer for Wah Plant. Sign in again in the private window: only Wah Plant machines. | "Sign-up never grants a role or a site by itself; the Admin decides." |
| 4:00 | **Reports**: Alert summary, last 30 days, **Generate report**, **Export CSV**, **Print / Save as PDF**. | "Mean time to acknowledge and to resolve come from the same alert records." |
| 4:30 | **Settings > Detection**: heartbeat timeout; **Audit log** shows old and new value. Private window: sign in as **Usman (Viewer)**: no action buttons, Settings shows 403. | "Least privilege by role and site, everything audited." |

Optional if asked about resilience: stop the broker terminal for 20 s. The red *Live updates paused* banner appears, pages keep working on the last data, and everything reconnects by itself when you start `npm run broker` again.

## Project layout

```
app/(auth)/            sign in, request access, verify email, pending, forgot / reset / set password (split-screen)
app/(app)/             dashboard, machines, alerts, nodes, reports, users, audit, settings, profile, 403/404
app/(print)/           print-optimised report (A4)
app/api/               route handlers (Zod validation, role guard, audit)
components/ui/         design-system components (tokens in app/globals.css)
components/app/        app shell, notifications, account menu, shared page parts
lib/shared/            pure rules shared by server and browser (severity rule, CSV, stats, password policy)
lib/server/            db, auth (sessions, refresh rotation), signup, email tokens, settings, ingestion, MQTT, notifications, reports
proxy.ts               CORS + body-size limits for /api
scripts/               db server, broker, seed, simulator, sync-broker-users
docs/                  mqtt-contract.md (firmware JSON), broker.md (Mosquitto, ACL, TLS)
tests/                 unit + integration tests (tests/auth.test.ts: sign-up, sessions, RBAC, real-time)
```

## Notes for the defence

- "< 1 s on-device detection" on the sign-in page is plausible with about 38 ms per window, but measure it on the real ESP32 before claiming it.
- Keep the model label "AE-MFCC v3 . int8 . 58 KB" consistent with the final trained model.
- **Recalibration** is a request flag in this version. A later version would publish a config message to the node's MQTT topic (`.../config`).
- **Email** is mocked. A real SMTP provider plugs in behind the `Mailer` interface.
- **Push** notifications appear as live in-app toasts; there is no mobile push service.
