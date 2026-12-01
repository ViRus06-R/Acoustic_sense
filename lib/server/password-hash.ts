import { argon2, randomBytes, timingSafeEqual } from "node:crypto";
import bcrypt from "bcryptjs";

// argon2id via Node's built-in crypto (Node >= 24.7), OWASP-recommended minimum parameters.
// Stored in the standard PHC string format so any argon2 library can verify it later.
const PARAMS = { memory: 19456, passes: 2, parallelism: 1, tagLength: 32 } as const;

function argon2id(message: string, nonce: Buffer, p: { memory: number; passes: number; parallelism: number; tagLength: number }): Promise<Buffer> {
  return new Promise((resolve, reject) =>
    argon2("argon2id", { message, nonce, ...p }, (err, key) => (err ? reject(err) : resolve(key))),
  );
}

const b64 = (b: Buffer) => b.toString("base64").replace(/=+$/, "");

export async function hashPassword(pw: string): Promise<string> {
  const salt = randomBytes(16);
  const tag = await argon2id(pw, salt, PARAMS);
  return `$argon2id$v=19$m=${PARAMS.memory},t=${PARAMS.passes},p=${PARAMS.parallelism}$${b64(salt)}$${b64(tag)}`;
}

const PHC = /^\$argon2id\$v=19\$m=(\d+),t=(\d+),p=(\d+)\$([A-Za-z0-9+/]+)\$([A-Za-z0-9+/]+)$/;

/** Verifies argon2id hashes, and legacy bcrypt hashes (which are then flagged for rehashing). */
export async function verifyPasswordHash(pw: string, stored: string): Promise<{ ok: boolean; needsRehash: boolean }> {
  const m = PHC.exec(stored);
  if (m) {
    const [, mem, t, p, salt, tag] = m;
    const expected = Buffer.from(tag, "base64");
    const got = await argon2id(pw, Buffer.from(salt, "base64"), { memory: +mem, passes: +t, parallelism: +p, tagLength: expected.length });
    const ok = got.length === expected.length && timingSafeEqual(got, expected);
    return { ok, needsRehash: ok && (+mem !== PARAMS.memory || +t !== PARAMS.passes || +p !== PARAMS.parallelism) };
  }
  if (stored.startsWith("$2")) {
    const ok = await bcrypt.compare(pw, stored);
    return { ok, needsRehash: ok };
  }
  return { ok: false, needsRehash: false };
}

let dummy: Promise<string> | null = null;
/** Spends the same time as a real check, so response time does not reveal unknown emails. */
export async function dummyVerify(pw: string) {
  dummy ??= hashPassword("dummy-password-for-timing-only");
  await verifyPasswordHash(pw, await dummy);
}
