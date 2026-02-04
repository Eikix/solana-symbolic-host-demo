import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

import {
  AccountRole,
  address,
  appendTransactionMessageInstruction,
  assertIsTransactionWithBlockhashLifetime,
  createKeyPairFromPrivateKeyBytes,
  createSolanaRpc,
  createSolanaRpcSubscriptions,
  createTransactionMessage,
  devnet,
  getSignatureFromTransaction,
  pipe,
  sendAndConfirmTransactionFactory,
  setTransactionMessageLifetimeUsingBlockhash,
  signTransactionMessageWithSigners,
} from "@solana/kit";
import type { Address } from "@solana/kit";
import {
  type KeyPairSigner,
  createKeyPairSignerFromBytes,
  setTransactionMessageFeePayerSigner,
} from "@solana/kit";
import { WebSocketServer } from "ws";

import {
  DEFAULT_RPC_URL,
  DEFAULT_WS_URL,
  PROGRAM_ID,
  STATUS_FULFILLED,
  checkedAddI64,
  checkedMulI64,
  checkedSubI64,
  decodeConfigAccount,
  decodeResultAccount,
  encodeInitializeConfig,
  encodeSubmitResult,
  getConfigPda,
  getResultPda,
  handleFromBase58,
} from "@demo/sdk";

function repoRootFromCwd(cwd: string): string {
  // `pnpm -C coprocessor dev` -> cwd ends in /coprocessor
  return dirname(cwd);
}

function ensureDir(path: string) {
  mkdirSync(path, { recursive: true });
}

function readJson(path: string): unknown {
  return JSON.parse(readFileSync(path, "utf8"));
}

