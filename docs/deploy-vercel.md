# Deploying Acoustic Sense to Vercel

This deploys the web app, the API, sign-in and the self-registration ("Request access") flow.
Vercel runs the app as short-lived serverless functions, so two parts behave differently from the local demo:

| Part | Local demo | On Vercel |
|---|---|---|
| Database | PGlite (`npm run db`) | Hosted PostgreSQL (Neon, from the Vercel Marketplace) |
| Email | written to `dev-mail/*.eml` | sent over SMTP (required for sign-up links) |
| MQTT ingestion + offline monitor | always running in the dev server | **off** (needs a long-running process; run it on a VM or your laptop pointing at the same database) |
| Live updates (SSE) | yes | the stream reconnects when a function ends; works for the data in the database |

## 1. Database (Neon, about 2 minutes)

1. In the Vercel dashboard open your project > **Storage** > **Create Database** > **Neon (Serverless Postgres)** > create it and **connect it to the project**.
2. Vercel adds `DATABASE_URL` to the project. Use the **pooled** connection string (the host contains `-pooler`).
3. The schema creates itself on the first request (idempotent `CREATE TABLE IF NOT EXISTS` + migrations).

## 2. Environment variables (Project > Settings > Environment Variables)

| Name | Value |
|---|---|
| `DATABASE_URL` | added by the Neon integration (pooled URL, `sslmode=require`) |
| `DB_POOL_MAX` | `3` |
| `AUTH_SECRET` | 48 random bytes: `node -e "console.log(require('crypto').randomBytes(48).toString('base64url'))"` (**required**, at least 32 characters) |
| `APP_URL` | `https://<your-project>.vercel.app` (or your custom domain); used in email links and as the allowed CORS origin |
| `SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURE`, `SMTP_USER`, `SMTP_PASS` | your SMTP provider (see below) |
| `MAIL_FROM` | `Acoustic Sense <address your provider allows>` |

SMTP options that work for a project demo:

- **Gmail**: turn on 2-step verification, create an App Password; `SMTP_HOST=smtp.gmail.com`, `SMTP_PORT=465`, `SMTP_SECURE=true`, `SMTP_USER=you@gmail.com`, `SMTP_PASS=<app password>`, `MAIL_FROM=Acoustic Sense <you@gmail.com>`.
- **Brevo** (free tier, any recipient): `smtp-relay.brevo.com`, port `587`, your SMTP login and key.
- **Resend**: `smtp.resend.com`, port `465`, user `resend`, password = API key. Without a verified domain Resend only delivers to your own address.

Without SMTP the app still runs, but sign-up, password-reset and new-user emails are **not delivered** (the Vercel logs show `[mail] NOT SENT ...`).

## 3. Deploy

1. Vercel > **Add New > Project** > import `ViRus06-R/Acoustic_sense`. Framework: Next.js (detected). No build settings to change.
2. Node.js version: 24.x (Project > Settings > General). The app needs Node >= 24.7 for argon2id password hashing.
3. Deploy. Open `https://<your-project>.vercel.app/login`.

## 4. Create the first Admin (once, from your computer)

The first Admin is never created through sign-up. Run against the Neon database:

```bash
# PowerShell: $env:DATABASE_URL="postgres://...-pooler.../neondb?sslmode=require"; $env:APP_URL="https://<your-project>.vercel.app"
DATABASE_URL="postgres://...-pooler.../neondb?sslmode=require" APP_URL="https://<your-project>.vercel.app" \
  npm run create-admin -- --email you@example.com --name "Your Name"
```

It prints a one-time set-password link (valid 24 h). Or load the full demo data instead (24 machines, 30 days of history, demo users with the password from `DEMO_PASSWORD`):

```bash
DATABASE_URL="postgres://...neon..." npm run seed -- --reset
```

## 5. Test the sign-up flow on the live site

1. `/login` > **Request access** > fill in the form > **Request access**.
2. Open the verification email > the link opens `/verify-email` > "Email verified".
3. Sign in with the new account > **Waiting for approval**.
4. Sign in as the Admin > **Users > Pending requests** > **Approve** (choose role and sites).
5. The new user receives "access approved" and can sign in.

Settings > Security > **Self-registration** switches between Off, Request access and Invite only.

## Limits on Vercel (good to know for the defence)

- Rate limits and lockout counters for unknown emails are kept in memory per function instance, so they are weaker on serverless (account lockout itself is stored in the database and is unaffected).
- No MQTT ingestion or Offline detection runs on Vercel. To show live machine data, run `npm run dev` (or `npm start`) on a computer with `DATABASE_URL` pointing at the same Neon database, plus the broker and the simulator.
