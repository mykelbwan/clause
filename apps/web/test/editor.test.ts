import { TEMPLATES } from '@clause/abi3';
import { describe, expect, it } from 'vitest';
import {
  computeInlayHints,
  countStateDeclarations,
  extractPruvSymbols,
  getHoverInfo,
  getPruvCompletions,
  isInsidePolicyBlock,
  lineColToOffsets,
  mapApiDiagnosticsToLint,
  resolveDynamicLineToSlots,
  runStaticChecks
} from '../src/lib/editor/pruvIntelligence';

const SAMPLE_PRUV = `contract Budget {
  param initial_budget: u64
  param max_payout: u64
  const FEE_CAP: u64 = 1000000
  state remaining: u64 = initial_budget
  state calls: u64 = 0

  policy {
    claim_authority: claim_auth
    deadline_height: 450000
  }

  call {
    when !terminal {
      let spent = payout + fee
      remaining = remaining - spent
      calls = calls + 1
    }
  }
}`;

describe('V2-1 CodeMirror .pruv IDE Intelligence', () => {
  it('extracts param, const, state, and let symbols with accurate line numbers', () => {
    const symbols = extractPruvSymbols(SAMPLE_PRUV);
    expect(symbols.map((s) => `${s.kind}:${s.name}:${s.type}@${s.line}`)).toEqual([
      'param:initial_budget:u64@2',
      'param:max_payout:u64@3',
      'const:FEE_CAP:u64@4',
      'state:remaining:u64@5',
      'state:calls:u64@6',
      'let:spent:u64@15'
    ]);
  });

  it('provides context-aware completions inside and outside policy block', () => {
    const policyPos = SAMPLE_PRUV.indexOf('deadline_height');
    expect(isInsidePolicyBlock(SAMPLE_PRUV, policyPos)).toBe(true);
    const policyCompletions = getPruvCompletions(SAMPLE_PRUV, policyPos);
    const policyLabels = policyCompletions.map((c) => c.label);
    expect(policyLabels).toContain('claim_authority');
    expect(policyLabels).toContain('recovery_authority');
    expect(policyLabels).toContain('unrestricted_payout_recipient');
    expect(policyLabels).toContain('initial_budget');
    expect(policyLabels).not.toContain('state');

    const callPos = SAMPLE_PRUV.indexOf('let spent');
    expect(isInsidePolicyBlock(SAMPLE_PRUV, callPos)).toBe(false);
    const callCompletions = getPruvCompletions(SAMPLE_PRUV, callPos);
    const callLabels = callCompletions.map((c) => c.label);
    expect(callLabels).toContain('remaining');
    expect(callLabels).toContain('calls');
    expect(callLabels).toContain('payout');
    expect(callLabels).toContain('retained');
    expect(callLabels).toContain('before_deadline');
    expect(callLabels).toContain('payout_owner0');
    expect(callLabels).toContain('input_creation_id');
    expect(callLabels).toContain('ensures');
    expect(callLabels).toContain('old');
  });

  it('returns hover tooltips with terminal close warning for payout and retained', () => {
    const payoutHover = getHoverInfo('payout', SAMPLE_PRUV);
    expect(payoutHover?.type).toContain('u64');
    expect(payoutHover?.warning).toContain('Output 1 is absent');

    const retainedHover = getHoverInfo('retained', SAMPLE_PRUV);
    expect(retainedHover?.warning).toContain('retained = input_amount - fee');

    const symHover = getHoverInfo('remaining', SAMPLE_PRUV);
    expect(symHover?.mutability).toBe('persistent register');

    const policyHover = getHoverInfo('max_fee_micronoid', SAMPLE_PRUV);
    expect(policyHover?.mutability).toBe('immutable policy field');
  });

  it('maps pruv line:column diagnostics accurately onto document offsets', () => {
    const mapped = mapApiDiagnosticsToLint(SAMPLE_PRUV, [
      { line: 16, column: 7, message: 'unknown identifier foo' },
      { line: 999, column: 500, message: 'clamped fallback' }
    ]);
    expect(mapped).toHaveLength(2);
    expect(mapped[0]!.line).toBe(16);
    expect(mapped[0]!.column).toBe(7);
    expect(SAMPLE_PRUV.slice(mapped[0]!.from, mapped[0]!.to)).toBe('remaining');
    expect(mapped[0]!.source).toBe('pruv');
    expect(mapped[1]!.from).toBeLessThanOrEqual(SAMPLE_PRUV.length);
    expect(mapped[1]!.to).toBeLessThanOrEqual(SAMPLE_PRUV.length);

    const exact = lineColToOffsets('a\nbb\nccc', 3, 2);
    expect('a\nbb\nccc'.slice(exact.from, exact.to)).toBe('cc');
  });

  it('runs instant static checks for >2 state declarations and non-canonical u64 params', () => {
    const threeStates = `contract TooMany {
  param limit: u64
  state a: u64 = 0
  state b: u64 = 0
  state c: u64 = 0
  policy {}
  call {}
}`;
    const checks = runStaticChecks(threeStates, { limit: '0123' });
    expect(checks.some((c) => c.severity === 'error' && c.message.includes('"c"'))).toBe(true);
    expect(checks.some((c) => c.severity === 'warning' && c.message.includes('canonical decimal u64'))).toBe(true);
  });

  it('computes inlay type and opcode-count hints', () => {
    const hints = computeInlayHints(SAMPLE_PRUV, { 15: [0], 16: [1, 2] }, true);
    expect(hints.some((h) => h.kind === 'type' && h.line === 5 && h.text === 'u64')).toBe(true);
    expect(hints.some((h) => h.kind === 'op' && h.line === 15 && h.text === '+1 op')).toBe(true);
    expect(hints.some((h) => h.kind === 'op' && h.line === 16 && h.text === '+2 ops')).toBe(true);
  });

  it('tracks opcode-cost inlay hints dynamically across line insertions, deletions, and template mappings', () => {
    const budget = TEMPLATES.find((t) => t.id === 'budget')!;
    const baseLines = budget.source.split('\n');

    // Verify exact initial attachment on budget.pruv statement lines
    const initialHints = computeInlayHints(budget.source, budget.lineToSlots, true, budget.source);
    const initialOpHints = initialHints.filter((h) => h.kind === 'op');
    expect(initialOpHints).toEqual([
      { line: 31, text: '+2 ops', kind: 'op' },
      { line: 32, text: '+1 op', kind: 'op' }
    ]);
    expect(baseLines[30]?.trim()).toBe('remaining -= payout + fee;');
    expect(baseLines[31]?.trim()).toBe('calls += 1;');

    // Insert 3 lines above the call block — badges must move down by 3 lines
    const inserted = `\n\n// comment above\n${budget.source}`;
    const shiftedHints = computeInlayHints(inserted, budget.lineToSlots, true, budget.source);
    const shiftedOpHints = shiftedHints.filter((h) => h.kind === 'op');
    expect(shiftedOpHints).toEqual([
      { line: 34, text: '+2 ops', kind: 'op' },
      { line: 35, text: '+1 op', kind: 'op' }
    ]);
    const shiftedLines = inserted.split('\n');
    expect(shiftedLines[33]?.trim()).toBe('remaining -= payout + fee;');
    expect(shiftedLines[34]?.trim()).toBe('calls += 1;');

    // Delete 1 blank line above the call block — badges must move up by 1 line
    const deleted = budget.source.replace('\n    state remaining:', '    state remaining:');
    const deletedMap = resolveDynamicLineToSlots(deleted, budget.lineToSlots, budget.source);
    expect(deletedMap).toEqual({ 30: [0, 1], 31: [2] });

    // Remove the mapped statement — stale badge must not attach to another line
    const removedStmt = budget.source.replace('            calls += 1;\n', '');
    const removedMap = resolveDynamicLineToSlots(removedStmt, budget.lineToSlots, budget.source);
    expect(removedMap).toEqual({ 31: [0, 1] });
  });

  it('counts live state declarations accurately', () => {
    expect(countStateDeclarations(SAMPLE_PRUV)).toBe(2);
    const withThird = SAMPLE_PRUV.replace(
      'state calls: u64 = 0',
      'state calls: u64 = 0\n  state extra: u64 = 0'
    );
    expect(countStateDeclarations(withThird)).toBe(3);
  });
});
