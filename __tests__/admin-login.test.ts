import { describe, expect, it } from "vitest";
import { checkAdminCredentials, hashPassword, isPasswordLoginEnabled, sessionCookieName } from "@/lib/admin-login";

const hash = hashPassword("senha certa");
const comHash = { OPENREPLY_ADMIN_EMAIL: "Dono@Exemplo.com", OPENREPLY_ADMIN_PASSWORD_HASH: hash };
const comTexto = { OPENREPLY_ADMIN_EMAIL: "dono@exemplo.com", OPENREPLY_ADMIN_PASSWORD: "senha certa" };

describe("password sign-in", () => {
  it("is off without the env vars", () => {
    expect(isPasswordLoginEnabled({})).toBe(false);
    expect(isPasswordLoginEnabled({ OPENREPLY_ADMIN_EMAIL: "a@b.com" })).toBe(false);
    expect(checkAdminCredentials("dono@exemplo.com", "senha certa", {})).toBe(false);
  });

  it("accepts the right email and password, with the hash or the plain password", () => {
    expect(checkAdminCredentials(" DONO@exemplo.com ", "senha certa", comHash)).toBe(true);
    expect(checkAdminCredentials("dono@exemplo.com", "senha certa", comTexto)).toBe(true);
  });

  it("refuses a wrong password, a wrong email, an empty password and a malformed hash", () => {
    expect(checkAdminCredentials("dono@exemplo.com", "senha errada", comHash)).toBe(false);
    expect(checkAdminCredentials("outro@exemplo.com", "senha certa", comHash)).toBe(false);
    expect(checkAdminCredentials("dono@exemplo.com", "", comTexto)).toBe(false);
    const quebrado = { ...comHash, OPENREPLY_ADMIN_PASSWORD_HASH: "scrypt:zz" };
    expect(checkAdminCredentials("dono@exemplo.com", "senha certa", quebrado)).toBe(false);
  });

  it("names the cookie Auth.js reads", () => {
    expect(sessionCookieName(true)).toBe("__Secure-authjs.session-token");
    expect(sessionCookieName(false)).toBe("authjs.session-token");
  });
});
