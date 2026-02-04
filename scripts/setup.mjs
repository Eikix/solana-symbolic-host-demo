import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

import { createKeyPairFromPrivateKeyBytes, getAddressCodec } from "@solana/kit";

function ensureDir(path) {
  mkdirSync(path, { recursive: true });
}

function readJson(path) {
  return JSON.parse(readFileSync(path, "utf8"));
}

function writeJson(path, value) {
  ensureDir(dirname(path));
  writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`, "utf8");
}

function readKeypairBytes(path) {
  const secretKey = Uint8Array.from(readJson(path));
  if (secretKey.length !== 64) {
    throw new Error(`invalid keypair length for ${path}: ${secretKey.length}`);
  }
  return secretKey;
}

async function createKeypairBytes() {
  const seed = new Uint8Array(32);
  crypto.getRandomValues(seed);
  const kp = await createKeyPairFromPrivateKeyBytes(seed, true);
  const publicKeyBytes = new Uint8Array(
    await crypto.subtle.exportKey("raw", kp.publicKey),
  );
  const secretKey = new Uint8Array(64);
  secretKey.set(seed, 0);
  secretKey.set(publicKeyBytes, 32);
  return secretKey;
}

async function ensureKeypairBytes(path) {
  if (existsSync(path)) return readKeypairBytes(path);
  const secretKey = await createKeypairBytes();
  writeJson(path, Array.from(secretKey));
  return secretKey;
}

const { decode: bytesToAddress } = getAddressCodec();
function pubkeyFromKeypairBytes(bytes) {
  return bytesToAddress(bytes.slice(32));
}

function readText(path) {
  return readFileSync(path, "utf8");
}

function replaceOrThrow(contents, pattern, replacement) {
  const re = new RegExp(pattern.source, pattern.flags);
  if (!re.test(contents)) {
    throw new Error(`pattern not found: ${pattern}`);
  }
  return contents.replace(pattern, replacement);
}

function patchFile(path, patcher) {
  const prev = readFileSync(path, "utf8");
  const next = patcher(prev);
  if (next !== prev) writeFileSync(path, next, "utf8");
}

async function main() {
  const root = process.cwd();

  // Keys are local-only; never committed.
  const demoKeysDir = join(root, ".demo", "keys");
  ensureDir(demoKeysDir);

  const admin = await ensureKeypairBytes(join(demoKeysDir, "admin.json"));
  const coprocessor = await ensureKeypairBytes(
    join(demoKeysDir, "coprocessor.json"),
  );

  // Program deploy keypair (local only).
  const deployKeypairPath = join(root, "target", "deploy", "calculator_host-keypair.json");
  const programBytes = await ensureKeypairBytes(deployKeypairPath);
  const programId = pubkeyFromKeypairBytes(programBytes);

  patchFile(join(root, "programs", "calculator-host", "src", "lib.rs"), (c) =>
    replaceOrThrow(c, /declare_id!\\(\"[^\"]+\"\\);/g, `declare_id!(\"${programId}\");`),
  );

  patchFile(join(root, "Anchor.toml"), (c) =>
    replaceOrThrow(
      c,
      /calculator_host\\s*=\\s*\"[^\"]+\"/g,
      `calculator_host = \"${programId}\"`,
    ),
  );

  patchFile(join(root, "sdk", "src", "constants.ts"), (c) =>
    replaceOrThrow(
      c,
      /export const PROGRAM_ID\\s*=\\s*\"[^\"]+\";/g,
      `export const PROGRAM_ID = \"${programId}\";`,
    ),
  );

  console.log(`program_id: ${programId}`);
  console.log(`admin: ${pubkeyFromKeypairBytes(admin)}`);
  console.log(`coprocessor: ${pubkeyFromKeypairBytes(coprocessor)}`);
  console.log("setup complete");
}

main();
