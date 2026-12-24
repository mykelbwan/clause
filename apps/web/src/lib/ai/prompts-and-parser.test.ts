import { describe, expect, it } from 'vitest';
import {
  OPCODE_NAMES,
  OPERAND_NAMES,
  PREDICATE_SOURCE_NAMES,
  TEMPLATES,
  getTemplateById,
  summarizeLiveRights
} from '@clause/abi3';
import {
  PRUV_ABI3_REFERENCE,
  PRUV_REFERENCE_VERSION,
  buildDecodedOpeningContext,
  buildPromptPayload,
  buildRepairPrompt,
  computeLineDiff,
  isCanonicalU64String,
  parseAiResponse,
  type AiContextFlags,
  type AiContextInput,
  type AiDecodedOpeningContext,
  type AiTaskKind
} from './index.js';

const ALL_FLAGS_ON: AiContextFlags = {
  includeSource: true,
  includeParams: true,
  includeDiagnostics: true,
  includeZ3: true,
  includeAudit: true,
  includeOpening: true
};

const ALL_FLAGS_OFF: AiContextFlags = {
  includeSource: false,
  includeParams: false,
  includeDiagnostics: false,
  includeZ3: false,
  includeAudit: false,
  includeOpening: false
};

function makeOpeningContext(sentinel = ''): AiDecodedOpeningContext {
  const budget = getTemplateById('budget');
  const opening = budget.defaultOpening;
  const summary = summarizeLiveRights(opening);
  return {
    magic: opening.magic,
    abiVersion: opening.abiVersion,
    activeInstructionCount: opening.activeInstructionCount,
    state: [opening.state[0].toString(10), opening.state[1].toString(10)],
    claimAuthority: opening.claimAuthority + sentinel,
    recoveryAuthority: opening.recoveryAuthority,
    claimRecipient: opening.claimRecipient,
    recoveryRecipient: opening.recoveryRecipient,
    deadline: opening.deadline.toString(10),
    maxFee: opening.rules.maxFee.toString(10),
    minRetained: opening.rules.minRetained.toString(10),
    maxPayout: opening.rules.maxPayout.toString(10),
    modes: {
      raw: opening.rules.modes,
      claimCanContinue: opening.rules.claimCanContinue,
      claimCanClose: opening.rules.claimCanClose,
      recoveryCanContinue: opening.rules.recoveryCanContinue,
      recoveryCanClose: opening.rules.recoveryCanClose,
      unrestrictedPayoutRecipient: opening.rules.unrestrictedPayoutRecipient
    },
    program: opening.program.map((inst, slot) => ({
      slot,
      opcode: inst.opcode,
      destination: inst.destination,
      left: inst.left,
      right: inst.right,
      predicate: { ...inst.predicate },
      immediate: inst.immediate.toString(10),
      isNoop: slot >= opening.activeInstructionCount
    })),
    liveRights: summary
  };
}

function makeRichContext(): { context: AiContextInput; sentinels: Record<keyof AiContextFlags, string> } {
  const sentinels: Record<keyof AiContextFlags, string> = {
    includeSource: 'SENTINEL_SOURCE_SECRET_111',
    includeParams: 'SENTINEL_PARAMS_SECRET_222',
    includeDiagnostics: 'SENTINEL_DIAG_SECRET_333',
    includeZ3: 'SENTINEL_Z3_SECRET_444',
    includeAudit: 'SENTINEL_AUDIT_SECRET_555',
    includeOpening: 'SENTINEL_OPENING_SECRET_666'
  };

  const context: AiContextInput = {
    fileName: `${sentinels.includeSource}.pruv`,
    source: `contract Demo { // ${sentinels.includeSource}\n}`,
    params: {
      max_fee: '1000000',
      recipient: sentinels.includeParams
    },
    diagnostics: [
      {
        line: 12,
        column: 5,
        message: `Unexpected token ${sentinels.includeDiagnostics}`
      }
    ],
    z3Result: {
      status: 'Counterexample',
      summary: `Postcondition failed: ${sentinels.includeZ3}`,
      counterexample: {
        payout: '5000000',
        height: '450000',
        note: sentinels.includeZ3
      }
    },
    auditFindings: [
      {
        id: 'recovery-reachability',
        category: 'Recovery Reachability',
        title: `Fund-lock check ${sentinels.includeAudit}`,
        status: 'WARN',
        summary: `Summary ${sentinels.includeAudit}`,
        detail: `Detail ${sentinels.includeAudit}`
      }
    ],
    decodedOpening: makeOpeningContext(`-${sentinels.includeOpening}`)
  };

  return { context, sentinels };
}

