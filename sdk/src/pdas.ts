import type { Address } from "@solana/kit";
import { getProgramDerivedAddress } from "@solana/kit";

import { CONFIG_PDA_SEED, RESULT_PDA_SEED } from "./constants";

export type Pda = readonly [Address, number];

export async function getConfigPda(programId: Address): Promise<Pda> {
  const [pda, bump] = await getProgramDerivedAddress({
    programAddress: programId,
    seeds: [CONFIG_PDA_SEED],
  });
  return [pda, bump];
}

export async function getResultPda(
  programId: Address,
  handleBytes: Uint8Array,
): Promise<Pda> {
  if (handleBytes.length !== 32) throw new Error("handle must be 32 bytes");
  const [pda, bump] = await getProgramDerivedAddress({
    programAddress: programId,
    seeds: [RESULT_PDA_SEED, handleBytes],
  });
  return [pda, bump];
}
