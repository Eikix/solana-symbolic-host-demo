import { readFileSync } from "node:fs";
import { join } from "node:path";

import {
  address,
  airdropFactory,
  createSolanaRpc,
  createSolanaRpcSubscriptions,
  devnet,
  getAddressCodec,
  lamports,
} from "@solana/kit";

const RPC_URL = process.env.RPC_URL ?? "http://127.0.0.1:8899";
const WS_URL = process.env.WS_URL ?? "ws://127.0.0.1:8900";
const SOL = BigInt(process.env.SOL ?? "10");

const LAMPORTS_PER_SOL = 1_000_000_000n;
const { decode: bytesToAddress } = getAddressCodec();

function readKeypairAddress(path) {
  const raw = JSON.parse(readFileSync(path, "utf8"));
  const bytes = Uint8Array.from(raw);
  if (bytes.length !== 64)
    throw new Error(`invalid keypair length for ${path}: ${bytes.length}`);
  return bytesToAddress(bytes.slice(32));
}

async function main() {
  const rpc = createSolanaRpc(devnet(RPC_URL));
  const rpcSubscriptions = createSolanaRpcSubscriptions(devnet(WS_URL));
  const airdrop = airdropFactory({ rpc, rpcSubscriptions });
  const root = process.cwd();

  const keysDir = join(root, ".demo", "keys");
  const admin = readKeypairAddress(join(keysDir, "admin.json"));
  const coprocessor = readKeypairAddress(join(keysDir, "coprocessor.json"));

  console.log(`airdropping ${SOL.toString()} SOL on ${RPC_URL}`);

  const amount = lamports(SOL * LAMPORTS_PER_SOL);

  const adminSig = await airdrop({
    commitment: "confirmed",
    recipientAddress: address(admin),
    lamports: amount,
  });
  console.log(`admin ${admin} airdrop tx=${adminSig}`);

  const copSig = await airdrop({
    commitment: "confirmed",
    recipientAddress: address(coprocessor),
    lamports: amount,
  });
  console.log(`coprocessor ${coprocessor} airdrop tx=${copSig}`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
