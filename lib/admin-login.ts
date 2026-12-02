import { randomBytes, scryptSync, timingSafeEqual } from "node:crypto";

/**
 * Password sign-in for a private, single-owner instance.
 *
 * The magic link asked for an email on every visit: the session cookie was
 * created in whatever browser opened the link (Safari, the Gmail in-app
 * browser), not in the one the owner uses. A password typed on the login page
 * creates the session where it is typed.
 *
 * Off unless OPENREPLY_ADMIN_EMAIL and one of OPENREPLY_ADMIN_PASSWORD_HASH
 * (preferred, `scrypt:<salt hex>:<hash hex>`) or OPENREPLY_ADMIN_PASSWORD
 * (plain text) are set. With neither, the login page is exactly as before.
 */
type Env = Record<string, string | undefined>;

export type AdminLoginConfig = { email: string; hash: string | null; plain: string | null };

export function adminLoginConfig(env: Env = process.env): AdminLoginConfig | null {
  const email = (env.OPENREPLY_ADMIN_EMAIL ?? "").trim().toLowerCase();
  const hash = (env.OPENREPLY_ADMIN_PASSWORD_HASH ?? "").trim() || null;
  const plain = env.OPENREPLY_ADMIN_PASSWORD ? env.OPENREPLY_ADMIN_PASSWORD : null;
  if (!email || (!hash && !plain)) return null;
  return { email, hash, plain };
}

export function isPasswordLoginEnabled(env: Env = process.env): boolean {
  return adminLoginConfig(env) !== null;
}

export function hashPassword(password: string): string {
  const salt = randomBytes(16);
  return `scrypt:${salt.toString("hex")}:${scryptSync(password, salt, 64).toString("hex")}`;
}

function sameBytes(a: Buffer, b: Buffer): boolean {
  return a.length === b.length && timingSafeEqual(a, b);
}

/**
 * True only for the configured email and password. The scrypt always runs, so
 * a wrong email takes as long as a wrong password.
 */
export function checkAdminCredentials(email: string, password: string, env: Env = process.env): boolean {
  const config = adminLoginConfig(env);
  if (!config || !password) return false;
  const emailOk = sameBytes(Buffer.from(email.trim().toLowerCase()), Buffer.from(config.email));

  let passwordOk = false;
  if (config.hash) {
    const parts = config.hash.split(":");
    if (parts.length === 3 && parts[0] === "scrypt" && /^[a-f0-9]+$/i.test(parts[1]) && /^[a-f0-9]+$/i.test(parts[2])) {
      const expected = Buffer.from(parts[2], "hex");
      const actual = scryptSync(password, Buffer.from(parts[1], "hex"), expected.length || 64);
      passwordOk = sameBytes(actual, expected);
    } else {
      scryptSync(password, "malformed", 64);
    }
  } else if (config.plain) {
    const salt = randomBytes(16);
    passwordOk = sameBytes(scryptSync(password, salt, 64), scryptSync(config.plain, salt, 64));
  }
  return emailOk && passwordOk;
}

/** Auth.js database sessions: 30 days, the library default. */
export const SESSION_MAX_AGE_SECONDS = 30 * 24 * 60 * 60;

/**
 * The cookie Auth.js reads for a database session. Over HTTPS it carries the
 * `__Secure-` prefix, which is what production serves.
 */
export function sessionCookieName(secure: boolean): string {
  return `${secure ? "__Secure-" : ""}authjs.session-token`;
}
