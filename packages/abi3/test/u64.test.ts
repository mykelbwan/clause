import { describe, expect, it } from 'vitest';
import {
  U64_MAX,
  addressFromSeedByte,
  checkedAdd,
  checkedSub,
  decodeAddress,
  encodeAddress,
  formatCanonicalU64,
  formatMicroNoidAsNoid,
  isCanonicalU64,
  isValidAddress,
  parseCanonicalU64,
  parseNoidToMicroNoid,
} from '../src/index.js';

describe('u64 lossless arithmetic and canonical decimals', () => {
  it('parses boundary values 0 and U64_MAX', () => {
    expect(parseCanonicalU64('0')).toBe(0n);
    expect(parseCanonicalU64('18446744073709551615')).toBe(U64_MAX);
    expect(formatCanonicalU64(0n)).toBe('0');
    expect(formatCanonicalU64(U64_MAX)).toBe('18446744073709551615');
  });

  it('rejects non-canonical decimal strings', () => {
    for (const bad of ['', '01', '00', '-1', '+1', '1.0', '1e6', ' 1', '1 ', '18446744073709551616', 'abc']) {
      expect(isCanonicalU64(bad)).toBe(false);
      expect(() => parseCanonicalU64(bad)).toThrow(RangeError);
    }
  });

  it('performs checked u64 add/sub without wraparound', () => {
    expect(checkedAdd(U64_MAX - 1n, 1n)).toBe(U64_MAX);
    expect(checkedAdd(U64_MAX, 1n)).toBeNull();
    expect(checkedSub(10n, 10n)).toBe(0n);
    expect(checkedSub(0n, 1n)).toBeNull();
    expect(checkedSub(5n, 6n)).toBeNull();
  });

  it('formats μNOID <-> decimal NOID losslessly', () => {
    expect(formatMicroNoidAsNoid(0n)).toBe('0');
    expect(formatMicroNoidAsNoid(1_000_000n)).toBe('1');
    expect(formatMicroNoidAsNoid(1_500_000n)).toBe('1.5');
    expect(formatMicroNoidAsNoid(123n)).toBe('0.000123');
    expect(formatMicroNoidAsNoid(U64_MAX)).toBe('18446744073709.551615');
    expect(parseNoidToMicroNoid('0')).toBe(0n);
    expect(parseNoidToMicroNoid('0.1')).toBe(100_000n);
    expect(parseNoidToMicroNoid('12.345678')).toBe(12_345_678n);
    expect(() => parseNoidToMicroNoid('1.1234567')).toThrow();
  });
});

describe('bech32m o1 addresses', () => {
  it('round-trips deterministic 32-byte addresses', () => {
    const raw = new Uint8Array(32);
    for (let i = 0; i < 32; i++) raw[i] = i + 1;
    const addr = encodeAddress(raw);
    expect(addr.startsWith('o1')).toBe(true);
    expect(decodeAddress(addr)).toEqual(raw);
    expect(isValidAddress(addr)).toBe(true);
  });

  it('accepts uppercase canonical form and rejects bad checksum / HRP / mixed case', () => {
    const addr = addressFromSeedByte(11);
    expect(decodeAddress(addr.toUpperCase())).toEqual(decodeAddress(addr));
    expect(isValidAddress('o1invalid')).toBe(false);
    expect(isValidAddress('btc1' + addr.slice(2))).toBe(false);
    expect(isValidAddress(addr.slice(0, 10).toUpperCase() + addr.slice(10))).toBe(false);
    const flipped = addr.slice(0, -1) + (addr.endsWith('q') ? 'p' : 'q');
    expect(isValidAddress(flipped)).toBe(false);
  });
});
