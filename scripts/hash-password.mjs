// Prints the value for OPENREPLY_ADMIN_PASSWORD_HASH. Reads the password from
// the prompt, so it never lands in the shell history.
//   node scripts/hash-password.mjs
import { randomBytes, scryptSync } from "node:crypto";
import { createInterface } from "node:readline";

const rl = createInterface({ input: process.stdin, output: process.stderr });
rl.question("Senha: ", (password) => {
  rl.close();
  if (!password) {
    console.error("senha vazia");
    process.exit(1);
  }
  const salt = randomBytes(16);
  console.log(`scrypt:${salt.toString("hex")}:${scryptSync(password, salt, 64).toString("hex")}`);
});
