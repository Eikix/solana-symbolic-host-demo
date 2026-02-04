import { sha256 } from "@noble/hashes/sha256";
import bs58 from "bs58";

import { concatBytes, i64ToLeBytes, u64ToLeBytes } from "./codec";
import {
  HANDLE_DOMAIN,
  OP_ADD,
  OP_MUL,
  OP_SUB,
  type OpCode,
} from "./constants";

export type DerivedHandle = {
  bytes: Uint8Array; // 32 bytes
  base58: string;
};

export function deriveOpHandle(args: {
  op: OpCode;
  a: bigint;
  b: bigint;
  nonce: bigint;
  requester: string;
  programId: string;
}): DerivedHandle {
  const bytes = sha256(
    concatBytes(
      new TextEncoder().encode(HANDLE_DOMAIN),
      new Uint8Array([args.op]),
      i64ToLeBytes(args.a),
      i64ToLeBytes(args.b),
      bs58.decode(args.requester),
      u64ToLeBytes(args.nonce),
      bs58.decode(args.programId),
    ),
  );

  return {
    bytes,
    base58: bs58.encode(bytes),
  };
}

export function deriveAddHandle(args: {
  a: bigint;
  b: bigint;
  nonce: bigint;
  requester: string;
  programId: string;
}): DerivedHandle {
  return deriveOpHandle({ ...args, op: OP_ADD });
}

export function deriveSubHandle(args: {
  a: bigint;
  b: bigint;
  nonce: bigint;
  requester: string;
  programId: string;
}): DerivedHandle {
  return deriveOpHandle({ ...args, op: OP_SUB });
}

export function deriveMulHandle(args: {
  a: bigint;
  b: bigint;
  nonce: bigint;
  requester: string;
  programId: string;
}): DerivedHandle {
  return deriveOpHandle({ ...args, op: OP_MUL });
}

export function handleFromBase58(handleB58: string): Uint8Array {
  const bytes = bs58.decode(handleB58);
  if (bytes.length !== 32)
    throw new Error(`invalid handle length: ${bytes.length}`);
  return bytes;
}

export function handleToBase58(handleBytes: Uint8Array): string {
  if (handleBytes.length !== 32)
    throw new Error(`invalid handle length: ${handleBytes.length}`);
  return bs58.encode(handleBytes);
}
