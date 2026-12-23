import { describe, expect, it } from 'vitest';
import {
  PARANO1D_CONTRACT_FILE_LIMIT_BYTES,
  PARANO1D_CONTRACT_FORMAT,
  PARANO1D_CONTRACT_VERSION,
  PARANO1D_OPENING_MAX_BYTES,
  TEMPLATES,
  buildParano1dContractFile,
  encodeOpeningHex,
  parseParano1dContractFile,
  sanitizeContractName,
  validateContractName,
} from '../src/index.js';

const EXPECTED_KEYS = ['format', 'version', 'name', 'opening_hex', 'proof'];

describe('parano1d-contract v1 builder & strict parser', () => {
  const budgetOpeningHex = encodeOpeningHex(TEMPLATES[0].defaultOpening);

  it('exports the exact 5 MiB file limit constant', () => {
    expect(PARANO1D_CONTRACT_FILE_LIMIT_BYTES).toBe(5 * 1024 * 1024);
  });

  it('buildParano1dContractFile emits exact 5 keys with normalized lowercase hex and proof: null', () => {
    const built = buildParano1dContractFile({
      name: 'budget_vault',
      openingHex: budgetOpeningHex.toUpperCase(),
    });
    expect(Object.keys(built)).toEqual(EXPECTED_KEYS);
    expect(built.format).toBe(PARANO1D_CONTRACT_FORMAT);
    expect(built.version).toBe(PARANO1D_CONTRACT_VERSION);
    expect(built.name).toBe('budget_vault');
    expect(built.opening_hex).toBe(budgetOpeningHex.toLowerCase());
    expect(built.proof).toBeNull();
  });

  it('buildParano1dContractFile rejects invalid openings and invalid proofs', () => {
    expect(() =>
      buildParano1dContractFile({ name: 'bad', openingHex: 'deadbeef' }),
    ).toThrow(/length/i);

    expect(() =>
      buildParano1dContractFile({
        name: 'bad-proof',
        openingHex: budgetOpeningHex,
        proof: { kind: 'funding', receipt_hex: 'abc' },
      }),
    ).toThrow(/receipt_hex/i);

    expect(() =>
      buildParano1dContractFile({
        name: 'bad-proof-extra',
        openingHex: budgetOpeningHex,
        proof: { kind: 'call', receipt_hex: 'aabb', extra: true } as unknown as {
          kind: 'call';
          receipt_hex: string;
        },
      }),
    ).toThrow(/Unexpected proof field/i);
  });

  it('sanitizeContractName strips control chars, allows empty string, and truncates by Unicode code points', () => {
    expect(sanitizeContractName('')).toBe('');
    expect(sanitizeContractName('  my\u0000\n\u001b contract\u007f  ')).toBe('my contract');
    expect(validateContractName('')).toBe(true);
    expect(validateContractName('ok name 🚀')).toBe(true);
    expect(validateContractName('has\nnewline')).toBe(false);
    expect(validateContractName('has\u0000nul')).toBe(false);

    // 70 multi-byte emoji code points (> 64 code points, 140 UTF-16 code units)
    const manyEmojis = '🔒'.repeat(70);
    const truncated = sanitizeContractName(manyEmojis);
    expect(Array.from(truncated)).toHaveLength(64);
    expect(truncated).toBe('🔒'.repeat(64));
    expect(validateContractName(truncated)).toBe(true);
    expect(validateContractName('🔒'.repeat(65))).toBe(false);

    // Mixed ASCII + CJK + emoji truncated cleanly without splitting surrogate pairs
    const mixed = 'a'.repeat(63) + '🔒z';
    const mixedTrunc = sanitizeContractName(mixed);
    expect(Array.from(mixedTrunc)).toHaveLength(64);
    expect(mixedTrunc).toBe('a'.repeat(63) + '🔒');
    expect(validateContractName(mixedTrunc)).toBe(true);
  });

  it('parseParano1dContractFile accepts unfunded (null/omitted proof) and funded files', () => {
    const withNull = parseParano1dContractFile({
      format: 'parano1d-contract',
      version: 1,
      name: 'Alpha Vault',
      opening_hex: budgetOpeningHex.toUpperCase(),
      proof: null,
    });
    expect(Object.keys(withNull)).toEqual(EXPECTED_KEYS);
    expect(withNull.opening_hex).toBe(budgetOpeningHex.toLowerCase());
    expect(withNull.proof).toBeNull();

    const withOmittedProof = parseParano1dContractFile({
      format: 'parano1d-contract',
      version: 1,
      name: '',
      opening_hex: budgetOpeningHex,
    });
    expect(withOmittedProof.name).toBe('');
    expect(withOmittedProof.proof).toBeNull();

    const withProof = parseParano1dContractFile({
      format: 'parano1d-contract',
      version: 1,
      name: 'Funded',
      opening_hex: budgetOpeningHex,
      proof: { kind: 'funding', receipt_hex: 'AABBCCDD' },
    });
    expect(withProof.proof).toEqual({ kind: 'funding', receipt_hex: 'aabbccdd' });

    const withCallProof = parseParano1dContractFile({
      format: 'parano1d-contract',
      version: 1,
      name: 'Called',
      opening_hex: budgetOpeningHex,
      proof: { kind: 'call', receipt_hex: '00112233' },
    });
    expect(withCallProof.proof).toEqual({ kind: 'call', receipt_hex: '00112233' });
  });

  it('parseParano1dContractFile rejects unknown fields (including legacy parano1d-shared-contract fields) and malformed inputs', () => {
    const validBase = {
      format: 'parano1d-contract',
      version: 1,
      name: 'test',
      opening_hex: budgetOpeningHex,
      proof: null,
    };

    // Old format string
    expect(() =>
      parseParano1dContractFile({
        ...validBase,
        format: 'parano1d-shared-contract',
      }),
    ).toThrow(/format/i);

    // Legacy extra fields forbidden by #[serde(deny_unknown_fields)]
    for (const extraKey of ['abi_version', 'address', 'code_id', 'definition', 'extra']) {
      expect(() =>
        parseParano1dContractFile({
          ...validBase,
          [extraKey]: 'unexpected',
        }),
      ).toThrow(/Unexpected contract file field/i);
    }

    // Bad version values
    for (const badVersion of [0, 2, 1.5, '1', null]) {
      expect(() =>
        parseParano1dContractFile({
          ...validBase,
          version: badVersion,
        }),
      ).toThrow(/version/i);
    }

    // Control chars / too long name
    expect(() =>
      parseParano1dContractFile({
        ...validBase,
        name: 'bad\u0007name',
      }),
    ).toThrow(/Contract name/i);
    expect(() =>
      parseParano1dContractFile({
        ...validBase,
        name: 'x'.repeat(65),
      }),
    ).toThrow(/Contract name/i);
    expect(() =>
      parseParano1dContractFile({
        ...validBase,
        name: '🚀'.repeat(65),
      }),
    ).toThrow(/Contract name/i);

    // Invalid opening_hex
    expect(() => parseParano1dContractFile({ ...validBase, opening_hex: '' })).toThrow(/opening_hex/i);
    expect(() => parseParano1dContractFile({ ...validBase, opening_hex: 'abc' })).toThrow(/opening_hex/i);
    expect(() => parseParano1dContractFile({ ...validBase, opening_hex: 'zzzz' })).toThrow(/opening_hex/i);
    expect(() =>
      parseParano1dContractFile({
        ...validBase,
        opening_hex: 'aa'.repeat(PARANO1D_OPENING_MAX_BYTES + 1),
      }),
    ).toThrow(/limit/i);

    // Invalid proof shapes
    expect(() =>
      parseParano1dContractFile({
        ...validBase,
        proof: { kind: 'payment', receipt_hex: 'aabb' },
      }),
    ).toThrow(/proof\.kind/i);
    expect(() =>
      parseParano1dContractFile({
        ...validBase,
        proof: { kind: 'funding', receipt_hex: '' },
      }),
    ).toThrow(/receipt_hex/i);
    expect(() =>
      parseParano1dContractFile({
        ...validBase,
        proof: { kind: 'call', receipt_hex: 'abc' },
      }),
    ).toThrow(/receipt_hex/i);
    expect(() =>
      parseParano1dContractFile({
        ...validBase,
        proof: { kind: 'call', receipt_hex: 'zz00' },
      }),
    ).toThrow(/receipt_hex/i);
    expect(() =>
      parseParano1dContractFile({
        ...validBase,
        proof: { kind: 'call', receipt_hex: 'aabb', bonus: 1 },
      }),
    ).toThrow(/Unexpected proof field/i);
    expect(() =>
      parseParano1dContractFile({
        ...validBase,
        proof: 'not-an-object',
      }),
    ).toThrow(/Invalid proof/i);
  });

  it('round-trips cleanly through JSON.stringify -> JSON.parse -> parseParano1dContractFile', () => {
    const built = buildParano1dContractFile({
      name: '  ops\nwallet  ',
      openingHex: budgetOpeningHex,
      proof: { kind: 'funding', receipt_hex: 'DEADBEEF' },
    });
    const parsed = parseParano1dContractFile(JSON.parse(JSON.stringify(built)));
    expect(parsed).toEqual(built);
    expect(Object.keys(parsed)).toEqual(EXPECTED_KEYS);
  });
});
