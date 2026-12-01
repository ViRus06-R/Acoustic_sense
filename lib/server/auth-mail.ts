import { appUrl, mailer } from "./mailer";
import { issueEmailToken } from "./email-tokens";

// All account emails in one place. Links carry single-use tokens; only their hashes are stored.

type To = { id: number; name: string; email: string };
const sign = "\n\n- Acoustic Sense\nThis is an automated message. Access to Acoustic Sense is logged.";

export async function sendVerifyEmail(u: To) {
  const { raw, hours } = await issueEmailToken(u.id, "verify");
  return mailer().send({
    to: u.email,
    subject: "Verify your email for Acoustic Sense",
    text: `Hello ${u.name},\n\nYou requested access to Acoustic Sense. Confirm your email address with this link (valid for ${hours} hours, single use):\n${appUrl(`/verify-email?token=${raw}`)}\n\nAfter you verify, an administrator reviews your request. If you did not request access, ignore this email.${sign}`,
  });
}

/** Sent instead of a verification email when someone signs up with an address that already has an account. */
export async function sendAlreadyRegistered(u: To) {
  return mailer().send({
    to: u.email,
    subject: "You already have an Acoustic Sense account",
    text: `Hello ${u.name},\n\nSomeone (hopefully you) tried to request access to Acoustic Sense with this email address, but an account already exists.\n\nSign in: ${appUrl("/login")}\nForgot your password? ${appUrl("/forgot-password")}\n\nIf this was not you, you can ignore this email. Your account has not changed.${sign}`,
  });
}

export async function sendResetLink(u: To) {
  const { raw, hours } = await issueEmailToken(u.id, "reset");
  return mailer().send({
    to: u.email,
    subject: "Reset your Acoustic Sense password",
    text: `Hello ${u.name},\n\nUse this link to reset your password. It expires in ${hours} hour${hours === 1 ? "" : "s"} and can be used once:\n${appUrl(`/reset-password?token=${raw}`)}\n\nIf you did not request this, you can ignore this email.${sign}`,
  });
}

export async function sendSetPasswordLink(u: To, reason: "created" | "admin_reset") {
  const { raw, hours } = await issueEmailToken(u.id, "set_password");
  const intro =
    reason === "created"
      ? `An administrator created an Acoustic Sense account for you.\nSet your password with this one-time link (expires in ${hours} hours):`
      : `An administrator reset your password. Choose a new one with this one-time link (expires in ${hours} hours):`;
  return mailer().send({
    to: u.email,
    subject: reason === "created" ? "Welcome to Acoustic Sense - set your password" : "Reset your Acoustic Sense password",
    text: `Hello ${u.name},\n\n${intro}\n${appUrl(`/set-password?token=${raw}`)}${sign}`,
  });
}

export async function sendApproved(u: To, roleLabel: string, sites: string[]) {
  return mailer().send({
    to: u.email,
    subject: "Your Acoustic Sense access was approved",
    text: `Hello ${u.name},\n\nGood news: an administrator approved your access request.\n\nRole: ${roleLabel}\nSites: ${sites.length ? sites.join(", ") : "All sites"}\n\nSign in: ${appUrl("/login")}${sign}`,
  });
}

export async function sendRejected(u: To, reason: string | null) {
  return mailer().send({
    to: u.email,
    subject: "Your Acoustic Sense access request",
    text: `Hello ${u.name},\n\nThank you for your interest in Acoustic Sense. After review, an administrator was not able to approve your access request at this time.${reason ? `\n\nNote from the administrator: ${reason}` : ""}\n\nIf you believe this is a mistake, please contact your site administrator.${sign}`,
  });
}

export async function sendNewRequestToAdmin(admin: To, applicant: { name: string; email: string; note: string; sites: string[] }) {
  return mailer().send({
    to: admin.email,
    subject: `[Acoustic Sense] New access request: ${applicant.name}`,
    text: `Hello ${admin.name},\n\n${applicant.name} <${applicant.email}> verified their email and is waiting for approval.\nRequested sites: ${applicant.sites.join(", ") || "none"}\nNote: ${applicant.note || "-"}\n\nReview: ${appUrl("/users?tab=requests")}${sign}`,
  });
}
