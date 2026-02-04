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

function extractAnchorProgramId(anchorToml) {
  const m = anchorToml.match(/calculator_host\\s*=\\s*\"([^\"]+)\"/);
  if (!m) throw new Error("could not parse program id from Anchor.toml");
  return m[1];
}

function extractDeclareId(libRs) {
  const m = libRs.match(/declare_id!\\(\"([^\"]+)\"\\);/);
  if (!m) throw new Error('could not parse declare_id!("...") from lib.rs');
  return m[1];
}

function extractSdkProgramId(constantsTs) {
  const m = constantsTs.match(/export const PROGRAM_ID\\s*=\\s*\"([^\"]+)\";/);
  if (!m) throw new Error("could not parse PROGRAM_ID from sdk constants");
  return m[1];
}

function copyFileIfDifferent(src, dst) {
  const srcBuf = readFileSync(src);
  if (existsSync(dst)) {
    const dstBuf = readFileSync(dst);
    if (Buffer.compare(srcBuf, dstBuf) === 0) return false;
  }
  ensureDir(dirname(dst));
  writeFileSync(dst, srcBuf);
  return true;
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

  // Program deploy keypair is committed (demo convenience) and copied into
  // Anchor's default `target/deploy/` location.
  const committedProgramKeypairPath = join(
    root,
    "programs",
    "calculator-host",
    "program-keypair.json",
  );
  if (!existsSync(committedProgramKeypairPath)) {
    throw new Error(
      `missing ${committedProgramKeypairPath}; expected committed program keypair for the demo`,
    );
  }
  const programKeypairBytes = readKeypairBytes(committedProgramKeypairPath);
  const programIdFromKeypair = pubkeyFromKeypairBytes(programKeypairBytes);

  const anchorToml = readText(join(root, "Anchor.toml"));
  const libRs = readText(join(root, "programs", "calculator-host", "src", "lib.rs"));
  const sdkConstants = readText(join(root, "sdk", "src", "constants.ts"));

  const anchorProgramId = extractAnchorProgramId(anchorToml);
  const declareId = extractDeclareId(libRs);
  const sdkProgramId = extractSdkProgramId(sdkConstants);

  const expected = programIdFromKeypair;
  const mismatches = [
    anchorProgramId !== expected ? `Anchor.toml=${anchorProgramId}` : null,
    declareId !== expected ? `declare_id=${declareId}` : null,
    sdkProgramId !== expected ? `sdk PROGRAM_ID=${sdkProgramId}` : null,
  ].filter(Boolean);

  if (mismatches.length > 0) {
    throw new Error(
      [
        "program id mismatch:",
        `expected (from programs/calculator-host/program-keypair.json)=${expected}`,
        ...mismatches.map((m) => `- ${m}`),
      ].join("\n"),
    );
  }

  const deployKeypairPath = join(
    root,
    "target",
    "deploy",
    "calculator_host-keypair.json",
  );
  const didCopy = copyFileIfDifferent(
    committedProgramKeypairPath,
    deployKeypairPath,
  );

  console.log(`program_id: ${expected}`);
  console.log(`admin: ${pubkeyFromKeypairBytes(admin)}`);
  console.log(`coprocessor: ${pubkeyFromKeypairBytes(coprocessor)}`);
  if (didCopy) console.log(`synced deploy keypair -> ${deployKeypairPath}`);
  console.log("setup complete");
}

main();
