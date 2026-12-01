import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { maskEmail } from "./audit";

export interface Mail {
  to: string;
  subject: string;
  text: string;
}

/** Email transport. Chosen by mailer(): SMTP when SMTP_HOST is set, otherwise the local dev mailbox. */
export interface Mailer {
  send(mail: Mail): Promise<{ id: string; file?: string }>;
}

export const DEV_MAIL_DIR = path.join(process.cwd(), "dev-mail");
const FROM = () => process.env.MAIL_FROM || "Acoustic Sense <no-reply@acousticsense.local>";

/** Local development: writes each email to dev-mail/*.eml (the link is only in the file, never in logs). */
class DevMailer implements Mailer {
  async send(mail: Mail) {
    const id = `${new Date().toISOString().replace(/[:.]/g, "-")}-${Math.random().toString(36).slice(2, 8)}`;
    const eml = [`From: ${FROM()}`, `To: ${mail.to}`, `Subject: ${mail.subject}`, `Date: ${new Date().toUTCString()}`, `Content-Type: text/plain; charset=utf-8`, ``, mail.text, ``].join("\r\n");
    await mkdir(DEV_MAIL_DIR, { recursive: true });
    const file = path.join(DEV_MAIL_DIR, `${id}.eml`);
    await writeFile(file, eml, "utf8");
    console.log(`[dev-mail] to ${maskEmail(mail.to)} . "${mail.subject}" -> dev-mail/${id}.eml`);
    return { id, file };
  }
}

/** Real delivery over SMTP (Gmail app password, Brevo, Resend, SendGrid, Mailgun, ...). */
class SmtpMailer implements Mailer {
  private transport: Promise<import("nodemailer").Transporter>;
  constructor() {
    this.transport = import("nodemailer").then((nm) =>
      nm.createTransport({
        host: process.env.SMTP_HOST,
        port: Number(process.env.SMTP_PORT || 587),
        secure: process.env.SMTP_SECURE === "true" || process.env.SMTP_PORT === "465",
        auth: process.env.SMTP_USER ? { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS } : undefined,
      }),
    );
  }
  async send(mail: Mail) {
    const info = await (await this.transport).sendMail({ from: FROM(), to: mail.to, subject: mail.subject, text: mail.text });
    console.log(`[mail] sent to ${maskEmail(mail.to)} . "${mail.subject}"`);
    return { id: String(info.messageId ?? Date.now()) };
  }
}

/**
 * Serverless without SMTP (read-only disk): nothing can be delivered. Logs a warning (never the link,
 * which contains a token) so the deployment problem is visible in the Vercel logs.
 */
class UnconfiguredMailer implements Mailer {
  async send(mail: Mail) {
    console.warn(`[mail] NOT SENT to ${maskEmail(mail.to)} . "${mail.subject}": set SMTP_HOST, SMTP_USER, SMTP_PASS and MAIL_FROM`);
    return { id: "not-sent" };
  }
}

type G = typeof globalThis & { __asMailer?: Mailer };
const g = globalThis as G;
export function mailer(): Mailer {
  g.__asMailer ??= process.env.SMTP_HOST ? new SmtpMailer() : process.env.VERCEL ? new UnconfiguredMailer() : new DevMailer();
  return g.__asMailer;
}
/** Swap the transport (e.g. a capturing mailer in tests). */
export function setMailer(m: Mailer) {
  g.__asMailer = m;
}

/** Public base URL for links in emails: APP_URL, else the Vercel production domain, else localhost. */
export function baseUrl() {
  if (process.env.APP_URL) return process.env.APP_URL.replace(/\/$/, "");
  if (process.env.VERCEL_PROJECT_PRODUCTION_URL) return `https://${process.env.VERCEL_PROJECT_PRODUCTION_URL}`;
  if (process.env.VERCEL_URL) return `https://${process.env.VERCEL_URL}`;
  return "http://localhost:3000";
}
export function appUrl(p: string) {
  return `${baseUrl()}${p}`;
}
