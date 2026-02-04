const I64_MIN = -(1n << 63n);
const I64_MAX = (1n << 63n) - 1n;
const U64_MAX = (1n << 64n) - 1n;

export function assertI64(value: bigint, name = "value"): void {
  if (value < I64_MIN || value > I64_MAX) {
    throw new Error(`${name} out of i64 range: ${value.toString()}`);
  }
}

export function assertU64(value: bigint, name = "value"): void {
  if (value < 0n || value > U64_MAX) {
    throw new Error(`${name} out of u64 range: ${value.toString()}`);
  }
}

export function i64ToLeBytes(value: bigint): Uint8Array {
  assertI64(value);
  let v = value;
  if (v < 0n) v = (1n << 64n) + v; // two's complement
  return u64ToLeBytes(v);
}

export function u64ToLeBytes(value: bigint): Uint8Array {
  assertU64(value);
  const bytes = new Uint8Array(8);
  let v = value;
  for (let i = 0; i < 8; i++) {
    bytes[i] = Number(v & 0xffn);
    v >>= 8n;
  }
  return bytes;
}

export function leBytesToU64(bytes: Uint8Array): bigint {
  if (bytes.length !== 8) throw new Error("u64 must be 8 bytes");
  let v = 0n;
  for (let i = 7; i >= 0; i--) {
    v = (v << 8n) + BigInt(bytes[i] ?? 0);
  }
  return v;
}

export function leBytesToI64(bytes: Uint8Array): bigint {
  const u = leBytesToU64(bytes);
  const signBit = 1n << 63n;
  return (u & signBit) === 0n ? u : u - (1n << 64n);
}

export function concatBytes(...parts: Uint8Array[]): Uint8Array {
  const len = parts.reduce((acc, p) => acc + p.length, 0);
  const out = new Uint8Array(len);
  let offset = 0;
  for (const p of parts) {
    out.set(p, offset);
    offset += p.length;
  }
  return out;
}

export function checkedAddI64(a: bigint, b: bigint): bigint {
  assertI64(a, "a");
  assertI64(b, "b");
  const sum = a + b;
  assertI64(sum, "sum");
  return sum;
}

export function checkedSubI64(a: bigint, b: bigint): bigint {
  assertI64(a, "a");
  assertI64(b, "b");
  const diff = a - b;
  assertI64(diff, "diff");
  return diff;
}

export function checkedMulI64(a: bigint, b: bigint): bigint {
  assertI64(a, "a");
  assertI64(b, "b");
  const product = a * b;
  assertI64(product, "product");
  return product;
}