describe('PRUV_ABI3_REFERENCE', () => {
  it('is versioned, compact, and strictly within size bounds', () => {
    expect(PRUV_REFERENCE_VERSION.length).toBeGreaterThan(0);
    expect(PRUV_ABI3_REFERENCE.length).toBeGreaterThan(8000);
    expect(PRUV_ABI3_REFERENCE.length).toBeLessThan(18000);
  });

  it('documents all real ABI 3 opcodes, operands, predicate sources, and core limits', () => {
    for (const op of OPCODE_NAMES) {
      expect(PRUV_ABI3_REFERENCE).toContain(`\`${op}\``);
    }
    for (const operand of OPERAND_NAMES) {
      expect(PRUV_ABI3_REFERENCE).toContain(`\`${operand}\``);
    }
    for (const pred of PREDICATE_SOURCE_NAMES) {
      expect(PRUV_ABI3_REFERENCE).toContain(`\`${pred}\``);
    }
    expect(PRUV_ABI3_REFERENCE).toContain('NOIDOBJ3');
    expect(PRUV_ABI3_REFERENCE).toContain('699 bytes');
    expect(PRUV_ABI3_REFERENCE).toContain('16 fixed instruction slots');
    expect(PRUV_ABI3_REFERENCE).toContain('state0');
    expect(PRUV_ABI3_REFERENCE).toContain('state1');
    expect(PRUV_ABI3_REFERENCE).toContain('scratch0');
    expect(PRUV_ABI3_REFERENCE).toContain('scratch1');
    expect(PRUV_ABI3_REFERENCE).toContain('18446744073709551615');
    expect(PRUV_ABI3_REFERENCE).toContain('CLAIM_CONTINUE');
    expect(PRUV_ABI3_REFERENCE).toContain('RECOVERY_CLOSE');
    expect(PRUV_ABI3_REFERENCE).toContain('ANY_PAYOUT_RECIPIENT');
    expect(PRUV_ABI3_REFERENCE).toContain('effectivePayout = 0');
    expect(PRUV_ABI3_REFERENCE).toContain('height == deadline - 1');
    expect(PRUV_ABI3_REFERENCE).toContain('input_amount <= max_fee_micronoid');
  });

  it('embeds exact verbatim snippets from the real templates in packages/abi3', () => {
    const budget = TEMPLATES.find((t) => t.id === 'budget')!;
    const recurring = TEMPLATES.find((t) => t.id === 'recurring_payment')!;
    expect(PRUV_ABI3_REFERENCE).toContain(budget.source);
    expect(PRUV_ABI3_REFERENCE).toContain(recurring.source);
  });
});

