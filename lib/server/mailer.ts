import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { maskEmail } from "./audit";

export interface Mail {
  to: string;
  subject: string;
  text: string;
}

/** Plug a real SMTP provider in by implementing this interface and returning it from mailer(). */
export interface Mailer {
  send(mail: Mail): Promise<{ id: string; file?: string }>;
}

export const DEV_MAIL_DIR = path.join(process.cwd(), "dev-mail");

class DevMailer implements Mailer {
  async send(mail: Mail) {
    const id = `${new Date().toISOString().replace(/[:.]/g, "-")}-${Math.random().toString(36).slice(2, 8)}`;
    const eml = [
      `From: Acoustic Sense <no-reply@acousticsense.local>`,
      `To: ${mail.to}`,
      `Subject: ${mail.subject}`,
      `Date: ${new Date().toUTCString()}`,
      `Content-Type: text/plain; charset=utf-8`,
      ``,
      mail.text,
      ``,
    ].join("\r\n");
    await mkdir(DEV_MAIL_DIR, { recursive: true });
    const file = path.join(DEV_MAIL_DIR, `${id}.eml`);
    await writeFile(file, eml, "utf8");
    // Application logs never contain tokens or full addresses: the body (with any link) is only in the .eml file.
    console.log(`[dev-mail] to ${maskEmail(mail.to)} . "${mail.subject}" -> dev-mail/${id}.eml`);
    return { id, file };
  }
}

type G = typeof globalThis & { __asMailer?: Mailer };
const g = globalThis as G;
export function mailer(): Mailer {
  g.__asMailer ??= new DevMailer();
  return g.__asMailer;
}
/** Swap the transport (a real SMTP provider, or a capturing mailer in tests). */
export function setMailer(m: Mailer) {
  g.__asMailer = m;
}

export function appUrl(p: string) {
  return `${process.env.APP_URL ?? "http://localhost:3000"}${p}`;
}
