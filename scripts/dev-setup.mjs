#!/usr/bin/env node
/**
 * Prepare a local development environment. Safe to run again: existing keys are kept.
 *
 * Writes (all ignored by git):
 *   .dev/pool-identity.txt   private key of the local audio pool (age identity)
 *   .dev/worker-token.txt    bearer token for the local worker
 *   apps/api/.dev.vars       the pool's public key, for `wrangler dev`
 * and applies migrations to the local D1 database and registers the worker token's hash.
 */
import { execFileSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const api = join(root, "apps/api");
// The age library is a dependency of the client package, not of the repository root.
const require = createRequire(join(root, "packages/client/package.json"));
const { generateX25519Identity, identityToRecipient } = await import(require.resolve("age-encryption"));

mkdirSync(join(root, ".dev"), { recursive: true });
const secret = (name, make) => {
  const path = join(root, ".dev", name);
  if (!existsSync(path)) writeFileSync(path, make() + "\n", { mode: 0o600 });
  return readFileSync(path, "utf8").trim();
};
const identityPath = join(root, ".dev/pool-identity.txt");
if (!existsSync(identityPath)) writeFileSync(identityPath, (await generateX25519Identity()) + "\n", { mode: 0o600 });
const identity = readFileSync(identityPath, "utf8").trim();
const recipient = await identityToRecipient(identity);
const token = secret("worker-token.txt", () => randomBytes(32).toString("base64url"));

writeFileSync(join(api, ".dev.vars"), `AUDIO_RECIPIENTS="${recipient}"\nDEV_ORIGIN="http://localhost:5173"\n`);

const wrangler = (...args) => execFileSync("pnpm", ["exec", "wrangler", ...args], { cwd: api, stdio: ["ignore", "pipe", "inherit"] });
wrangler("d1", "migrations", "apply", "DB", "--local", "--env", "dev");
const tokenHash = createHash("sha256").update(token).digest("hex");
wrangler("d1", "execute", "DB", "--local", "--env", "dev", "--command",
  `INSERT INTO workers (id, token_hash) VALUES ('local', '${tokenHash}') ON CONFLICT (id) DO UPDATE SET token_hash = excluded.token_hash`);

console.log(`Local environment ready.\n  audio pool recipient: ${recipient}\n  secrets: .dev/ (not committed)`);