describe('buildPromptPayload', () => {
  it('builds valid system + user prompts for every AiTaskKind', () => {
    const { context } = makeRichContext();
    const tasks: AiTaskKind[] = [
      'draft_or_edit',
      'explain_error_or_z3',
      'audit_contract',
      'qa',
      'explain_opening'
    ];

    for (const task of tasks) {
      const payload = buildPromptPayload({
        task,
        userMessage: `Run ${task}`,
        context,
        flags: ALL_FLAGS_ON
      });
      expect(payload.system).toContain(PRUV_ABI3_REFERENCE.trim());
      expect(payload.system).toContain(task);
      expect(payload.userPrompt).toContain(`Task: ${task}`);
      expect(payload.userPrompt).toContain(`Run ${task}`);
      expect(payload.manifest).toHaveLength(6);
      for (const item of payload.manifest) {
        expect(item.chars).toBeGreaterThan(0);
      }
    }
  });

  it('maps DecodedOpening via buildDecodedOpeningContext including optional address and codeId', () => {
    const budget = getTemplateById('budget');
    const opening = budget.defaultOpening;
    const ctx = buildDecodedOpeningContext(opening, {
      address: 'o1qqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqq',
      codeId: 'abcd1234'
    });

    expect(ctx.address).toBe('o1qqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqq');
    expect(ctx.codeId).toBe('abcd1234');
    expect(ctx.magic).toBe('NOIDOBJ3');
    expect(ctx.abiVersion).toBe(3);
    expect(ctx.deadline).toBe(opening.deadline.toString(10));
    expect(ctx.maxFee).toBe(opening.rules.maxFee.toString(10));
    expect(ctx.minRetained).toBe(opening.rules.minRetained.toString(10));
    expect(ctx.maxPayout).toBe(opening.rules.maxPayout.toString(10));
    expect(ctx.modes.claimCanContinue).toBe(opening.rules.claimCanContinue);
    expect(ctx.modes.recoveryCanClose).toBe(opening.rules.recoveryCanClose);
    expect(ctx.program).toHaveLength(16);
    expect(ctx.program[0]?.isNoop).toBe(false);
    expect(ctx.program[15]?.isNoop).toBe(true);
    expect(typeof ctx.liveRights).toBe('object');

    const payload = buildPromptPayload({
      task: 'explain_opening',
      userMessage: 'Explain this opening.',
      context: { decodedOpening: ctx },
      flags: { ...ALL_FLAGS_OFF, includeOpening: true }
    });
    expect(payload.userPrompt).toContain('- Address: o1qqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqq');
    expect(payload.userPrompt).toContain('- Code ID: abcd1234');
  });

  it('includes structured NOIDOBJ3 details for explain_opening', () => {
    const opening = makeOpeningContext();
    const payload = buildPromptPayload({
      task: 'explain_opening',
      userMessage: 'Explain who can spend and when funds lock.',
      context: { decodedOpening: opening },
      flags: { ...ALL_FLAGS_OFF, includeOpening: true }
    });

    expect(payload.manifest.map((m) => m.key)).toEqual(['includeOpening']);
    expect(payload.userPrompt).toContain('Decoded NOIDOBJ3 Opening');
    expect(payload.userPrompt).toContain(opening.claimAuthority);
    expect(payload.userPrompt).toContain(opening.recoveryAuthority);
    expect(payload.userPrompt).toContain('Deadline Height: 450000');
    expect(payload.userPrompt).toContain('Max Fee (μNOID): 1000000');
    expect(payload.userPrompt).toContain('claim_can_continue=true');
    expect(payload.userPrompt).toContain('recovery_can_close=true');
    expect(payload.userPrompt).toContain('[00] if !terminal: add scratch0, payout, fee, imm=0');
    expect(payload.userPrompt).toContain('[15] if always: keep state0, state0, state0, imm=0 (noop)');
    expect(payload.userPrompt).toContain('Live Rights Summary:');
    expect(payload.system).toContain('claim authority vs. recovery authority');
    expect(payload.system).toContain('whether funds can lock up');
  });

  it('strictly redacts every context field whose flag is false from both userPrompt and manifest', () => {
    const { context, sentinels } = makeRichContext();
    const keys = Object.keys(ALL_FLAGS_ON) as Array<keyof AiContextFlags>;

    for (const disabledKey of keys) {
      const flags: AiContextFlags = { ...ALL_FLAGS_ON, [disabledKey]: false };
      const payload = buildPromptPayload({
        task: 'audit_contract',
        userMessage: 'Check redaction',
        context,
        flags
      });

      expect(payload.userPrompt).not.toContain(sentinels[disabledKey]);
      expect(payload.manifest.some((item) => item.key === disabledKey)).toBe(false);

      for (const otherKey of keys) {
        if (otherKey === disabledKey) continue;
        expect(payload.userPrompt).toContain(sentinels[otherKey]);
        expect(payload.manifest.some((item) => item.key === otherKey)).toBe(true);
      }
    }

    const emptyPayload = buildPromptPayload({
      task: 'qa',
      userMessage: 'General ABI 3 question',
      context,
      flags: ALL_FLAGS_OFF
    });
    expect(emptyPayload.manifest).toEqual([]);
    for (const s of Object.values(sentinels)) {
      expect(emptyPayload.userPrompt).not.toContain(s);
    }
  });

  it('omits empty included sections from manifest and reports accurate char lengths', () => {
    const payload = buildPromptPayload({
      task: 'qa',
      userMessage: 'What is state0?',
      context: {
        fileName: 'empty.pruv',
        source: '   ',
        params: {},
        diagnostics: [],
        z3Result: null,
        auditFindings: [],
        decodedOpening: null
      },
      flags: ALL_FLAGS_ON
    });
    expect(payload.manifest).toEqual([]);
    expect(payload.userPrompt).not.toContain('Attached Context');

    const withSourceOnly = buildPromptPayload({
      task: 'qa',
      userMessage: 'Explain this.',
      context: {
        fileName: 'tiny.pruv',
        source: 'contract A {}',
        params: {},
        diagnostics: []
      },
      flags: ALL_FLAGS_ON
    });
    expect(withSourceOnly.manifest).toHaveLength(1);
    const expectedSection = '### Contract Source (tiny.pruv)\n```pruv\ncontract A {}\n```';
    expect(withSourceOnly.manifest[0]).toEqual({
      key: 'includeSource',
      label: 'Contract source',
      chars: expectedSection.length
    });
  });
});

