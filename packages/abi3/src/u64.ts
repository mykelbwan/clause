export const U64_MAX = (1n << 64n) - 1n;
export const U32_MAX = (1n << 32n) - 1n;
export const U128_MAX = (1n << 128n) - 1n;
export const MICRONOID_PER_NOID = 1_000_000n;

const CANONICAL_DECIMAL_RE = /^(?:0|[1-9][0-9]*)$/;

/**
 * Parse a canonical decimal u64 string (`"0"` .. `"18446744073709551615"`).
 * Rejects leading zeroes (`"01"`), signs (`"+1"`, `"-1"`), whitespace, decimals,
 * scientific notation, and out-of-range integers.
 */
export function parseCanonicalU64(raw: string): bigint {
  if (typeof raw !== 'string' || !CANONICAL_DECIMAL_RE.test(raw)) {
    throw new RangeError(
      `Invalid canonical u64 string: ${JSON.stringify(raw)} (expected "0" or non-leading-zero digits)`,
    );
  }
  const value = BigInt(raw);
  if (value < 0n || value > U64_MAX) {
    throw new RangeError(`u64 out of range: ${raw} (max ${U64_MAX.toString()})`);
  }
  return value;
}

export function isCanonicalU64(raw: string): boolean {
  try {
    parseCanonicalU64(raw);
    return true;
  } catch {
    return false;
  }
}

export function formatCanonicalU64(value: bigint): string {
  if (typeof value !== 'bigint' || value < 0n || value > U64_MAX) {
    throw new RangeError(`u64 bigint out of range: ${String(value)}`);
  }
  return value.toString(10);
}

/** Checked unsigned 64-bit addition. Returns null on overflow. */
export function checkedAdd(a: bigint, b: bigint): bigint | null {
  if (a < 0n || b < 0n || a > U64_MAX || b > U64_MAX) {
    return null;
  }
  const sum = a + b;
  return sum > U64_MAX ? null : sum;
}

/** Checked unsigned 64-bit subtraction. Returns null on underflow. */
export function checkedSub(a: bigint, b: bigint): bigint | null {
  if (a < 0n || b < 0n || a > U64_MAX || b > U64_MAX) {
    return null;
  }
  return a < b ? null : a - b;
}

/** Format integer μNOID as exact decimal NOID string (1 NOID = 1,000,000 μNOID). */
export function formatMicroNoidAsNoid(microNoid: bigint): string {
  if (microNoid < 0n || microNoid > U64_MAX) {
    throw new RangeError(`μNOID out of u64 range: ${microNoid.toString()}`);
  }
  const whole = microNoid / MICRONOID_PER_NOID;
  const frac = microNoid % MICRONOID_PER_NOID;
  if (frac === 0n) {
    return whole.toString(10);
  }
  const fracStr = frac.toString(10).padStart(6, '0').replace(/0+$/, '');
  return `${whole.toString(10)}.${fracStr}`;
}

/** Parse a decimal NOID string (up to 6 fractional digits) into lossless μNOID bigint. */
export function parseNoidToMicroNoid(raw: string): bigint {
  if (typeof raw !== 'string' || !/^(?:0|[1-9][0-9]*)(?:\.[0-9]{1,6})?$/.test(raw)) {
    throw new RangeError(`Invalid decimal NOID amount: ${JSON.stringify(raw)}`);
  }
  const [wholePart, fracPart = ''] = raw.split('.');
  const micro = BigInt(wholePart) * MICRONOID_PER_NOID + BigInt(fracPart.padEnd(6, '0'));
  if (micro > U64_MAX) {
    throw new RangeError(`NOID amount exceeds u64 μNOID max: ${raw}`);
  }
  return micro;
}

/** Format canonical u64 with thousands separators for display only (never parsed back). */
export function formatGroupedU64(value: bigint): string {
  return value.toString(10).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
}

export function readU16LE(bytes: Uint8Array, offset: number): number {
  return bytes[offset] | (bytes[offset + 1] << 8);
}

export function writeU16LE(bytes: Uint8Array, offset: number, value: number): void {
  bytes[offset] = value & 0xff;
  bytes[offset + 1] = (value >>> 8) & 0xff;
}

export function readU64LE(bytes: Uint8Array, offset: number): bigint {
  let result = 0n;
  for (let i = 0; i < 8; i++) {
    result |= BigInt(bytes[offset + i]) << BigInt(i * 8);
  }
  return result;
}

export function writeU64LE(bytes: Uint8Array, offset: number, value: bigint): void {
  if (value < 0n || value > U64_MAX) {
    throw new RangeError(`writeU64LE out of range: ${value.toString()}`);
  }
  let v = value;
  for (let i = 0; i < 8; i++) {
    bytes[offset + i] = Number(v & 0xffn);
    v >>= 8n;
  }
}

export function readU128LE(bytes: Uint8Array, offset: number): bigint {
  let result = 0n;
  for (let i = 0; i < 16; i++) {
    result |= BigInt(bytes[offset + i]) << BigInt(i * 8);
  }
  return result;
}

export function writeU128LE(bytes: Uint8Array, offset: number, value: bigint): void {
  if (value < 0n || value > U128_MAX) {
    throw new RangeError(`writeU128LE out of range: ${value.toString()}`);
  }
  let v = value;
  for (let i = 0; i < 16; i++) {
    bytes[offset + i] = Number(v & 0xffn);
    v >>= 8n;
  }
}

export function bytesToHex(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i++) {
    out += bytes[i].toString(16).padStart(2, '0');
  }
  return out;
}

export function hexToBytes(hex: string): Uint8Array {
  const cleaned = hex.trim();
  if (cleaned.length % 2 !== 0 || !/^[0-9a-fA-F]*$/.test(cleaned)) {
    throw new Error('Invalid hex string: expected even number of hexadecimal characters');
  }
  const out = new Uint8Array(cleaned.length / 2);
  for (let i = 0; i < out.length; i++) {
    out[i] = parseInt(cleaned.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}
