import bs58 from "bs58";

import { anchorDiscriminator } from "./anchor";
import { leBytesToI64, leBytesToU64 } from "./codec";
import { STATUS_FULFILLED, STATUS_PENDING } from "./constants";

export type ConfigAccount = {
  authority: string;
  coprocessorPubkey: string;
  bump: number;
  createdSlot: bigint;
};

export function decodeConfigAccount(data: Uint8Array): ConfigAccount {
  const disc = anchorDiscriminator("account", "Config");
  if (!equalBytes(data.slice(0, 8), disc))
    throw new Error("invalid Config discriminator");

  let offset = 8;
  const authority = bs58.encode(data.slice(offset, offset + 32));
  offset += 32;
  const coprocessorPubkey = bs58.encode(data.slice(offset, offset + 32));
  offset += 32;
  const bump = data[offset] ?? 0;
  offset += 1;
  const createdSlot = leBytesToU64(data.slice(offset, offset + 8));

  return { authority, coprocessorPubkey, bump, createdSlot };
}

export type ResultAccount = {
  handle: Uint8Array;
  requester: string;
  op: number;
  a: bigint;
  b: bigint;
  nonce: bigint;
  status: number;
  result: bigint;
  requestedSlot: bigint;
  fulfilledSlot: bigint;
  bump: number;
};

export function decodeResultAccount(data: Uint8Array): ResultAccount {
  const disc = anchorDiscriminator("account", "ResultAccount");
  if (!equalBytes(data.slice(0, 8), disc))
    throw new Error("invalid ResultAccount discriminator");

  let offset = 8;
  const handle = data.slice(offset, offset + 32);
  offset += 32;
  const requester = bs58.encode(data.slice(offset, offset + 32));
  offset += 32;
  const op = data[offset] ?? 0;
  offset += 1;
  const a = leBytesToI64(data.slice(offset, offset + 8));
  offset += 8;
  const b = leBytesToI64(data.slice(offset, offset + 8));
  offset += 8;
  const nonce = leBytesToU64(data.slice(offset, offset + 8));
  offset += 8;
  const status = data[offset] ?? 0;
  offset += 1;
  const result = leBytesToI64(data.slice(offset, offset + 8));
  offset += 8;
  const requestedSlot = leBytesToU64(data.slice(offset, offset + 8));
  offset += 8;
  const fulfilledSlot = leBytesToU64(data.slice(offset, offset + 8));
  offset += 8;
  const bump = data[offset] ?? 0;

  if (status !== STATUS_PENDING && status !== STATUS_FULFILLED) {
    throw new Error(`unknown status: ${status}`);
  }

  return {
    handle,
    requester,
    op,
    a,
    b,
    nonce,
    status,
    result,
    requestedSlot,
    fulfilledSlot,
    bump,
  };
}

function equalBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}
