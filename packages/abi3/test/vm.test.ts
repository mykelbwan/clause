import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  NOOP_INSTRUCTION,
  PROGRAM_STEPS,
  TEMPLATES,
  U64_MAX,
  buildRules,
  encodeOpeningHex,
  executeABI3,
  executeIntegerProgramOnly,
  getTemplateById,
  openingFromDefinition,
  type DecodedOpening,
  type Instruction,
} from '../src/index.js';

function singleOpOpening(inst: Instruction, state: [bigint, bigint] = [0n, 0n]): DecodedOpening {
  const base = getTemplateById('budget').defaultOpening;
  const program = [inst, ...Array.from({ length: PROGRAM_STEPS - 1 }, () => ({ ...NOOP_INSTRUCTION, predicate: { ...NOOP_INSTRUCTION.predicate } }))];
  return {
    ...base,
    program,
    state,
    activeInstructionCount: 1,
    rules: buildRules({
      maxFee: U64_MAX,
      minRetained: 0n,
      maxPayout: U64_MAX,
      claimCanContinue: true,
      claimCanClose: true,
      recoveryCanContinue: true,
      recoveryCanClose: true,
      unrestrictedPayoutRecipient: true,
    }),
  };
}

describe('ABI 3 VM opcodes, predicates, and boundaries', () => {
  it('implements all 10 opcodes faithfully with checked u64 arithmetic', () => {
    const run = (opcode: Instruction['opcode'], left: bigint, right: bigint) =>
      executeIntegerProgramOnly(
        singleOpOpening(
          {
            opcode,
            destination: 'state0',
            left: 'state0',
            right: 'immediate',
            predicate: { source: 'always', inverted: false },
            immediate: right,
          },
          [left, 37n],
        ),
        {},
      );

    expect(run('keep', 12n, 99n)).toEqual({ ok: true, state: [12n, 37n] });
    expect(run('move', 12n, 99n)).toEqual({ ok: true, state: [12n, 37n] });
    expect(run('add', U64_MAX - 1n, 1n)).toEqual({ ok: true, state: [U64_MAX, 37n] });
    expect(run('add', U64_MAX, 1n)).toEqual({ ok: false, error: 'Overflow', step: 0 });
    expect(run('subtract', U64_MAX, U64_MAX)).toEqual({ ok: true, state: [0n, 37n] });
    expect(run('subtract', 0n, 1n)).toEqual({ ok: false, error: 'Underflow', step: 0 });
    expect(run('min', U64_MAX, 1n)).toEqual({ ok: true, state: [1n, 37n] });
    expect(run('max', 1n, U64_MAX)).toEqual({ ok: true, state: [U64_MAX, 37n] });
    expect(run('less_than', 1n, 2n)).toEqual({ ok: true, state: [1n, 37n] });
    expect(run('less_than', 2n, 2n)).toEqual({ ok: true, state: [0n, 37n] });
    expect(run('equal', 2n, 2n)).toEqual({ ok: true, state: [1n, 37n] });
    expect(run('equal', 2n, 3n)).toEqual({ ok: true, state: [0n, 37n] });
    expect(run('assert_equal', 2n, 2n)).toEqual({ ok: true, state: [2n, 37n] });
    expect(run('assert_equal', 1n, 2n)).toEqual({ ok: false, error: 'Assertion', step: 0 });
    expect(run('assert_less_or_equal', 2n, 2n)).toEqual({ ok: true, state: [2n, 37n] });
    expect(run('assert_less_or_equal', 2n, 1n)).toEqual({ ok: false, error: 'Assertion', step: 0 });
  });

  it('rejects non-boolean scratch predicates and skips inactive guarded arithmetic', () => {
    const base = getTemplateById('budget').defaultOpening;
    const program: Instruction[] = [
      {
        opcode: 'move',
        destination: 'scratch0',
        left: 'immediate',
        right: 'zero',
        predicate: { source: 'always', inverted: false },
        immediate: 2n,
      },
      {
        opcode: 'move',
        destination: 'state0',
        left: 'one',
        right: 'zero',
        predicate: { source: 'scratch0', inverted: false },
        immediate: 0n,
      },
      ...Array.from({ length: PROGRAM_STEPS - 2 }, () => ({ ...NOOP_INSTRUCTION, predicate: { ...NOOP_INSTRUCTION.predicate } })),
    ];
    const opening = { ...base, program, state: [10n, 0n] as [bigint, bigint] };
    expect(executeIntegerProgramOnly(opening, {})).toEqual({
      ok: false,
      error: 'NonBooleanPredicate',
      step: 1,
    });

    // Guarded overflow does NOT fail when predicate is inactive
    const guarded = singleOpOpening(
      {
        opcode: 'add',
        destination: 'state0',
        left: 'state0',
        right: 'one',
        predicate: { source: 'before_deadline', inverted: false },
        immediate: 0n,
      },
      [U64_MAX, 0n],
    );
    expect(executeIntegerProgramOnly(guarded, { beforeDeadline: false })).toEqual({
      ok: true,
      state: [U64_MAX, 0n],
    });
    expect(executeIntegerProgramOnly(guarded, { beforeDeadline: true })).toEqual({
      ok: false,
      error: 'Overflow',
      step: 0,
    });
  });

  it('resets scratch registers on every call and supports all 6 templates × 5 scenarios', () => {
    for (const tpl of TEMPLATES) {
      const validTrace = executeABI3(tpl.defaultOpening, tpl.scenarios.valid.context);
      expect(validTrace.valid, `${tpl.id} valid`).toBe(true);

      const underflowTrace = executeABI3(tpl.defaultOpening, tpl.scenarios.underflow.context);
      expect(underflowTrace.valid, `${tpl.id} underflow`).toBe(false);

      const expiredTrace = executeABI3(tpl.defaultOpening, tpl.scenarios.expired.context);
      expect(expiredTrace.valid, `${tpl.id} expired`).toBe(false);

      const feeTrace = executeABI3(tpl.defaultOpening, tpl.scenarios.fee_breach.context);
      expect(feeTrace.valid, `${tpl.id} fee_breach`).toBe(false);
      expect(feeTrace.preflight.code).toBe('FEE_LIMIT');

      const closeTrace = executeABI3(tpl.defaultOpening, tpl.scenarios.terminal_close.context);
      expect(closeTrace.valid, `${tpl.id} terminal_close`).toBe(true);
      expect(closeTrace.preflight.effectivePayout).toBe(0n);
      expect(closeTrace.preflight.hasPayout).toBe(false);
      expect(closeTrace.preflight.retained).toBe(
        tpl.scenarios.terminal_close.context.inputAmount - tpl.scenarios.terminal_close.context.fee,
      );
    }

    // Budget valid trace exact register assertions
    const budget = getTemplateById('budget');
    const t = executeABI3(budget.defaultOpening, budget.scenarios.valid.context);
    expect(t.finalState).toEqual([44_900_000n, 1n]);
    expect(t.steps[0].afterRegs.scratch0).toBe(5_100_000n);
    expect(t.steps[1].mutated).toBe('state0');
    expect(t.steps[2].mutated).toBe('state1');
  });
});

