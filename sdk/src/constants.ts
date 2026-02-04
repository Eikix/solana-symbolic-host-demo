export const DEFAULT_RPC_URL = "http://127.0.0.1:8899";
export const DEFAULT_WS_URL = "ws://127.0.0.1:8900";
export const DEFAULT_COPROCESSOR_WS_URL = "ws://127.0.0.1:8787";

export const PROGRAM_ID = "Efd3SP3WNxb7uz3y1Y8LU8bUe7naBfecdCiidrSCGk25";

export const HANDLE_DOMAIN = "calculator-host:v1";
export const RESULT_PDA_SEED = "result";
export const CONFIG_PDA_SEED = "config";

export const OP_ADD = 0;
export const OP_SUB = 1;
export const OP_MUL = 2;

export type OpCode = typeof OP_ADD | typeof OP_SUB | typeof OP_MUL;

export function opToName(op: number): string {
  if (op === OP_ADD) return "ADD";
  if (op === OP_SUB) return "SUB";
  if (op === OP_MUL) return "MUL";
  return `UNKNOWN(${op})`;
}
export const STATUS_PENDING = 0;
export const STATUS_FULFILLED = 1;