describe('buildRepairPrompt', () => {
  it('formats attempt counter, compiler errors, Z3 counterexample, audit flags, and candidate source', () => {
    const prompt = buildRepairPrompt({
      attempt: 2,
      maxRetries: 2,
      candidateSource: 'contract Broken {\n  state a: u64 = 0;\n}',
      compileErrors: [
        { line: 2, column: 3, message: 'Missing policy block' },
        { line: null, column: null, message: 'Internal lowering failure' }
      ],
      z3Summary: 'Counterexample violated ensures remaining <= old(remaining)',
      z3Counterexample: {
        payout: '100',
        fee: '10',
        remaining: '999'
      },
      auditFlags: [
        {
          id: 'recovery-reachability',
          category: 'Recovery Reachability',
          title: 'Neither branch can close',
          status: 'FAIL',
          summary: 'Funds can be trapped permanently.',
          detail: 'Set recovery_can_close = true.'
        },
        'Fee ceiling may stall low-balance closes.'
      ]
    });

    expect(prompt).toContain('Repair attempt 2 of 2.');
    expect(prompt).toContain('line 2, col 3');
    expect(prompt).toContain('Missing policy block');
    expect(prompt).toContain('(no line info) Internal lowering failure');
    expect(prompt).toContain('Counterexample violated ensures remaining <= old(remaining)');
    expect(prompt).toContain('payout = 100');
    expect(prompt).toContain('fee = 10');
    expect(prompt).toContain('[FAIL] Recovery Reachability — Neither branch can close');
    expect(prompt).toContain('Fee ceiling may stall low-balance closes.');
    expect(prompt).toContain('```pruv\ncontract Broken {');
  });
});

describe('isCanonicalU64String', () => {
  it('accepts exact canonical decimal u64 strings including boundaries', () => {
    expect(isCanonicalU64String('0')).toBe(true);
    expect(isCanonicalU64String('1')).toBe(true);
    expect(isCanonicalU64String('1000000')).toBe(true);
    expect(isCanonicalU64String('9007199254740993')).toBe(true);
    expect(isCanonicalU64String('18446744073709551615')).toBe(true);
  });

  it('rejects overflow, leading zeros, signs, floats, scientific notation, whitespace, and non-strings', () => {
    const invalid = [
      '',
      '01',
      '00',
      '-1',
      '-5',
      '+1',
      '1.0',
      '1e6',
      ' 10',
      '10 ',
      '1,000',
      '18446744073709551616',
      '99999999999999999999999'
    ];
    for (const v of invalid) {
      expect(isCanonicalU64String(v)).toBe(false);
    }
    expect(isCanonicalU64String(123 as unknown as string)).toBe(false);
    expect(isCanonicalU64String(null as unknown as string)).toBe(false);
  });
});

