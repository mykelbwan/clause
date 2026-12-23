import { describe, expect, it } from 'vitest';
import {
  BYTE_OFFSETS,
  MODE_BITS,
  OPENING_BYTES,
  OPENING_MAGIC,
  OPENING_MAGIC_HEX,
  OPCODE_NAMES,
  OPERAND_NAMES,
  PREDICATE_SOURCE_NAMES,
  TEMPLATES,
  U64_MAX,
  bytesToHex,
  decodeInstructionFields,
  decodeOpeningHex,
  definitionFromOpening,
  encodeInstructionFields,
  encodeOpeningHex,
  hexToBytes,
  openingFromDefinition,
  summarizeLiveRights,
} from '../src/index.js';

describe('NOIDOBJ3 699-byte codec', () => {
  it('round-trips every template opening byte-for-byte with verified deadline offset 602..610', () => {
    for (const tpl of TEMPLATES) {
      const hex = encodeOpeningHex(tpl.defaultOpening);
      expect(hex.length).toBe(OPENING_BYTES * 2);
      expect(hex.startsWith(OPENING_MAGIC_HEX)).toBe(true);
      const bytes = hexToBytes(hex);
      expect(bytes.length).toBe(OPENING_BYTES);

      // Verify exact deadline placement between authorities (538..602) and recipients (610..674)
      const view = new DataView(bytes.buffer);
      expect(view.getBigUint64(BYTE_OFFSETS.DEADLINE, true)).toBe(tpl.defaultOpening.deadline);
      expect(view.getBigUint64(BYTE_OFFSETS.MAX_FEE, true)).toBe(tpl.defaultOpening.rules.maxFee);
      expect(view.getBigUint64(BYTE_OFFSETS.MIN_RETAINED, true)).toBe(tpl.defaultOpening.rules.minRetained);
      expect(view.getBigUint64(BYTE_OFFSETS.MAX_PAYOUT, true)).toBe(tpl.defaultOpening.rules.maxPayout);
      expect(bytes[BYTE_OFFSETS.MODES]).toBe(tpl.defaultOpening.rules.modes);

      const decoded = decodeOpeningHex(hex);
      expect(decoded).toEqual(tpl.defaultOpening);
      expect(decoded.magic).toBe(OPENING_MAGIC);
      expect(decoded.abiVersion).toBe(3);

      const summary = summarizeLiveRights(decoded);
      expect(summary.bullets.length).toBe(5);
    }
  });

  it('round-trips every opcode, operand, predicate source, inverted flag, and U64_MAX immediate', () => {
    for (const opcode of OPCODE_NAMES) {
      for (const left of OPERAND_NAMES) {
        for (const source of PREDICATE_SOURCE_NAMES) {
          const inst = {
            opcode,
            destination: 'state1' as const,
            left,
            right: 'immediate' as const,
            predicate: { source, inverted: true },
            immediate: U64_MAX,
          };
          const [desc, imm] = encodeInstructionFields(inst);
          expect(decodeInstructionFields(desc, imm, 0)).toEqual(inst);
        }
      }
    }
  });

  it('rejects malformed lengths, lowercase magic, bad version, reserved bits, invalid opcodes, and bad mode bits', () => {
    const validHex = encodeOpeningHex(TEMPLATES[0].defaultOpening);
    const validBytes = hexToBytes(validHex);

    // Wrong length
    expect(() => decodeOpeningHex(validHex.slice(0, -2))).toThrow(/length/i);
    expect(() => decodeOpeningHex(validHex + '00')).toThrow(/length/i);

    // Lowercase magic "noidobj3" must be rejected
    const lowerMagic = validBytes.slice();
    for (let i = 0; i < 8; i++) lowerMagic[i] = 'noidobj3'.charCodeAt(i);
    expect(() => decodeOpeningHex(bytesToHex(lowerMagic))).toThrow(/magic/i);

    // Wrong ABI version
    const badVer = validBytes.slice();
    badVer[BYTE_OFFSETS.VERSION] = 2;
    expect(() => decodeOpeningHex(bytesToHex(badVer))).toThrow(/ABI version/i);

    // Non-zero reserved bit 20 in descriptor
    const badDesc = validBytes.slice();
    badDesc[BYTE_OFFSETS.PROGRAM + 2] = 0x10; // bit 20
    expect(() => decodeOpeningHex(bytesToHex(badDesc))).toThrow(/reserved/i);

    // Non-zero upper 64 bits of immediate
    const badImm = validBytes.slice();
    badImm[BYTE_OFFSETS.PROGRAM + 16 + 8] = 1; // bit 64
    expect(() => decodeOpeningHex(bytesToHex(badImm))).toThrow(/u64::MAX/i);

    // Invalid opcode discriminant 10
    const badOp = validBytes.slice();
    badOp[BYTE_OFFSETS.PROGRAM] = 10;
    expect(() => decodeOpeningHex(bytesToHex(badOp))).toThrow(/opcode/i);

    // Invalid operand discriminant 24
    expect(() => decodeInstructionFields(24n << 6n, 0n, 0)).toThrow(/operand/i);

    // Invalid predicate source 6
    expect(() => decodeInstructionFields(6n << 16n, 0n, 0)).toThrow(/predicate/i);

    // Invalid mode byte bit 5 set (32)
    const badMode = validBytes.slice();
    badMode[BYTE_OFFSETS.MODES] = MODE_BITS.VALID_MODES + 1;
    expect(() => decodeOpeningHex(bytesToHex(badMode))).toThrow(/mode byte/i);
  });

  it('converts cleanly between custom_program JSON definition and DecodedOpening', () => {
    const budget = TEMPLATES[0];
    const def = definitionFromOpening(budget.defaultOpening);
    expect(def.kind).toBe('custom_program');
    expect(def.definition.deadline_height).toBe('450000');
    const roundTripped = openingFromDefinition(def);
    expect(roundTripped).toEqual(budget.defaultOpening);

    // Also accepts raw JSON numbers as emitted by upstream `pruv build`
    const fromNums = openingFromDefinition({
      kind: 'custom_program',
      definition: {
        ...def.definition,
        deadline_height: 450000,
        max_fee_micronoid: 1000000,
        max_payout_micronoid: 10000000,
        min_retained_micronoid: 0,
      },
    });
    expect(fromNums).toEqual(budget.defaultOpening);
  });
});
