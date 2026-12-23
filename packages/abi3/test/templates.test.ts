import { describe, expect, it } from 'vitest';
import { decodeOpeningHex, encodeOpeningHex } from '../src/codec.js';
import { TEMPLATES } from '../src/templates.js';
import type { ScenarioId } from '../src/types.js';
import { executeABI3 } from '../src/vm.js';

const SCENARIO_EXPECTATIONS: Array<{ id: ScenarioId; expectValid: boolean }> = [
  { id: 'valid', expectValid: true },
  { id: 'underflow', expectValid: false },
  { id: 'expired', expectValid: false },
  { id: 'fee_breach', expectValid: false },
  { id: 'terminal_close', expectValid: true },
];

describe('ABI 3 templates × 5 attack scenarios', () => {
  for (const tpl of TEMPLATES) {
    describe(tpl.kind, () => {
      const openingHex = encodeOpeningHex(tpl.defaultOpening);
      const opening = decodeOpeningHex(openingHex);

      it('encodes & decodes a valid 699-byte NOIDOBJ3 opening', () => {
        expect(openingHex.length).toBe(1398);
        expect(opening.abiVersion).toBe(3);
      });

      for (const { id: scenarioId, expectValid } of SCENARIO_EXPECTATIONS) {
        const scenario = tpl.scenarios[scenarioId];
        it(`scenario "${scenarioId}" matches expectValid=${expectValid}`, () => {
          const trace = executeABI3(opening, scenario.context);
          expect(trace.valid, trace.failureReason ?? 'expected valid').toBe(expectValid);
        });
      }
    });
  }
});