describe('computeLineDiff', () => {
  it('returns unchanged diff when sources are identical', () => {
    const src = 'line 1\nline 2\nline 3';
    const diff = computeLineDiff(src, src);
    expect(diff.hasChanges).toBe(false);
    expect(diff.addedCount).toBe(0);
    expect(diff.removedCount).toBe(0);
    expect(diff.lines).toEqual([
      { type: 'unchanged', oldLine: 1, newLine: 1, text: 'line 1' },
      { type: 'unchanged', oldLine: 2, newLine: 2, text: 'line 2' },
      { type: 'unchanged', oldLine: 3, newLine: 3, text: 'line 3' }
    ]);
  });

  it('computes accurate LCS line numbers for additions, removals, and edits', () => {
    const orig = 'a\nb\nc\nd';
    const prop = 'a\nb2\nc\nd\ne';
    const diff = computeLineDiff(orig, prop);
    expect(diff.hasChanges).toBe(true);
    expect(diff.removedCount).toBe(1);
    expect(diff.addedCount).toBe(2);
    expect(diff.lines).toEqual([
      { type: 'unchanged', oldLine: 1, newLine: 1, text: 'a' },
      { type: 'removed', oldLine: 2, newLine: null, text: 'b' },
      { type: 'added', oldLine: null, newLine: 2, text: 'b2' },
      { type: 'unchanged', oldLine: 3, newLine: 3, text: 'c' },
      { type: 'unchanged', oldLine: 4, newLine: 4, text: 'd' },
      { type: 'added', oldLine: null, newLine: 5, text: 'e' }
    ]);
  });

  it('handles empty original or empty proposed cleanly', () => {
    expect(computeLineDiff('', '')).toEqual({
      lines: [],
      addedCount: 0,
      removedCount: 0,
      hasChanges: false
    });
    expect(computeLineDiff('', 'x\ny')).toEqual({
      lines: [
        { type: 'added', oldLine: null, newLine: 1, text: 'x' },
        { type: 'added', oldLine: null, newLine: 2, text: 'y' }
      ],
      addedCount: 2,
      removedCount: 0,
      hasChanges: true
    });
  });
});

