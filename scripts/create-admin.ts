/**
 * One-time bootstrap of the first Administrator (sign-up can never create an Admin).
 *
 *   npm run create-admin -- --email admin@wahplant.pk --name "Plant Admin"
 *
 * Refuses to run when an active Admin already exists (further Admins are approved or created in the app).
 * No password is passed on the command line (it would end up in shell history): the script prints a
 * single-use set-password link (valid 24 h) and also writes it to dev-mail/ like every other email.
 */
import { createHash, randomBytes } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { Pool } from "pg";
import { databaseUrl } from "../lib/server/env";
import { loadLocalEnvFile } from "./cli-env";
import { SCHEMA_SQL } from "../lib/server/schema.sql";

function arg(name: string) {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : undefined;
}

loadLocalEnvFile();

async function main() {
  const email = arg("email")?.trim().toLowerCase();
  const name = arg("name")?.trim();
  if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || !name || name.length < 2) {
    console.error('Usage: npm run create-admin -- --email you@example.com --name "Full Name"');
    process.exit(2);
  }
  const pool = new Pool({ connectionString: databaseUrl(), max: 1 });
  const c = await pool.connect();
  try {
    await c.query(SCHEMA_SQL);
    await c.query("BEGIN");
    await c.query("LOCK TABLE users IN SHARE ROW EXCLUSIVE MODE");
    const admins = await c.query<{ n: number }>("SELECT count(*)::int n FROM users WHERE role = 'admin' AND status = 'active'");
    if (admins.rows[0].n > 0) {
      await c.query("ROLLBACK");
      console.error(`[create-admin] refused: ${admins.rows[0].n} active Admin(s) already exist. Add more Admins from Users in the app.`);
      process.exit(1);
    }
    if ((await c.query("SELECT 1 FROM users WHERE lower(email) = lower($1)", [email])).rowCount) {
      await c.query("ROLLBACK");
      console.error("[create-admin] refused: a user with this email already exists.");
      process.exit(1);
    }
    const u = await c.query<{ id: number }>(
      "INSERT INTO users(name, email, role, status, created_via, email_verified_at) VALUES ($1,$2,'admin','active','cli', now()) RETURNING id",
      [name, email],
    );
    const raw = randomBytes(32).toString("base64url");
    await c.query("INSERT INTO email_tokens(user_id, type, token_hash, expires_at) VALUES ($1,'set_password',$2, now() + interval '24 hours')", [
      u.rows[0].id,
      createHash("sha256").update(raw).digest("hex"),
    ]);
    await c.query("INSERT INTO audit_log(user_id, user_name, action, target, details) VALUES (NULL, 'CLI', 'user.first_admin_created', $1, $2)", [
      email,
      JSON.stringify({ via: "create-admin" }),
    ]);
    await c.query("COMMIT");
    const link = `${process.env.APP_URL ?? "http://localhost:3000"}/set-password?token=${raw}`;
    const dir = path.join(process.cwd(), "dev-mail");
    await mkdir(dir, { recursive: true });
    const file = path.join(dir, `${new Date().toISOString().replace(/[:.]/g, "-")}-first-admin.eml`);
    await writeFile(
      file,
      `To: ${email}\r\nSubject: Set your Acoustic Sense Admin password\r\n\r\nHello ${name},\r\n\r\nSet your password with this one-time link (valid 24 hours):\r\n${link}\r\n`,
      "utf8",
    );
    console.log(`[create-admin] Admin created for ${email}.`);
    console.log(`[create-admin] Open this one-time link within 24 hours to set the password:\n\n  ${link}\n`);
  } catch (e) {
    await c.query("ROLLBACK").catch(() => {});
    console.error("[create-admin] failed:", (e as Error).message);
    process.exitCode = 1;
  } finally {
    c.release();
    await pool.end();
  }
}

main();
