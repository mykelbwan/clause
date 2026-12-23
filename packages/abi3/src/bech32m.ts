/**
 * Minimal zero-dependency Bech32m encoder/decoder for Parano1d `o1…` addresses.
 * Matches `noid_poseidon2b::primitives::Address` (HRP `"o"`, 32 raw bytes, BIP-350 Bech32m).
 */

const CHARSET = 'qpzry9x8gf2tvdw0s3jn54khce6mua7l';
const BECH32M_CONST = 0x2bc830a3;
const GENERATORS = [0x3b6a57b2, 0x26508e6d, 0x1ea119fa, 0x3d4233dd, 0x2a1462b3];
export const PARANO1D_ADDRESS_HRP = 'o';

function polymod(values: number[]): number {
  let chk = 1;
  for (const v of values) {
    const top = chk >>> 25;
    chk = ((chk & 0x1ffffff) << 5) ^ v;
    for (let i = 0; i < 5; i++) {
      if ((top >>> i) & 1) {
        chk ^= GENERATORS[i];
      }
    }
  }
  return chk;
}

function hrpExpand(hrp: string): number[] {
  const ret: number[] = [];
  for (let i = 0; i < hrp.length; i++) {
    ret.push(hrp.charCodeAt(i) >>> 5);
  }
  ret.push(0);
  for (let i = 0; i < hrp.length; i++) {
    ret.push(hrp.charCodeAt(i) & 31);
  }
  return ret;
}

function convertBits(data: Uint8Array | number[], fromBits: number, toBits: number, pad: boolean): number[] {
  let acc = 0;
  let bits = 0;
  const ret: number[] = [];
  const maxv = (1 << toBits) - 1;
  for (const value of data) {
    if (value < 0 || value >>> fromBits !== 0) {
      throw new Error('Invalid value in convertBits');
    }
    acc = (acc << fromBits) | value;
    bits += fromBits;
    while (bits >= toBits) {
      bits -= toBits;
      ret.push((acc >>> bits) & maxv);
    }
  }
  if (pad) {
    if (bits > 0) {
      ret.push((acc << (toBits - bits)) & maxv);
    }
  } else if (bits >= fromBits || ((acc << (toBits - bits)) & maxv) !== 0) {
    throw new Error('Invalid padding in convertBits');
  }
  return ret;
}

/** Encode a 32-byte Parano1d address to canonical lowercase `o1…` Bech32m. */
export function encodeAddress(bytes: Uint8Array): string {
  if (bytes.length !== 32) {
    throw new Error(`Parano1d address must be 32 bytes (got ${bytes.length})`);
  }
  const data = convertBits(bytes, 8, 5, true);
  const values = hrpExpand(PARANO1D_ADDRESS_HRP).concat(data, [0, 0, 0, 0, 0, 0]);
  const mod = polymod(values) ^ BECH32M_CONST;
  const checksum: number[] = [];
  for (let i = 0; i < 6; i++) {
    checksum.push((mod >>> (5 * (5 - i))) & 31);
  }
  return (
    PARANO1D_ADDRESS_HRP +
    '1' +
    data
      .concat(checksum)
      .map((d) => CHARSET[d])
      .join('')
  );
}

/** Decode a Parano1d `o1…` Bech32m address to 32 raw bytes. */
export function decodeAddress(addr: string): Uint8Array {
  if (typeof addr !== 'string' || addr.length < 8 || addr.length > 90) {
    throw new Error('Invalid address length (expected bech32m o1…)');
  }
  const hasLower = addr !== addr.toUpperCase();
  const hasUpper = addr !== addr.toLowerCase();
  if (hasLower && hasUpper) {
    throw new Error('Invalid mixed-case bech32m address');
  }
  const lowered = addr.toLowerCase();
  const sep = lowered.lastIndexOf('1');
  if (sep < 1 || sep + 7 > lowered.length) {
    throw new Error('Invalid bech32m separator position');
  }
  const hrp = lowered.slice(0, sep);
  if (hrp !== PARANO1D_ADDRESS_HRP) {
    throw new Error(`Invalid address HRP "${hrp}" (expected "o")`);
  }
  const dataPart = lowered.slice(sep + 1);
  const values: number[] = [];
  for (let i = 0; i < dataPart.length; i++) {
    const idx = CHARSET.indexOf(dataPart[i]);
    if (idx === -1) {
      throw new Error(`Invalid bech32m character "${dataPart[i]}"`);
    }
    values.push(idx);
  }
  if (polymod(hrpExpand(hrp).concat(values)) !== BECH32M_CONST) {
    throw new Error('Invalid bech32m checksum');
  }
  const payload = convertBits(values.slice(0, -6), 5, 8, false);
  if (payload.length !== 32) {
    throw new Error(`Decoded address must be 32 bytes (got ${payload.length})`);
  }
  return Uint8Array.from(payload);
}

export function isValidAddress(addr: string): boolean {
  try {
    decodeAddress(addr);
    return true;
  } catch {
    return false;
  }
}

/** Deterministic 32-byte address helper for sample fixtures and tests. */
export function addressFromSeedByte(seed: number): string {
  const bytes = new Uint8Array(32);
  for (let i = 0; i < 32; i++) {
    bytes[i] = (seed + i * 37) & 0xff;
  }
  // Ensure nonzero
  bytes[0] = bytes[0] || 1;
  return encodeAddress(bytes);
}