const PRUV_BIN = process.env.PRUV_BIN ?? `${process.env.HOME}/.local/bin/pruv`;
const Z3_BIN = process.env.Z3_BIN ?? `${process.env.HOME}/.local/bin/z3`;
const UPSTREAM_EXAMPLES = `${process.env.HOME}/.cache/parano1d-upstream/noid_pruv/examples`;

describe.skipIf(!existsSync(PRUV_BIN) || !existsSync(Z3_BIN))('differential test against real pruv + z3', () => {
  it('matches real pruv compiled definitions for all 6 templates and verifies clean/buggy with z3', () => {
    const dir = mkdtempSync(join(tmpdir(), 'clause-diff-'));
    try {
      for (const tpl of TEMPLATES) {
        const srcPath = join(dir, `${tpl.id}.pruv`);
        const bugPath = join(dir, `${tpl.id}.bug.pruv`);
        const paramsPath = join(dir, `${tpl.id}.params.json`);
        writeFileSync(srcPath, tpl.source);
        writeFileSync(bugPath, tpl.buggySource);
        writeFileSync(paramsPath, JSON.stringify(tpl.defaultParams));

        const buildOut = execFileSync(PRUV_BIN, ['build', srcPath, '--params', paramsPath], {
          encoding: 'utf8',
        });
        const compiledOpening = openingFromDefinition(JSON.parse(buildOut));
        // Exact 699-byte hex match between Clause precompiled template and real pruv compiler!
        expect(encodeOpeningHex(compiledOpening), `${tpl.id} opening hex matches real pruv`).toBe(
          encodeOpeningHex(tpl.defaultOpening),
        );

        // Clean source must verify (exit 0)
        const verifyOut = execFileSync(PRUV_BIN, ['verify', srcPath, '--params', paramsPath, '--z3', Z3_BIN], {
          encoding: 'utf8',
        });
        expect(verifyOut).toContain('verified');

        // Buggy source must fail verification (counterexample or infeasible)
        let buggyFailed = false;
        try {
          execFileSync(PRUV_BIN, ['verify', bugPath, '--params', paramsPath, '--z3', Z3_BIN], {
            encoding: 'utf8',
            stdio: 'pipe',
          });
        } catch {
          buggyFailed = true;
        }
        expect(buggyFailed, `${tpl.id} buggy source should fail Z3`).toBe(true);
      }

      // Differential execution on upstream budget.pruv & instructions.pruv
      if (existsSync(UPSTREAM_EXAMPLES)) {
        const budget = getTemplateById('budget');
        const pPath = join(dir, 'upstream.params.json');
        writeFileSync(pPath, JSON.stringify(budget.defaultParams));

        const instDef = JSON.parse(
          execFileSync(PRUV_BIN, ['build', join(UPSTREAM_EXAMPLES, 'instructions.pruv'), '--params', pPath], {
            encoding: 'utf8',
          }),
        );
        const instOpening = openingFromDefinition(instDef);
        expect(instOpening.activeInstructionCount).toBe(13);

        // Verify instructions.pruv execution trace: retained = input - payout - fee
        const res = executeIntegerProgramOnly(instOpening, {
          height: 420_000n,
          inputAmount: 100n,
          fee: 10n,
          payout: 20n,
          retained: 70n,
          beforeDeadline: true,
          terminal: false,
          hasPayout: true,
        });
        expect(res).toEqual({ ok: true, state: [70n, 2n] }); // payout < retained => calls=1, then calls==1 => calls=2!

        // Cross-check upstream budget.pruv bytes match our budget template
        const budgetSrc = readFileSync(join(UPSTREAM_EXAMPLES, 'budget.pruv'), 'utf8');
        const bDef = JSON.parse(
          execFileSync(PRUV_BIN, ['build', join(UPSTREAM_EXAMPLES, 'budget.pruv'), '--params', pPath], {
            encoding: 'utf8',
          }),
        );
        expect(budgetSrc).toContain('contract SpendingBudget');
        expect(encodeOpeningHex(openingFromDefinition(bDef))).toBe(encodeOpeningHex(budget.defaultOpening));
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
