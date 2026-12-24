import { describe, expect, it, vi } from 'vitest';
import {
  MODE_BITS,
  definitionFromOpening,
  encodeOpeningHex,
  getTemplateById,
  type DecodedOpening
} from '@clause/abi3';
import {
  AiClientError,
  createDefaultAuditAdapter,
  createDefaultVerifyAdapter,
  runVerifiedAiTurn,
  type AiChatRequest,
  type AiChatResponse,
  type AiConfig,
  type AiContextFlags,
  type AiContextInput,
  type VerifyCandidateResult,
  type VerifyLoopProgress
} from './index.js';

const BASE_CONFIG: AiConfig = {
  provider: 'openai',
  model: 'gpt-4o',
  apiKey: 'sk-test-secret-key-12345',
  customBaseUrl: '',
  rememberKey: false,
  autoRepair: true,
  maxRetries: 2
};

const BASE_FLAGS: AiContextFlags = {
  includeSource: true,
  includeParams: true,
  includeDiagnostics: false,
  includeZ3: false,
  includeAudit: false,
  includeOpening: false
};

const BASE_SOURCE = [
  'contract Wallet {',
  '  // original contract',
  '  postcondition retained >= min_retained',
  '}'
].join('\n');

const UPDATED_SOURCE = [
  'contract Wallet {',
  '  // updated contract',
  '  postcondition retained >= min_retained',
  '}'
].join('\n');

const FIXED_SOURCE = [
  'contract Wallet {',
  '  // fixed contract',
  '  postcondition retained >= min_retained',
  '}'
].join('\n');

const BASE_CONTEXT: AiContextInput = {
  fileName: 'wallet.pruv',
  source: BASE_SOURCE,
  params: {
    max_fee: '10000',
    deadline_height: '500'
  }
};

function makeChatResponse(text: string): AiChatResponse {
  return {
    text,
    model: BASE_CONFIG.model,
    provider: BASE_CONFIG.provider
  };
}

function makeAbortError(): Error {
  const err = new Error('The operation was aborted.');
  err.name = 'AbortError';
  return err;
}