function writeJson(path: string, value: unknown) {
  ensureDir(dirname(path));
  writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`, "utf8");
}

function readKeypairBytes(path: string): Uint8Array {
  const raw = readJson(path) as number[];
  const bytes = Uint8Array.from(raw);
  if (bytes.length !== 64) {
    throw new Error(`invalid keypair length for ${path}: ${bytes.length}`);
  }
  return bytes;
}

async function createKeypairBytes(): Promise<Uint8Array> {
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

async function loadOrCreateSigner(path: string): Promise<KeyPairSigner> {
  if (existsSync(path))
    return await createKeyPairSignerFromBytes(readKeypairBytes(path));
  const bytes = await createKeypairBytes();
  writeJson(path, Array.from(bytes));
  return await createKeyPairSignerFromBytes(bytes);
}

function decodeBase64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

type WsMessage =
  | {
      type: "coprocessor.ready";
      ts: number;
      programId: string;
      coprocessor: string;
      rpcUrl: string;
    }
  | {
      type: "chain.event";
      ts: number;
      slot: number;
      signature: string;
      event: unknown;
    }
  | { type: "coprocessor.seen"; ts: number; handle: string }
  | { type: "coprocessor.compute"; ts: number; handle: string; result: string }
  | {
      type: "coprocessor.fulfill_sent";
      ts: number;
      handle: string;
      signature: string;
    };

function broadcast(wss: WebSocketServer, msg: WsMessage) {
  const payload = JSON.stringify(msg);
  for (const client of wss.clients) {
    if (client.readyState === client.OPEN) client.send(payload);
  }
}

async function ensureConfig(args: {
  rpc: ReturnType<typeof createSolanaRpc>;
  sendAndConfirmTransaction: ReturnType<
    typeof sendAndConfirmTransactionFactory
  >;
  programId: Address;
  admin: KeyPairSigner;
  coprocessor: KeyPairSigner;
}): Promise<Address> {
  const [configPda] = await getConfigPda(args.programId);
  const { value: info } = await args.rpc
    .getAccountInfo(configPda, { commitment: "confirmed", encoding: "base64" })
    .send();

  if (info) {
    const [dataB64, enc] = info.data;
    if (enc !== "base64") throw new Error(`unexpected encoding: ${enc}`);
    const cfg = decodeConfigAccount(decodeBase64ToBytes(dataB64));
    if (cfg.coprocessorPubkey !== args.coprocessor.address) {
      throw new Error(
        `config coprocessor mismatch: on-chain=${cfg.coprocessorPubkey} local=${args.coprocessor.address}`,
      );
    }
    return configPda;
  }

  console.log("config missing -> initializing");
  const ix = {
    programAddress: args.programId,
    accounts: [
      { address: configPda, role: AccountRole.WRITABLE },
      { address: args.admin.address, role: AccountRole.WRITABLE_SIGNER },
      {
        address: address("11111111111111111111111111111111"),
        role: AccountRole.READONLY,
      },
    ],
    data: encodeInitializeConfig({
      coprocessorPubkey: args.coprocessor.address,
    }),
  };

  const { value: latestBlockhash } = await args.rpc
    .getLatestBlockhash({ commitment: "confirmed" })
    .send();
  const txMessage = pipe(
    createTransactionMessage({ version: 0 }),
    (m) => setTransactionMessageFeePayerSigner(args.admin, m),
    (m) => setTransactionMessageLifetimeUsingBlockhash(latestBlockhash, m),
    (m) => appendTransactionMessageInstruction(ix, m),
  );
  const signedTx = await signTransactionMessageWithSigners(txMessage);
  assertIsTransactionWithBlockhashLifetime(signedTx);
  const sig = getSignatureFromTransaction(signedTx);
  await args.sendAndConfirmTransaction(signedTx, { commitment: "confirmed" });

  console.log(`config initialized tx=${sig}`);
  return configPda;
}

function parseCalcHostEvent(
  line: string,
): { name: string; fields: Record<string, string> } | null {
  const idx = line.indexOf("CALC_HOST_EVENT:");
  if (idx === -1) return null;

  const rest = line.slice(idx + "CALC_HOST_EVENT:".length).trim();
  const parts = rest.split(/\s+/);
  const name = parts[0];
  if (!name) return null;

  const fields: Record<string, string> = {};
  for (const p of parts.slice(1)) {
    const eq = p.indexOf("=");
    if (eq === -1) continue;
    const k = p.slice(0, eq);
    const v = p.slice(eq + 1);
    fields[k] = v;
  }

  return { name, fields };
}

function computeOffchain(op: string, a: bigint, b: bigint): bigint {
  switch (op) {
    case "ADD":
      return checkedAddI64(a, b);
    case "SUB":
      return checkedSubI64(a, b);
    case "MUL":
      return checkedMulI64(a, b);
    default:
      throw new Error(`unsupported op: ${op}`);
  }
}

async function main() {
  const programId = address(PROGRAM_ID);

  const root = repoRootFromCwd(process.cwd());
  const demoKeysDir = join(root, ".demo", "keys");
  ensureDir(demoKeysDir);
  const admin = await loadOrCreateSigner(join(demoKeysDir, "admin.json"));
  const coprocessor = await loadOrCreateSigner(
    join(demoKeysDir, "coprocessor.json"),
  );

  const rpc = createSolanaRpc(devnet(DEFAULT_RPC_URL));
  const rpcSubscriptions = createSolanaRpcSubscriptions(devnet(DEFAULT_WS_URL));
  const sendAndConfirmTransaction = sendAndConfirmTransactionFactory({
    rpc,
    rpcSubscriptions,
  });

  const wss = new WebSocketServer({ port: 8787 });
  const readyMsg: WsMessage = {
    type: "coprocessor.ready",
    ts: Date.now(),
    programId,
    coprocessor: coprocessor.address,
    rpcUrl: DEFAULT_RPC_URL,
  };

  wss.on("connection", (ws) => {
    ws.send(JSON.stringify(readyMsg));
  });

  broadcast(wss, readyMsg);

  const configPda = await ensureConfig({
    rpc,
    sendAndConfirmTransaction,
    programId,
    admin,
    coprocessor,
  });
  console.log(`config_pda=${configPda}`);

  const inFlight = new Set<string>();

  const abortController = new AbortController();
  const notifications = await rpcSubscriptions
    .logsNotifications({ mentions: [programId] }, { commitment: "confirmed" })
    .subscribe({ abortSignal: abortController.signal });

  (async () => {
    try {
      for await (const n of notifications) {
        if (n.value.err) continue;

        for (const line of n.value.logs) {
          const parsed = parseCalcHostEvent(line);
          if (!parsed) continue;

          if (parsed.name === "OpRequested") {
            const handle = parsed.fields.handle;
            const requester = parsed.fields.requester;
            const op = parsed.fields.op ?? "ADD";
            const a = parsed.fields.a;
            const b = parsed.fields.b;
            const nonce = parsed.fields.nonce;
            if (
              !handle ||
              !requester ||
              a === undefined ||
              b === undefined ||
              nonce === undefined
            )
              continue;

            broadcast(wss, {
              type: "chain.event",
              ts: Date.now(),
              slot: Number(n.context.slot),
              signature: n.value.signature,
              event: {
                name: "OpRequested",
                handle,
                requester,
                op,
                a,
                b,
                nonce,
              },
            });

            if (inFlight.has(handle)) continue;
            inFlight.add(handle);
            broadcast(wss, {
              type: "coprocessor.seen",
              ts: Date.now(),
              handle,
            });

            try {
              const handleBytes = handleFromBase58(handle);
              const [resultPda] = await getResultPda(programId, handleBytes);
              const { value: resultInfo } = await rpc
                .getAccountInfo(resultPda, {
                  commitment: "confirmed",
                  encoding: "base64",
                })
                .send();

              if (!resultInfo) {
                console.warn(
                  `missing result account for handle=${handle} pda=${resultPda}`,
                );
                continue;
              }

              const [dataB64, enc] = resultInfo.data;
              if (enc !== "base64")
                throw new Error(`unexpected encoding: ${enc}`);
              const resultAccount = decodeResultAccount(
                decodeBase64ToBytes(dataB64),
              );
              if (resultAccount.status === STATUS_FULFILLED) continue;

              const computed = computeOffchain(op, BigInt(a), BigInt(b));
              broadcast(wss, {
                type: "coprocessor.compute",
                ts: Date.now(),
                handle,
                result: computed.toString(),
              });

              const ix = {
                programAddress: programId,
                accounts: [
                  { address: configPda, role: AccountRole.READONLY },
                  { address: resultPda, role: AccountRole.WRITABLE },
                  {
                    address: coprocessor.address,
                    role: AccountRole.READONLY_SIGNER,
                  },
                ],
                data: encodeSubmitResult({
                  handle: handleBytes,
                  result: computed,
                }),
              };

              const { value: latestBlockhash } = await rpc
                .getLatestBlockhash({ commitment: "confirmed" })
                .send();
              const txMessage = pipe(
                createTransactionMessage({ version: 0 }),
                (m) => setTransactionMessageFeePayerSigner(coprocessor, m),
                (m) =>
                  setTransactionMessageLifetimeUsingBlockhash(
                    latestBlockhash,
                    m,
                  ),
                (m) => appendTransactionMessageInstruction(ix, m),
              );
              const signedTx =
                await signTransactionMessageWithSigners(txMessage);
              assertIsTransactionWithBlockhashLifetime(signedTx);
              const sig = getSignatureFromTransaction(signedTx);
              await sendAndConfirmTransaction(signedTx, {
                commitment: "confirmed",
              });

              console.log(`fulfilled handle=${handle} sig=${sig}`);
              broadcast(wss, {
                type: "coprocessor.fulfill_sent",
                ts: Date.now(),
                handle,
                signature: sig,
              });
            } catch (e) {
              console.error(`coprocessor error for handle=${handle}`, e);
            } finally {
              inFlight.delete(handle);
            }
          }

          if (parsed.name === "OpFulfilled") {
            const handle = parsed.fields.handle;
            const result = parsed.fields.result;
            if (!handle || result === undefined) continue;
            broadcast(wss, {
              type: "chain.event",
              ts: Date.now(),
              slot: Number(n.context.slot),
              signature: n.value.signature,
              event: { name: "OpFulfilled", handle, result },
            });
          }
        }
      }
    } catch (e) {
      if (abortController.signal.aborted) return;
      console.error("log subscription error", e);
    }
  })();

  console.log("coprocessor listening for OpRequested logs...");
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
