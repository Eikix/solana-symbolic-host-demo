import bs58 from "bs58";

import { anchorDiscriminator } from "./anchor";
import { concatBytes, i64ToLeBytes, u64ToLeBytes } from "./codec";

export function encodeInitializeConfig(args: {
  coprocessorPubkey: string;
}): Uint8Array {
  return concatBytes(
    anchorDiscriminator("global", "initialize_config"),
    bs58.decode(args.coprocessorPubkey),
  );
}

export function encodeRequestAdd(args: {
  a: bigint;
  b: bigint;
  nonce: bigint;
  handle: Uint8Array; // 32 bytes
}): Uint8Array {
  if (args.handle.length !== 32) throw new Error("handle must be 32 bytes");
  return concatBytes(
    anchorDiscriminator("global", "request_add"),
    i64ToLeBytes(args.a),
    i64ToLeBytes(args.b),
    u64ToLeBytes(args.nonce),
    args.handle,
  );
}

export function encodeRequestSub(args: {
  a: bigint;
  b: bigint;
  nonce: bigint;
  handle: Uint8Array; // 32 bytes
}): Uint8Array {
  if (args.handle.length !== 32) throw new Error("handle must be 32 bytes");
  return concatBytes(
    anchorDiscriminator("global", "request_sub"),
    i64ToLeBytes(args.a),
    i64ToLeBytes(args.b),
    u64ToLeBytes(args.nonce),
    args.handle,
  );
}

export function encodeRequestMul(args: {
  a: bigint;
  b: bigint;
  nonce: bigint;
  handle: Uint8Array; // 32 bytes
}): Uint8Array {
  if (args.handle.length !== 32) throw new Error("handle must be 32 bytes");
  return concatBytes(
    anchorDiscriminator("global", "request_mul"),
    i64ToLeBytes(args.a),
    i64ToLeBytes(args.b),
    u64ToLeBytes(args.nonce),
    args.handle,
  );
}

export function encodeSubmitResult(args: {
  handle: Uint8Array;
  result: bigint;
}): Uint8Array {
  if (args.handle.length !== 32) throw new Error("handle must be 32 bytes");
  return concatBytes(
    anchorDiscriminator("global", "submit_result"),
    args.handle,
    i64ToLeBytes(args.result),
  );
}
