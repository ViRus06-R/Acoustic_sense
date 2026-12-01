export interface PasswordPolicy {
  minLength: number;
  requireNumber: boolean;
  requireSymbol: boolean;
}

/** Hard floor: the configured minimum can be raised but never set below 10. */
export const MIN_PASSWORD_LENGTH = 10;
export const DEFAULT_POLICY: PasswordPolicy = { minLength: MIN_PASSWORD_LENGTH, requireNumber: true, requireSymbol: true };

/** Small blocklist of the most common passwords and base words (checked case-insensitively). */
export const COMMON_PASSWORDS = new Set([
  "password", "passw0rd", "p@ssword", "p@ssw0rd", "123456", "1234567", "12345678", "123456789", "1234567890", "0123456789",
  "qwerty", "qwertyuiop", "qwerty123", "asdfgh", "asdfghjkl", "zxcvbnm", "abc123", "abcdef", "iloveyou", "letmein", "welcome",
  "admin", "administrator", "root", "user", "guest", "login", "master", "monkey", "dragon", "football", "baseball", "cricket",
  "pakistan", "islamabad", "lahore", "karachi", "princess", "sunshine", "shadow", "superman", "batman", "trustno1", "freedom",
  "whatever", "starwars", "secret", "changeme", "default", "test", "testing", "access", "hello", "computer", "internet", "michael",
  "charlie", "jordan", "liverpool", "chelsea", "arsenal", "summer", "winter", "spring", "autumn", "january", "february", "october",
  "november", "december", "acousticsense", "acoustic", "comsats", "factory", "maintenance", "engineer", "company", "office",
  "1q2w3e4r", "1qaz2wsx", "zaq12wsx", "aa123456", "111111", "000000", "121212", "654321", "666666", "696969", "777777", "888888",
  "987654321", "qazwsx", "passpass", "loveyou", "mustang", "killer", "pepper", "hunter", "ranger", "buster", "soccer", "hockey",
]);

export interface PolicyRule {
  id: string;
  label: string;
  ok: boolean;
}

export interface PolicyContext {
  email?: string;
  name?: string;
}

function personalTokens(ctx?: PolicyContext): string[] {
  if (!ctx) return [];
  const local = (ctx.email ?? "").toLowerCase().split("@")[0] ?? "";
  const parts = [...local.split(/[._+\-\s]+/), local, ...(ctx.name ?? "").toLowerCase().split(/\s+/)];
  return [...new Set(parts.filter((p) => p.length >= 3))];
}

export function isCommonPassword(pw: string): boolean {
  const lower = pw.toLowerCase();
  if (COMMON_PASSWORDS.has(lower)) return true;
  // "Password123!" -> "password": a common word padded with digits/symbols is still common.
  const letters = lower.replace(/[^a-z]/g, "");
  const digits = lower.replace(/[^0-9]/g, "");
  return (letters.length >= 4 && COMMON_PASSWORDS.has(letters)) || (letters.length === 0 && COMMON_PASSWORDS.has(digits));
}

export function checkPasswordPolicy(pw: string, policy: PasswordPolicy, ctx?: PolicyContext): { ok: boolean; rules: PolicyRule[] } {
  const min = Math.max(MIN_PASSWORD_LENGTH, policy.minLength);
  const rules: PolicyRule[] = [{ id: "len", label: `At least ${min} characters`, ok: pw.length >= min }];
  if (policy.requireNumber) rules.push({ id: "num", label: "Contains a number", ok: /\d/.test(pw) });
  if (policy.requireSymbol) rules.push({ id: "sym", label: "Contains a symbol", ok: /[^A-Za-z0-9]/.test(pw) });
  rules.push({ id: "common", label: "Not a common password", ok: pw.length > 0 && !isCommonPassword(pw) });
  const personal = personalTokens(ctx);
  if (personal.length) {
    const lower = pw.toLowerCase();
    rules.push({ id: "personal", label: "Does not contain your name or email", ok: pw.length > 0 && !personal.some((t) => lower.includes(t)) });
  }
  rules.push({ id: "max", label: "At most 128 characters", ok: pw.length <= 128 });
  return { ok: rules.every((r) => r.ok), rules };
}

/** First failing rule, for server error messages. */
export function policyError(pw: string, policy: PasswordPolicy, ctx?: PolicyContext): string | null {
  const r = checkPasswordPolicy(pw, policy, ctx);
  return r.ok ? null : r.rules.find((x) => !x.ok)!.label;
}

/** 0 (very weak) .. 4 (strong) */
export function passwordStrength(pw: string): { score: 0 | 1 | 2 | 3 | 4; label: string } {
  let s = 0;
  if (pw.length >= 8) s++;
  if (pw.length >= 12) s++;
  if (/[a-z]/.test(pw) && /[A-Z]/.test(pw)) s++;
  if (/\d/.test(pw)) s++;
  if (/[^A-Za-z0-9]/.test(pw)) s++;
  if (/^(.)\1+$/.test(pw) || isCommonPassword(pw) || /password|12345|qwerty/i.test(pw)) s = Math.min(s, 1);
  const score = Math.min(4, Math.max(0, s - 1)) as 0 | 1 | 2 | 3 | 4;
  return { score, label: ["Very weak", "Weak", "Fair", "Good", "Strong"][score] };
}