describe('runVerifiedAiTurn', () => {
  it('returns prose_only for Q&A / explain_opening without calling verify', async () => {
    const progress: VerifyLoopProgress[] = [];
    const sendChatImpl = vi.fn(async (_req: AiChatRequest) =>
      makeChatResponse(
        'Recovery authority can sweep funds at height >= deadline_height. At height deadline - 1, claim remains active.'
      )
    );
    const verifyImpl = vi.fn(async (): Promise<VerifyCandidateResult> => {
      throw new Error('verify must not be called for prose_only');
    });

    const result = await runVerifiedAiTurn({
      config: BASE_CONFIG,
      task: 'explain_opening',
      userMessage: 'Who holds recovery authority?',
      context: BASE_CONTEXT,
      flags: BASE_FLAGS,
      onProgress: (p) => progress.push(p),
      sendChatImpl,
      verifyImpl
    });

    expect(result.status).toBe('prose_only');
    expect(result.proposedSource).toBeNull();
    expect(result.diff).toBeNull();
    expect(result.verification).toBeNull();
    expect(result.explanation).toContain('Recovery authority can sweep funds');
    expect(result.attempts).toHaveLength(1);
    expect(result.attempts[0]?.z3Status).toBe('skipped');
    expect(sendChatImpl).toHaveBeenCalledTimes(1);
    expect(verifyImpl).toHaveBeenCalledTimes(0);
    expect(progress.map((p) => p.phase)).toEqual(['generating', 'prose_only']);
  });

  it('short-circuits to prose_only with 0 /api/verify calls when attempt 0 echoes an identical .pruv block', async () => {
    const progress: VerifyLoopProgress[] = [];
    const sendChatImpl = vi.fn(async (_req: AiChatRequest) =>
      makeChatResponse(
        [
          'Hello! Here is your current contract unchanged.',
          '```pruv',
          BASE_SOURCE,
          '```'
        ].join('\n')
      )
    );
    const verifyImpl = vi.fn(async (): Promise<VerifyCandidateResult> => {
      throw new Error('verify must not be called for no-op echoed .pruv');
    });

    const result = await runVerifiedAiTurn({
      config: BASE_CONFIG,
      task: 'draft_or_edit',
      userMessage: 'hi, what does this contract do?',
      context: BASE_CONTEXT,
      flags: BASE_FLAGS,
      onProgress: (p) => progress.push(p),
      sendChatImpl,
      verifyImpl
    });

    expect(result.status).toBe('prose_only');
    expect(result.explanation).toBe('Hello! Here is your current contract unchanged.');
    expect(result.proposedSource).toBeNull();
    expect(result.paramsPatch).toBeNull();
    expect(result.paramsPatchError).toBeNull();
    expect(result.diff).toBeNull();
    expect(result.verification).toBeNull();
    expect(result.mergedParams).toEqual(BASE_CONTEXT.params);
    expect(result.attempts).toHaveLength(1);
    expect(result.attempts[0]?.z3Status).toBe('skipped');
    expect(sendChatImpl).toHaveBeenCalledTimes(1);
    expect(verifyImpl).toHaveBeenCalledTimes(0);
    expect(progress.map((p) => p.phase)).toEqual(['generating', 'prose_only']);
  });

  it('returns verified on first try with audit findings attached and expected progress phases', async () => {
    const progress: VerifyLoopProgress[] = [];
    const budgetOpening = getTemplateById('budget').defaultOpening;
    const lockedOpening: DecodedOpening = {
      ...budgetOpening,
      rules: {
        ...budgetOpening.rules,
        modes: budgetOpening.rules.modes & ~(MODE_BITS.CLAIM_CLOSE | MODE_BITS.RECOVERY_CLOSE),
        claimCanClose: false,
        recoveryCanClose: false
      }
    };

    const sendChatImpl = vi.fn(async (_req: AiChatRequest) =>
      makeChatResponse(
        [
          'Updated the contract comment.',
          '```pruv',
          UPDATED_SOURCE,
          '```',
          '```clause-params',
          '{"max_fee": "20000"}',
          '```'
        ].join('\n')
      )
    );
    const verifyImpl = vi.fn(async (input) => {
      expect(input.source).toBe(UPDATED_SOURCE);
      expect(input.params).toEqual({
        max_fee: '20000',
        deadline_height: '500'
      });
      return {
        reachable: true,
        compileOk: true,
        compileErrors: [],
        compiledContract: lockedOpening,
        z3Proved: true,
        z3Status: 'proved' as const,
        z3Summary: 'Z3 proved Query 1 feasible (sat) and postconditions hold (unsat).',
        z3Counterexample: null
      };
    });

    const result = await runVerifiedAiTurn({
      config: BASE_CONFIG,
      task: 'draft_or_edit',
      userMessage: 'Bump max_fee to 20000.',
      context: BASE_CONTEXT,
      flags: BASE_FLAGS,
      onProgress: (p) => progress.push(p),
      sendChatImpl,
      verifyImpl
    });

    expect(result.status).toBe('verified');
    expect(result.proposedSource).toBe(UPDATED_SOURCE);
    expect(result.paramsPatch).toEqual({ max_fee: '20000' });
    expect(result.mergedParams).toEqual({ max_fee: '20000', deadline_height: '500' });
    expect(result.paramsPatchError).toBeNull();
    expect(result.diff?.hasChanges).toBe(true);
    expect(result.attempts).toHaveLength(1);
    expect(result.verification?.compileOk).toBe(true);
    expect(result.verification?.z3Status).toBe('proved');
    expect(result.verification?.offlineFallback).toBe(false);
    expect(result.verification?.auditFindings.length).toBeGreaterThan(0);
    expect(result.verification?.highAuditCount).toBeGreaterThan(0);
    expect(
      result.verification?.auditFindings.some(
        (f) => f.id === 'recovery-reachability' && f.status === 'FAIL'
      )
    ).toBe(true);
    expect(sendChatImpl).toHaveBeenCalledTimes(1);
    expect(verifyImpl).toHaveBeenCalledTimes(1);
    expect(progress.map((p) => p.phase)).toEqual(['generating', 'verifying', 'verified']);
  });

  it('auto-repairs on compile error or Z3 counterexample and forwards exact diagnostics into repair prompt', async () => {
    const progress: VerifyLoopProgress[] = [];
    const requests: AiChatRequest[] = [];

    const sendChatImpl = vi.fn(async (req: AiChatRequest) => {
      requests.push(req);
      if (requests.length === 1) {
        return makeChatResponse(`First try.\n\`\`\`pruv\n${UPDATED_SOURCE}\n\`\`\``);
      }
      return makeChatResponse(`Fixed postcondition.\n\`\`\`pruv\n${FIXED_SOURCE}\n\`\`\``);
    });

    const verifyImpl = vi
      .fn()
      .mockResolvedValueOnce({
        reachable: true,
        compileOk: true,
        compileErrors: [],
        z3Proved: false,
        z3Status: 'counterexample',
        z3Summary: 'Postcondition retained >= min_retained violated.',
        z3Counterexample: {
          height: '499',
          payout: '10000000000000000001'
        }
      } satisfies VerifyCandidateResult)
      .mockResolvedValueOnce({
        reachable: true,
        compileOk: true,
        compileErrors: [],
        z3Proved: true,
        z3Status: 'proved',
        z3Summary: 'Verified.',
        z3Counterexample: null
      } satisfies VerifyCandidateResult);

    const result = await runVerifiedAiTurn({
      config: BASE_CONFIG,
      task: 'draft_or_edit',
      userMessage: 'Update wallet contract.',
      context: BASE_CONTEXT,
      flags: BASE_FLAGS,
      onProgress: (p) => progress.push(p),
      sendChatImpl,
      verifyImpl
    });

    expect(result.status).toBe('verified');
    expect(result.proposedSource).toBe(FIXED_SOURCE);
    expect(result.attempts).toHaveLength(2);
    expect(result.attempts[0]?.passed).toBe(false);
    expect(result.attempts[0]?.z3Status).toBe('counterexample');
    expect(result.attempts[1]?.passed).toBe(true);
    expect(sendChatImpl).toHaveBeenCalledTimes(2);
    expect(verifyImpl).toHaveBeenCalledTimes(2);

    // Bounded history: original user prompt + failed assistant reply + repair prompt.
    const repairMessages = requests[1]!.messages;
    expect(repairMessages).toHaveLength(3);
    expect(repairMessages[0]?.role).toBe('user');
    expect(repairMessages[1]?.role).toBe('assistant');
    expect(repairMessages[1]?.content).toContain(UPDATED_SOURCE);
    expect(repairMessages[2]?.role).toBe('user');
    expect(repairMessages[2]?.content).toContain('Repair attempt 1 of 2.');
    expect(repairMessages[2]?.content).toContain('Postcondition retained >= min_retained violated.');
    expect(repairMessages[2]?.content).toContain('height = 499');
    expect(repairMessages[2]?.content).toContain('payout = 10000000000000000001');

    expect(progress.map((p) => p.phase)).toEqual([
      'generating',
      'verifying',
      'repairing',
      'verifying',
      'verified'
    ]);
  });

  it('exhausts maxRetries=2 with 3 LLM calls, 3 verify calls, and full 3-attempt trail', async () => {
    const progress: VerifyLoopProgress[] = [];
    const sendChatImpl = vi.fn(async (_req: AiChatRequest) =>
      makeChatResponse(`Attempt.\n\`\`\`pruv\n${UPDATED_SOURCE}\n\`\`\``)
    );
    const verifyImpl = vi.fn(async (): Promise<VerifyCandidateResult> => ({
      reachable: true,
      compileOk: false,
      compileErrors: ['line 3, col 5: unknown opcode foo'],
      z3Proved: false,
      z3Status: 'skipped',
      z3Summary: null,
      z3Counterexample: null
    }));

    const result = await runVerifiedAiTurn({
      config: { ...BASE_CONFIG, autoRepair: true, maxRetries: 2 },
      task: 'draft_or_edit',
      userMessage: 'Add custom opcode.',
      context: BASE_CONTEXT,
      flags: BASE_FLAGS,
      onProgress: (p) => progress.push(p),
      sendChatImpl,
      verifyImpl
    });

    expect(result.status).toBe('unverified');
    expect(result.proposedSource).toBe(UPDATED_SOURCE);
    expect(result.diff?.hasChanges).toBe(true);
    expect(result.verification?.compileOk).toBe(false);
    expect(result.verification?.compileErrors).toEqual(['line 3, col 5: unknown opcode foo']);
    expect(result.verification?.offlineFallback).toBe(false);
    expect(result.attempts).toHaveLength(3);
    expect(result.attempts.map((a) => a.attempt)).toEqual([0, 1, 2]);
    expect(sendChatImpl).toHaveBeenCalledTimes(3);
    expect(verifyImpl).toHaveBeenCalledTimes(3);
    expect(progress.map((p) => p.phase)).toEqual([
      'generating',
      'verifying',
      'repairing',
      'verifying',
      'repairing',
      'verifying',
      'unverified'
    ]);
  });

  it('makes 0 repair calls when autoRepair is false', async () => {
    const sendChatImpl = vi.fn(async () =>
      makeChatResponse(`Draft.\n\`\`\`pruv\n${UPDATED_SOURCE}\n\`\`\``)
    );
    const verifyImpl = vi.fn(async (): Promise<VerifyCandidateResult> => ({
      reachable: true,
      compileOk: false,
      compileErrors: ['line 2: syntax error'],
      z3Proved: false,
      z3Status: 'skipped',
      z3Summary: null,
      z3Counterexample: null
    }));

    const result = await runVerifiedAiTurn({
      config: { ...BASE_CONFIG, autoRepair: false, maxRetries: 2 },
      task: 'draft_or_edit',
      userMessage: 'Edit contract.',
      context: BASE_CONTEXT,
      flags: BASE_FLAGS,
      sendChatImpl,
      verifyImpl
    });

    expect(result.status).toBe('unverified');
    expect(result.attempts).toHaveLength(1);
    expect(sendChatImpl).toHaveBeenCalledTimes(1);
    expect(verifyImpl).toHaveBeenCalledTimes(1);
  });

  it('clamps maxRetries strictly to 2 even if caller passes 99', async () => {
    const progress: VerifyLoopProgress[] = [];
    const sendChatImpl = vi.fn(async () =>
      makeChatResponse(`Draft.\n\`\`\`pruv\n${UPDATED_SOURCE}\n\`\`\``)
    );
    const verifyImpl = vi.fn(async (): Promise<VerifyCandidateResult> => ({
      reachable: true,
      compileOk: false,
      compileErrors: ['compile error'],
      z3Proved: false,
      z3Status: 'skipped',
      z3Summary: null,
      z3Counterexample: null
    }));

    const result = await runVerifiedAiTurn({
      config: { ...BASE_CONFIG, autoRepair: true, maxRetries: 99 },
      task: 'draft_or_edit',
      userMessage: 'Edit contract.',
      context: BASE_CONTEXT,
      flags: BASE_FLAGS,
      onProgress: (p) => progress.push(p),
      sendChatImpl,
      verifyImpl
    });

    expect(result.status).toBe('unverified');
    expect(sendChatImpl).toHaveBeenCalledTimes(3);
    expect(verifyImpl).toHaveBeenCalledTimes(3);
    expect(progress.every((p) => p.maxRetries === 2)).toBe(true);
  });

  it('fails closed on paramsPatchError and feeds it into repair loop', async () => {
    const requests: AiChatRequest[] = [];
    const sendChatImpl = vi.fn(async (req: AiChatRequest) => {
      requests.push(req);
      if (requests.length === 1) {
        return makeChatResponse(
          [
            'Bad numeric param.',
            '```pruv',
            UPDATED_SOURCE,
            '```',
            '```clause-params',
            '{"max_fee": 20000}',
            '```'
          ].join('\n')
        );
      }
      return makeChatResponse(
        [
          'Quoted canonical decimal string.',
          '```pruv',
          UPDATED_SOURCE,
          '```',
          '```clause-params',
          '{"max_fee": "20000"}',
          '```'
        ].join('\n')
      );
    });
    const verifyImpl = vi.fn(async (): Promise<VerifyCandidateResult> => ({
      reachable: true,
      compileOk: true,
      compileErrors: [],
      z3Proved: true,
      z3Status: 'proved',
      z3Summary: 'Verified.',
      z3Counterexample: null
    }));

    const result = await runVerifiedAiTurn({
      config: BASE_CONFIG,
      task: 'draft_or_edit',
      userMessage: 'Set max_fee to 20000.',
      context: BASE_CONTEXT,
      flags: BASE_FLAGS,
      sendChatImpl,
      verifyImpl
    });

    expect(result.status).toBe('verified');
    expect(result.attempts).toHaveLength(2);
    expect(result.attempts[0]?.compileOk).toBe(false);
    expect(result.attempts[0]?.passed).toBe(false);
    expect(result.attempts[0]?.compileErrors[0]).toContain('not a raw JSON number');
    // Attempt 0 must NOT have called verify with dropped malformed params.
    expect(verifyImpl).toHaveBeenCalledTimes(1);
    expect(requests[1]?.messages[2]?.content).toContain('not a raw JSON number');
  });

  it('preserves paramsPatchError as unverified when autoRepair is disabled', async () => {
    const sendChatImpl = vi.fn(async () =>
      makeChatResponse(
        [
          'Bad param.',
          '```pruv',
          UPDATED_SOURCE,
          '```',
          '```clause-params',
          '{"max_fee": "00123"}',
          '```'
        ].join('\n')
      )
    );
    const verifyImpl = vi.fn();

    const result = await runVerifiedAiTurn({
      config: { ...BASE_CONFIG, autoRepair: false, maxRetries: 0 },
      task: 'draft_or_edit',
      userMessage: 'Update max_fee.',
      context: BASE_CONTEXT,
      flags: BASE_FLAGS,
      sendChatImpl,
      verifyImpl
    });

    expect(result.status).toBe('unverified');
    expect(result.paramsPatchError).toContain('canonical u64 decimal string');
    expect(result.verification?.compileOk).toBe(false);
    expect(result.verification?.compileErrors[0]).toContain('canonical u64 decimal string');
    expect(verifyImpl).toHaveBeenCalledTimes(0);
  });

  it('fails closed if a repair reply drops the ```pruv block', async () => {
    const sendChatImpl = vi
      .fn()
      .mockResolvedValueOnce(makeChatResponse(`Initial.\n\`\`\`pruv\n${UPDATED_SOURCE}\n\`\`\``))
      .mockResolvedValueOnce(makeChatResponse('Sorry, just explaining without code now.'));

    const verifyImpl = vi.fn(async (): Promise<VerifyCandidateResult> => ({
      reachable: true,
      compileOk: false,
      compileErrors: ['line 2: invalid statement'],
      z3Proved: false,
      z3Status: 'skipped',
      z3Summary: null,
      z3Counterexample: null
    }));

    const result = await runVerifiedAiTurn({
      config: { ...BASE_CONFIG, autoRepair: true, maxRetries: 1 },
      task: 'draft_or_edit',
      userMessage: 'Fix contract.',
      context: BASE_CONTEXT,
      flags: BASE_FLAGS,
      sendChatImpl,
      verifyImpl
    });

    expect(result.status).toBe('unverified');
    expect(result.proposedSource).toBeNull();
    expect(result.attempts).toHaveLength(2);
    expect(result.attempts[1]?.compileOk).toBe(false);
    expect(result.attempts[1]?.compileErrors[0]).toContain('omitted a complete ```pruv code block');
    expect(verifyImpl).toHaveBeenCalledTimes(1);
  });

  it('cancels immediately during generating without calling verify', async () => {
    const controller = new AbortController();
    const progress: VerifyLoopProgress[] = [];

    const sendChatImpl = vi.fn(async (req: AiChatRequest) => {
      controller.abort();
      if (req.signal?.aborted) {
        throw new AiClientError('aborted', 'AI request was aborted.', { retryable: false });
      }
      return makeChatResponse(`\`\`\`pruv\n${UPDATED_SOURCE}\n\`\`\``);
    });
    const verifyImpl = vi.fn();

    const result = await runVerifiedAiTurn({
      config: BASE_CONFIG,
      task: 'draft_or_edit',
      userMessage: 'Edit contract.',
      context: BASE_CONTEXT,
      flags: BASE_FLAGS,
      signal: controller.signal,
      onProgress: (p) => progress.push(p),
      sendChatImpl,
      verifyImpl
    });

    expect(result.status).toBe('cancelled');
    expect(verifyImpl).toHaveBeenCalledTimes(0);
    expect(progress.map((p) => p.phase)).toEqual(['generating', 'cancelled']);
  });

  it('cancels immediately during verifying without triggering repairs', async () => {
    const controller = new AbortController();
    const progress: VerifyLoopProgress[] = [];

    const sendChatImpl = vi.fn(async () =>
      makeChatResponse(`\`\`\`pruv\n${UPDATED_SOURCE}\n\`\`\``)
    );
    const verifyImpl = vi.fn(async () => {
      controller.abort();
      throw makeAbortError();
    });

    const result = await runVerifiedAiTurn({
      config: BASE_CONFIG,
      task: 'draft_or_edit',
      userMessage: 'Edit contract.',
      context: BASE_CONTEXT,
      flags: BASE_FLAGS,
      signal: controller.signal,
      onProgress: (p) => progress.push(p),
      sendChatImpl,
      verifyImpl
    });

    expect(result.status).toBe('cancelled');
    expect(sendChatImpl).toHaveBeenCalledTimes(1);
    expect(verifyImpl).toHaveBeenCalledTimes(1);
    expect(progress.map((p) => p.phase)).toEqual(['generating', 'verifying', 'cancelled']);
  });

  it('cancels immediately during repairing without making a second verify call', async () => {
    const controller = new AbortController();
    const progress: VerifyLoopProgress[] = [];

    const sendChatImpl = vi
      .fn()
      .mockResolvedValueOnce(makeChatResponse(`\`\`\`pruv\n${UPDATED_SOURCE}\n\`\`\``))
      .mockImplementationOnce(async () => {
        controller.abort();
        throw new AiClientError('aborted', 'AI request was aborted.', { retryable: false });
      });

    const verifyImpl = vi.fn(async (): Promise<VerifyCandidateResult> => ({
      reachable: true,
      compileOk: false,
      compileErrors: ['line 1: compile failure'],
      z3Proved: false,
      z3Status: 'skipped',
      z3Summary: null,
      z3Counterexample: null
    }));

    const result = await runVerifiedAiTurn({
      config: BASE_CONFIG,
      task: 'draft_or_edit',
      userMessage: 'Edit contract.',
      context: BASE_CONTEXT,
      flags: BASE_FLAGS,
      signal: controller.signal,
      onProgress: (p) => progress.push(p),
      sendChatImpl,
      verifyImpl
    });

    expect(result.status).toBe('cancelled');
    expect(sendChatImpl).toHaveBeenCalledTimes(2);
    expect(verifyImpl).toHaveBeenCalledTimes(1);
    expect(progress.map((p) => p.phase)).toEqual([
      'generating',
      'verifying',
      'repairing',
      'cancelled'
    ]);
  });

  it('returns unverified with offlineFallback=true and 0 repairs when verifier is unreachable', async () => {
    const sendChatImpl = vi.fn(async () =>
      makeChatResponse(`Offline draft.\n\`\`\`pruv\n${UPDATED_SOURCE}\n\`\`\``)
    );
    const verifyImpl = vi.fn(async (): Promise<VerifyCandidateResult> => ({
      reachable: false,
      offlineMessage: 'Verification API is unreachable: Failed to fetch',
      compileOk: false,
      compileErrors: [],
      z3Proved: false,
      z3Status: 'offline',
      z3Summary: 'Verification API is unreachable: Failed to fetch',
      z3Counterexample: null
    }));

    const result = await runVerifiedAiTurn({
      config: BASE_CONFIG,
      task: 'draft_or_edit',
      userMessage: 'Edit contract.',
      context: BASE_CONTEXT,
      flags: BASE_FLAGS,
      sendChatImpl,
      verifyImpl
    });

    expect(result.status).toBe('unverified');
    expect(result.proposedSource).toBe(UPDATED_SOURCE);
    expect(result.diff?.hasChanges).toBe(true);
    expect(result.verification?.offlineFallback).toBe(true);
    expect(result.verification?.z3Status).toBe('offline');
    expect(result.attempts).toHaveLength(1);
    expect(sendChatImpl).toHaveBeenCalledTimes(1);
    expect(verifyImpl).toHaveBeenCalledTimes(1);
  });

  it('surfaces LLM errors cleanly with API key redaction', async () => {
    const sendChatImpl = vi.fn(async () => {
      throw new AiClientError(
        'auth',
        `Authentication failed (HTTP 401): invalid key ${BASE_CONFIG.apiKey}`,
        { status: 401, retryable: false }
      );
    });

    const result = await runVerifiedAiTurn({
      config: BASE_CONFIG,
      task: 'draft_or_edit',
      userMessage: 'Edit contract.',
      context: BASE_CONTEXT,
      flags: BASE_FLAGS,
      sendChatImpl
    });

    expect(result.status).toBe('error');
    expect(result.error?.code).toBe('auth');
    expect(result.error?.message).toContain('[REDACTED]');
    expect(result.error?.message).not.toContain(BASE_CONFIG.apiKey);
  });
});