describe('parseAiResponse', () => {
  const originalSource = 'contract Demo {\n    param max_fee: u64;\n}';
  const currentParams = {
    max_fee: '1000000',
    recipient: 'o1qqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqq'
  };
  const paramKinds = {
    max_fee: 'u64' as const,
    recipient: 'address' as const
  };

  it('handles prose-only Q&A responses with no code blocks', () => {
    const res = parseAiResponse(
      'Recovery authority activates at height >= deadline_height.',
      originalSource,
      currentParams,
      paramKinds
    );
    expect(res.explanation).toBe('Recovery authority activates at height >= deadline_height.');
    expect(res.proposedSource).toBeNull();
    expect(res.paramsPatch).toBeNull();
    expect(res.paramsPatchError).toBeNull();
    expect(res.diff).toBeNull();
  });

  it('extracts valid pruv block, valid canonical clause-params, prose, and line diff', () => {
    const raw = [
      'Updated the fee parameter and added a postcondition.',
      '',
      '```pruv',
      'contract Demo {',
      '    param max_fee: u64;',
      '    ensures fee <= max_fee;',
      '}',
      '```',
      '',
      '```clause-params',
      '{',
      '  "max_fee": "9007199254740993",',
      '  "recipient": "o1aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"',
      '}',
      '```'
    ].join('\n');

    const res = parseAiResponse(raw, originalSource, currentParams, paramKinds);
    expect(res.explanation).toBe('Updated the fee parameter and added a postcondition.');
    expect(res.proposedSource).toBe(
      'contract Demo {\n    param max_fee: u64;\n    ensures fee <= max_fee;\n}'
    );
    expect(res.paramsPatchError).toBeNull();
    expect(res.paramsPatch).toEqual({
      max_fee: '9007199254740993',
      recipient: 'o1aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'
    });
    expect(res.diff).not.toBeNull();
    expect(res.diff?.hasChanges).toBe(true);
    expect(res.diff?.addedCount).toBe(1);
    expect(res.diff?.removedCount).toBe(0);
    expect(res.diff?.lines).toContainEqual({
      type: 'added',
      oldLine: null,
      newLine: 3,
      text: '    ensures fee <= max_fee;'
    });
  });

  it('does not misread arbitrary explanation json blocks as param patches', () => {
    const raw = [
      'Here is an unrelated example payload:',
      '```json',
      '{ "status": "ok", "count": 42 }',
      '```'
    ].join('\n');
    const res = parseAiResponse(raw, originalSource, currentParams, paramKinds);
    expect(res.paramsPatch).toBeNull();
    expect(res.paramsPatchError).toBeNull();
    expect(res.explanation).toContain('"status": "ok"');
  });

  it('accepts ```json blocks only when all keys are known params and still fails closed on raw numbers', () => {
    const valid = parseAiResponse(
      '```json\n{ "max_fee": "2000000" }\n```',
      originalSource,
      currentParams,
      paramKinds
    );
    expect(valid.paramsPatch).toEqual({ max_fee: '2000000' });
    expect(valid.paramsPatchError).toBeNull();

    const invalidNum = parseAiResponse(
      '```json\n{ "max_fee": 9007199254740993 }\n```',
      originalSource,
      currentParams,
      paramKinds
    );
    expect(invalidNum.paramsPatch).toBeNull();
    expect(invalidNum.paramsPatchError).toMatch(/raw JSON number/i);
  });

  it('fails closed on raw numbers, u64 overflow, leading zeros, negatives, sci notation, malformed JSON, and prototype pollution', () => {
    const cases: Array<{ name: string; json: string; match: RegExp }> = [
      {
        name: 'raw safe integer',
        json: '{"max_fee": 1000}',
        match: /raw JSON number/i
      },
      {
        name: 'raw unsafe integer',
        json: '{"max_fee": 9007199254740993}',
        match: /raw JSON number/i
      },
      {
        name: 'u64 overflow',
        json: '{"max_fee": "18446744073709551616"}',
        match: /canonical u64/i
      },
      {
        name: 'leading zero',
        json: '{"max_fee": "01"}',
        match: /canonical u64/i
      },
      {
        name: 'negative string',
        json: '{"max_fee": "-5"}',
        match: /canonical u64/i
      },
      {
        name: 'scientific notation',
        json: '{"max_fee": "1e6"}',
        match: /canonical u64/i
      },
      {
        name: 'malformed JSON',
        json: '{"max_fee": "100"',
        match: /Invalid clause-params JSON/i
      },
      {
        name: 'array instead of object',
        json: '["100"]',
        match: /flat JSON object/i
      },
      {
        name: '__proto__ key',
        json: '{"__proto__": "100"}',
        match: /forbidden parameter key.*__proto__/i
      },
      {
        name: 'constructor key',
        json: '{"constructor": "100"}',
        match: /forbidden parameter key.*constructor/i
      },
      {
        name: 'prototype key',
        json: '{"prototype": "100"}',
        match: /forbidden parameter key.*prototype/i
      },
      {
        name: 'boolean value',
        json: '{"max_fee": true}',
        match: /quoted string/i
      },
      {
        name: 'empty address',
        json: '{"recipient": "   "}',
        match: /Address parameter/i
      },
      {
        name: 'newline in address',
        json: '{"recipient": "o1abc\\ndef"}',
        match: /control characters/i
      }
    ];

    for (const tc of cases) {
      const res = parseAiResponse(
        `\`\`\`clause-params\n${tc.json}\n\`\`\``,
        originalSource,
        currentParams,
        paramKinds
      );
      expect(res.paramsPatch, tc.name).toBeNull();
      expect(res.paramsPatchError, tc.name).toMatch(tc.match);
    }
  });
});
