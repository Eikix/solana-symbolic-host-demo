import { sha256 } from "@noble/hashes/sha256";

export function anchorDiscriminator(
  namespace: "global" | "account",
  name: string,
): Uint8Array {
  const preimage = new TextEncoder().encode(`${namespace}:${name}`);
  return sha256(preimage).slice(0, 8);
}