describe('createDefaultVerifyAdapter', () => {
  it('calls /api/verify then /api/compile with canonical decimal-string params, forwards abort, and classifies verified with compiledContract', async () => {
    const controller = new AbortController();
    const calls: Array<{ url: string; body: string; signal: AbortSignal | undefined }> = [];
    const expectedDef = definitionFromOpening(getTemplateById('budget').defaultOpening);

    const fetchImpl = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      const urlStr = String(url);
      const signal = init?.signal ?? undefined;
      calls.push({ url: urlStr, body: String(init?.body ?? ''), signal });
      expect(signal).toBeInstanceOf(AbortSignal);
      expect(signal?.aborted).toBe(false);

      if (urlStr.endsWith('/api/verify')) {
        return new Response(
          JSON.stringify({
            ok: true,
            feasible: true,
            verified: true,
            verdict: 'Verified',
            query1: 'sat',
            query2: 'unsat',
            counterexample: null,
            rawModel: null,
            smt: '(check-sat)',
            durationMs: 42,
            rawOutput: 'sat\nunsat'
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }

      return new Response(
        JSON.stringify({
          ok: true,
          definition: expectedDef
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }) as unknown as typeof fetch;

    const adapter = createDefaultVerifyAdapter({
      fetchImpl,
      baseUrl: 'http://127.0.0.1:8787'
    });
    const res = await adapter({
      source: UPDATED_SOURCE,
      params: { max_fee: '18446744073709551615', deadline_height: '500' },
      signal: controller.signal
    });

    expect(calls).toHaveLength(2);
    expect(calls[0]?.url).toBe('http://127.0.0.1:8787/api/verify');
    expect(calls[1]?.url).toBe('http://127.0.0.1:8787/api/compile');
    for (const c of calls) {
      expect(JSON.parse(c.body)).toEqual({
        source: UPDATED_SOURCE,
        params: { max_fee: '18446744073709551615', deadline_height: '500' }
      });
      expect(c.signal).toBeInstanceOf(AbortSignal);
    }

    expect(res.reachable).toBe(true);
    expect(res.compileOk).toBe(true);
    expect(res.z3Proved).toBe(true);
    expect(res.z3Status).toBe('proved');
    expect(res.z3Counterexample).toBeNull();
    expect(res.compiledContract).toEqual(expectedDef);

    const audit = createDefaultAuditAdapter();
    const findings = await audit(res.compiledContract);
    expect(findings.length).toBeGreaterThan(0);
  });

  it('falls back gracefully when /api/compile fails without breaking verification', async () => {
    const fetchImpl = vi.fn(async (url: string | URL | Request) => {
      if (String(url).endsWith('/api/verify')) {
        return new Response(
          JSON.stringify({
            ok: true,
            feasible: true,
            verified: true,
            verdict: 'Verified',
            query1: 'sat',
            query2: 'unsat',
            counterexample: null,
            rawModel: null,
            smt: '(check-sat)',
            durationMs: 12,
            rawOutput: 'sat\nunsat'
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      throw new TypeError('compile unavailable');
    }) as unknown as typeof fetch;

    const adapter = createDefaultVerifyAdapter({ fetchImpl, baseUrl: '' });
    const res = await adapter({ source: UPDATED_SOURCE, params: {} });

    expect(res.reachable).toBe(true);
    expect(res.compileOk).toBe(true);
    expect(res.z3Proved).toBe(true);
    expect(res.z3Status).toBe('proved');
    expect(res.compiledContract).toBeUndefined();
  });

  it('skips /api/compile when /api/verify already provides definition', async () => {
    const expectedDef = definitionFromOpening(getTemplateById('budget').defaultOpening);
    const fetchImpl = vi.fn(async () =>
      new Response(
        JSON.stringify({
          ok: true,
          feasible: true,
          verified: true,
          verdict: 'Verified',
          query1: 'sat',
          query2: 'unsat',
          counterexample: null,
          rawModel: null,
          smt: '(check-sat)',
          durationMs: 10,
          rawOutput: 'sat\nunsat',
          definition: expectedDef
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )
    ) as unknown as typeof fetch;

    const adapter = createDefaultVerifyAdapter({ fetchImpl, baseUrl: '' });
    const res = await adapter({ source: UPDATED_SOURCE, params: {} });

    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(res.compiledContract).toEqual(expectedDef);
  });

  it('propagates caller abort during /api/compile fallback as AbortError', async () => {
    const controller = new AbortController();
    const fetchImpl = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      if (String(url).endsWith('/api/verify')) {
        return new Response(
          JSON.stringify({
            ok: true,
            feasible: true,
            verified: true,
            verdict: 'Verified',
            query1: 'sat',
            query2: 'unsat',
            counterexample: null,
            rawModel: null,
            smt: '(check-sat)',
            durationMs: 10,
            rawOutput: 'sat\nunsat'
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      controller.abort();
      if (init?.signal?.aborted) {
        throw makeAbortError();
      }
      return new Response('{}', { status: 200 });
    }) as unknown as typeof fetch;

    const adapter = createDefaultVerifyAdapter({ fetchImpl, baseUrl: '' });
    await expect(
      adapter({ source: UPDATED_SOURCE, params: {}, signal: controller.signal })
    ).rejects.toMatchObject({ name: 'AbortError' });
  });

  it('classifies counterexample responses cleanly', async () => {
    const fetchImpl = vi.fn(async () =>
      new Response(
        JSON.stringify({
          ok: true,
          feasible: true,
          verified: false,
          verdict: 'Counterexample',
          query1: 'sat',
          query2: 'sat',
          counterexample: { fee: '5000', payout: '999999999999999999' },
          rawModel: '(model)',
          smt: '(check-sat)',
          durationMs: 55,
          rawOutput: 'sat\nsat'
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )
    ) as unknown as typeof fetch;

    const adapter = createDefaultVerifyAdapter({ fetchImpl, baseUrl: '' });
    const res = await adapter({ source: UPDATED_SOURCE, params: {} });

    expect(res.reachable).toBe(true);
    expect(res.compileOk).toBe(true);
    expect(res.z3Proved).toBe(false);
    expect(res.z3Status).toBe('counterexample');
    expect(res.z3Counterexample).toEqual({ fee: '5000', payout: '999999999999999999' });
  });

  it('classifies compile-error (422) responses cleanly', async () => {
    const fetchImpl = vi.fn(async () =>
      new Response(
        JSON.stringify({
          ok: false,
          error: 'Cannot verify: compile/SMT error',
          diagnostics: [{ line: 4, column: 2, message: 'undefined identifier x' }]
        }),
        { status: 422, headers: { 'Content-Type': 'application/json' } }
      )
    ) as unknown as typeof fetch;

    const adapter = createDefaultVerifyAdapter({ fetchImpl, baseUrl: '' });
    const res = await adapter({ source: UPDATED_SOURCE, params: {} });

    expect(res.reachable).toBe(true);
    expect(res.compileOk).toBe(false);
    expect(res.compileErrors).toEqual(['line 4, col 2: undefined identifier x']);
    expect(res.z3Proved).toBe(false);
    expect(res.z3Status).toBe('skipped');
  });

  it('classifies network errors and HTTP 5xx as offline', async () => {
    const netFailFetch = vi.fn(async () => {
      throw new TypeError('Failed to fetch');
    }) as unknown as typeof fetch;
    const netAdapter = createDefaultVerifyAdapter({ fetchImpl: netFailFetch, baseUrl: '' });
    const netRes = await netAdapter({ source: UPDATED_SOURCE, params: {} });

    expect(netRes.reachable).toBe(false);
    expect(netRes.z3Status).toBe('offline');
    expect(netRes.offlineMessage).toContain('unreachable');

    const serverFailFetch = vi.fn(
      async () => new Response('Internal error', { status: 502 })
    ) as unknown as typeof fetch;
    const serverAdapter = createDefaultVerifyAdapter({ fetchImpl: serverFailFetch, baseUrl: '' });
    const serverRes = await serverAdapter({ source: UPDATED_SOURCE, params: {} });

    expect(serverRes.reachable).toBe(false);
    expect(serverRes.z3Status).toBe('offline');
    expect(serverRes.offlineMessage).toContain('HTTP 502');
  });

  it('propagates caller abort as AbortError instead of offline', async () => {
    const controller = new AbortController();
    const fetchImpl = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      controller.abort();
      if (init?.signal?.aborted) {
        throw makeAbortError();
      }
      return new Response('{}', { status: 200 });
    }) as unknown as typeof fetch;

    const adapter = createDefaultVerifyAdapter({ fetchImpl, baseUrl: '' });
    await expect(
      adapter({ source: UPDATED_SOURCE, params: {}, signal: controller.signal })
    ).rejects.toMatchObject({ name: 'AbortError' });
  });
});

describe('createDefaultAuditAdapter', () => {
  it('runs @clause/abi3 runSecurityAudit on DecodedOpening, CustomProgramDefinition, and opening hex', () => {
    const opening = getTemplateById('budget').defaultOpening;
    const definition = definitionFromOpening(opening);
    const hex = encodeOpeningHex(opening);
    const audit = createDefaultAuditAdapter();

    const fromOpening = audit(opening) as ReturnType<typeof audit> & Array<{ id: string }>;
    const fromDef = audit(definition) as ReturnType<typeof audit> & Array<{ id: string }>;
    const fromHex = audit(hex) as ReturnType<typeof audit> & Array<{ id: string }>;

    expect(fromOpening.length).toBeGreaterThan(0);
    expect(fromDef).toEqual(fromOpening);
    expect(fromHex).toEqual(fromOpening);
  });
});
