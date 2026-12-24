import {
  OPENING_MAGIC,
  decodeOpeningHex,
  openingFromDefinition,
  runSecurityAudit,
  type CustomProgramDefinition,
  type DecodedOpening
} from '@clause/abi3';
import { getApiBaseUrl, type ApiDiagnostic, type VerifyResponse } from '../api.js';
import {
  computeLineDiff,
  parseAiResponse,
  type ParamKind,
  type ParsedAiResponse
} from './patch-parser.js';
import {
  buildPromptPayload,
  buildRepairPrompt,
  type AiAuditFindingInput,
  type AiContextFlags,
  type AiContextInput,
  type AiTaskKind
} from './prompts.js';
import { redactSecrets, sendChat } from './providers.js';
import {
  AiClientError,
  type AiChatRequest,
  type AiChatResponse,
  type AiConfig,
  type AiMessage
} from './types.js';

export type VerifyLoopPhase =
  | 'idle'
  | 'generating'
  | 'verifying'
  | 'repairing'
  | 'verified'
  | 'unverified'
  | 'prose_only'
  | 'cancelled'
  | 'error';

export type VerifyZ3Status =
  | 'proved'
  | 'counterexample'
  | 'infeasible'
  | 'unknown'
  | 'skipped'
  | 'offline';

export type VerifyLoopStatus =
  | 'verified'
  | 'unverified'
  | 'prose_only'
  | 'cancelled'
  | 'error';

export interface VerifyAttemptRecord {
  attempt: number;
  rawResponse: string;
  parsed: ParsedAiResponse;
  mergedParams: Record<string, string>;
  compileOk: boolean;
  compileErrors: string[];
  z3Status: VerifyZ3Status;
  z3Summary: string | null;
  z3Counterexample: unknown | null;
  auditFindings: AiAuditFindingInput[];
  highAuditCount: number;
  passed: boolean;
  failureReason: string | null;
}

export interface VerifyLoopProgress {
  phase: VerifyLoopPhase;
  attempt: number;
  maxRetries: number;
  message: string;
}

export interface VerifyLoopVerification {
  compileOk: boolean;
  compileErrors: string[];
  z3Status: VerifyZ3Status;
  z3Summary: string | null;
  z3Counterexample: unknown | null;
  auditFindings: AiAuditFindingInput[];
  highAuditCount: number;
  offlineFallback: boolean;
}

export interface VerifyLoopResult {
  status: VerifyLoopStatus;
  explanation: string;
  proposedSource: string | null;
  paramsPatch: Record<string, string> | null;
  mergedParams: Record<string, string>;
  paramsPatchError: string | null;
  diff: ReturnType<typeof computeLineDiff> | null;
  verification: VerifyLoopVerification | null;
  attempts: VerifyAttemptRecord[];
  error?: AiClientError;
}

export interface VerifyCandidateInput {
  source: string;
  params: Record<string, string>;
  signal?: AbortSignal;
}

export interface VerifyCandidateResult {
  reachable: boolean;
  offlineMessage?: string;
  compileOk: boolean;
  compileErrors: string[];
  compiledContract?: unknown;
  z3Proved: boolean;
  z3Status: VerifyZ3Status;
  z3Summary: string | null;
  z3Counterexample: unknown | null;
}

export type VerifyAdapter = (input: VerifyCandidateInput) => Promise<VerifyCandidateResult>;

export type AuditAdapter = (
  compiledContract: unknown
) => AiAuditFindingInput[] | Promise<AiAuditFindingInput[]>;

export type SendChatAdapter = (req: AiChatRequest) => Promise<AiChatResponse>;

export interface DefaultVerifyAdapterOptions {
  fetchImpl?: typeof fetch;
  baseUrl?: string;
  timeoutMs?: number;
}

export interface RunVerifiedAiTurnInput {
  config: AiConfig;
  task: AiTaskKind;
  userMessage: string;
  context: AiContextInput;
  flags: AiContextFlags;
  paramKinds?: Record<string, ParamKind>;
  signal?: AbortSignal;
  onProgress?: (progress: VerifyLoopProgress) => void;
  sendChatImpl?: SendChatAdapter;
  verifyImpl?: VerifyAdapter;
  auditImpl?: AuditAdapter;
}

const MAX_ALLOWED_RETRIES = 2;
const DEFAULT_VERIFY_TIMEOUT_MS = 30_000;

function clampMaxRetries(config: AiConfig): number {
  if (!config.autoRepair) return 0;
  const raw = Number.isFinite(config.maxRetries) ? Math.floor(config.maxRetries) : 0;
  return Math.max(0, Math.min(MAX_ALLOWED_RETRIES, raw));
}

function isAbortError(err: unknown, signal?: AbortSignal): boolean {
  if (signal?.aborted) return true;
  if (err instanceof AiClientError && err.code === 'aborted') return true;
  if (err && typeof err === 'object' && 'name' in err) {
    return (err as { name?: unknown }).name === 'AbortError';
  }
  return false;
}

function createAbortError(): Error {
  const err = new Error('Verification request was aborted.');
  err.name = 'AbortError';
  return err;
}

function formatApiDiagnostic(diag: ApiDiagnostic): string {
  if (diag.line !== null) {
    const loc =
      diag.column !== null ? `line ${diag.line}, col ${diag.column}` : `line ${diag.line}`;
    return `${loc}: ${diag.message}`;
  }
  return diag.message;
}

function toCounterexampleRecord(value: unknown): Record<string, string> | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return null;
  }
  const entries = Object.entries(value as Record<string, unknown>);
  if (entries.length === 0) return null;
  const record: Record<string, string> = {};
  for (const [k, v] of entries) {
    if (typeof v === 'string') {
      record[k] = v;
    } else if (typeof v === 'bigint' || typeof v === 'boolean' || typeof v === 'number') {
      record[k] = String(v);
    } else if (v !== null && v !== undefined) {
      try {
        record[k] = JSON.stringify(v);
      } catch {
        record[k] = String(v);
      }
    }
  }
  return Object.keys(record).length > 0 ? record : null;
}

function normalizeAiError(err: unknown, apiKey?: string): AiClientError {
  if (err instanceof AiClientError) {
    return new AiClientError(err.code, redactSecrets(err.message, apiKey), {
      status: err.status,
      retryable: err.retryable,
      cause: err
    });
  }
  const raw = err instanceof Error ? err.message : String(err);
  return new AiClientError('provider_error', redactSecrets(raw, apiKey), {
    retryable: false,
    cause: err
  });
}

function buildFailureReason(attempt: {
  paramsPatchError: string | null;
  compileOk: boolean;
  compileErrors: string[];
  z3Status: VerifyZ3Status;
  z3Summary: string | null;
}): string {
  if (attempt.paramsPatchError) return attempt.paramsPatchError;
  if (!attempt.compileOk) {
    return attempt.compileErrors[0] ?? 'Compilation failed.';
  }
  if (attempt.z3Status === 'counterexample') {
    return attempt.z3Summary ?? 'Z3 found a counterexample violating a postcondition.';
  }
  if (attempt.z3Status === 'infeasible') {
    return attempt.z3Summary ?? 'Z3 Query 1 is infeasible (unsat).';
  }
  if (attempt.z3Status === 'offline') {
    return attempt.z3Summary ?? 'Verification API is unreachable.';
  }
  return attempt.z3Summary ?? 'Z3 did not prove the contract.';
}

function isDecodedOpening(value: unknown): value is DecodedOpening {
  if (!value || typeof value !== 'object') return false;
  const candidate = value as Record<string, unknown>;
  return (
    candidate.magic === OPENING_MAGIC &&
    Array.isArray(candidate.program) &&
    candidate.rules !== null &&
    typeof candidate.rules === 'object'
  );
}

function offlineResult(message: string): VerifyCandidateResult {
  return {
    reachable: false,
    offlineMessage: message,
    compileOk: false,
    compileErrors: [],
    z3Proved: false,
    z3Status: 'offline',
    z3Summary: message,
    z3Counterexample: null
  };
}

type PostJsonOutcome =
  | { kind: 'response'; res: Response }
  | { kind: 'timeout' }
  | { kind: 'network'; detail: string };

async function postJsonWithTimeout(
  fetchImpl: typeof fetch,
  url: string,
  body: string,
  callerSignal: AbortSignal | undefined,
  timeoutMs: number
): Promise<PostJsonOutcome> {
  const controller = new AbortController();
  let timedOut = false;

  const onCallerAbort = () => {
    controller.abort(callerSignal?.reason);
  };
  if (callerSignal) {
    callerSignal.addEventListener('abort', onCallerAbort, { once: true });
  }

  const timer =
    timeoutMs > 0
      ? setTimeout(() => {
          timedOut = true;
          controller.abort();
        }, timeoutMs)
      : null;

  try {
    const res = await fetchImpl(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body,
      signal: controller.signal
    });
    return { kind: 'response', res };
  } catch (err) {
    if (callerSignal?.aborted) {
      throw err instanceof Error && err.name === 'AbortError' ? err : createAbortError();
    }
    if (timedOut) {
      return { kind: 'timeout' };
    }
    if (isAbortError(err)) {
      throw err;
    }
    const detail = err instanceof Error && err.message ? `: ${err.message}` : '';
    return { kind: 'network', detail };
  } finally {
    if (timer !== null) clearTimeout(timer);
    if (callerSignal) callerSignal.removeEventListener('abort', onCallerAbort);
  }
}

async function fetchCompiledContractFallback(
  fetchImpl: typeof fetch,
  base: string,
  body: string,
  callerSignal: AbortSignal | undefined,
  timeoutMs: number
): Promise<unknown> {
  const outcome = await postJsonWithTimeout(
    fetchImpl,
    `${base}/api/compile`,
    body,
    callerSignal,
    timeoutMs
  );
  if (outcome.kind !== 'response' || !outcome.res.ok) {
    return undefined;
  }
  try {
    const data = (await outcome.res.json()) as {
      ok?: boolean;
      definition?: unknown;
      opening_hex?: unknown;
    };
    if (!data || typeof data !== 'object' || data.ok !== true) {
      return undefined;
    }
    if (data.definition !== undefined && data.definition !== null) {
      return data.definition;
    }
    if (typeof data.opening_hex === 'string' && data.opening_hex.length > 0) {
      return data.opening_hex;
    }
    return undefined;
  } catch {
    return undefined;
  }
}

/**
 * Default production verify adapter calling Clause's `/api/verify` endpoint.
 * When `/api/verify` succeeds without returning a compiled definition, it also
 * calls `/api/compile` (with graceful fallback on failure) so `runSecurityAudit`
 * can inspect real compiled findings.
 * Forwards caller `AbortSignal` and classifies unreachable / network / 5xx responses
 * cleanly as `{ reachable: false, z3Status: 'offline', ... }`.
 */
export function createDefaultVerifyAdapter(
  options: DefaultVerifyAdapterOptions = {}
): VerifyAdapter {
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  const timeoutMs = options.timeoutMs ?? DEFAULT_VERIFY_TIMEOUT_MS;

  return async (input: VerifyCandidateInput): Promise<VerifyCandidateResult> => {
    if (input.signal?.aborted) {
      throw createAbortError();
    }
    if (typeof fetchImpl !== 'function') {
      return offlineResult('fetch is unavailable in this environment.');
    }

    const base = (options.baseUrl ?? getApiBaseUrl()).replace(/\/+$/, '');
    const url = `${base}/api/verify`;
    const canonicalParams: Record<string, string> = { ...input.params };
    const body = JSON.stringify({
      source: input.source,
      params: canonicalParams
    });

    const outcome = await postJsonWithTimeout(fetchImpl, url, body, input.signal, timeoutMs);
    if (outcome.kind === 'timeout') {
      return offlineResult('Verification API request timed out.');
    }
    if (outcome.kind === 'network') {
      return offlineResult(`Verification API is unreachable${outcome.detail}`);
    }
    const res = outcome.res;

    if (res.status >= 500) {
      return offlineResult(`Verification API error (HTTP ${res.status}).`);
    }

    let payload: VerifyResponse & { definition?: unknown };
    try {
      payload = (await res.json()) as VerifyResponse & { definition?: unknown };
    } catch {
      return offlineResult(`Verification API returned invalid JSON (HTTP ${res.status}).`);
    }

    if (!payload || typeof payload !== 'object' || typeof payload.ok !== 'boolean') {
      return offlineResult(`Verification API returned an unexpected payload (HTTP ${res.status}).`);
    }

    if (payload.ok) {
      let compiledContract: unknown = payload.definition;
      if (compiledContract === undefined) {
        compiledContract = await fetchCompiledContractFallback(
          fetchImpl,
          base,
          body,
          input.signal,
          timeoutMs
        );
      }
      const contractField =
        compiledContract !== undefined ? { compiledContract } : {};

      if (
        payload.verified === true &&
        (payload.verdict === 'Verified' ||
          (payload.query1 === 'sat' && payload.query2 === 'unsat'))
      ) {
        return {
          reachable: true,
          compileOk: true,
          compileErrors: [],
          ...contractField,
          z3Proved: true,
          z3Status: 'proved',
          z3Summary: 'Z3 proved Query 1 feasible (sat) and postconditions hold (unsat).',
          z3Counterexample: null
        };
      }

      if (
        payload.verdict === 'Counterexample' ||
        (payload.query1 === 'sat' && payload.query2 === 'sat')
      ) {
        const counterexample =
          payload.counterexample ??
          (payload.rawModel ? { rawModel: payload.rawModel } : null);
        return {
          reachable: true,
          compileOk: true,
          compileErrors: [],
          ...contractField,
          z3Proved: false,
          z3Status: 'counterexample',
          z3Summary: 'Z3 found a counterexample violating a postcondition.',
          z3Counterexample: counterexample
        };
      }

      if (payload.verdict === 'Infeasible' || payload.query1 === 'unsat') {
        return {
          reachable: true,
          compileOk: true,
          compileErrors: [],
          ...contractField,
          z3Proved: false,
          z3Status: 'infeasible',
          z3Summary: 'Z3 Query 1 is infeasible (unsat); no valid execution path exists.',
          z3Counterexample: null
        };
      }

      return {
        reachable: true,
        compileOk: true,
        compileErrors: [],
        ...contractField,
        z3Proved: false,
        z3Status: 'unknown',
        z3Summary: 'Z3 returned an inconclusive verdict.',
        z3Counterexample: payload.counterexample ?? null
      };
    }

    const errorText = typeof payload.error === 'string' ? payload.error : 'Verification failed.';
    if (/^Missing required binary:/i.test(errorText)) {
      return offlineResult(errorText);
    }

    const diagnostics = Array.isArray(payload.diagnostics)
      ? payload.diagnostics.map(formatApiDiagnostic)
      : [];
    const compileErrors = diagnostics.length > 0 ? diagnostics : [errorText];

    const isZ3StageFailure =
      /Z3 verification timed out/i.test(errorText) ||
      /Z3 did not return conclusive results/i.test(errorText);

    if (isZ3StageFailure) {
      return {
        reachable: true,
        compileOk: true,
        compileErrors: [],
        z3Proved: false,
        z3Status: 'unknown',
        z3Summary: diagnostics.length > 0 ? `${errorText}: ${diagnostics.join('; ')}` : errorText,
        z3Counterexample: null
      };
    }

    return {
      reachable: true,
      compileOk: false,
      compileErrors,
      z3Proved: false,
      z3Status: 'skipped',
      z3Summary: null,
      z3Counterexample: null
    };
  };
}

/**
 * Default production audit adapter invoking `@clause/abi3`'s deterministic
 * `runSecurityAudit` on a `DecodedOpening`, `CustomProgramDefinition`, or 699-byte hex opening.
 */
export function createDefaultAuditAdapter(): AuditAdapter {
  return (compiledContract: unknown): AiAuditFindingInput[] => {
    if (!compiledContract) return [];
    let opening: DecodedOpening;
    try {
      if (isDecodedOpening(compiledContract)) {
        opening = compiledContract;
      } else if (typeof compiledContract === 'string') {
        opening = decodeOpeningHex(compiledContract);
      } else if (typeof compiledContract === 'object') {
        opening = openingFromDefinition(
          compiledContract as CustomProgramDefinition | Record<string, unknown>
        );
      } else {
        return [];
      }
    } catch {
      return [];
    }

    const report = runSecurityAudit(opening);
    return report.findings.map((finding) => ({
      id: finding.id,
      category: finding.category,
      title: finding.title,
      status: finding.status,
      summary: finding.summary,
      detail: finding.detail
    }));
  };
}

/**
 * Executes a single verifier-gated AI assistant turn with bounded auto-repair (0..2 retries),
 * fail-closed `clause-params` validation, offline fallback, and deterministic Security Auditing.
 */
export async function runVerifiedAiTurn(
  input: RunVerifiedAiTurnInput
): Promise<VerifyLoopResult> {
  const {
    config,
    task,
    userMessage,
    context,
    flags,
    paramKinds,
    signal,
    onProgress,
    sendChatImpl = sendChat,
    verifyImpl = createDefaultVerifyAdapter(),
    auditImpl = createDefaultAuditAdapter()
  } = input;

  const maxRetries = clampMaxRetries(config);
  const originalSource = context.source ?? '';
  const baseParams: Record<string, string> = { ...(context.params ?? {}) };
  const attempts: VerifyAttemptRecord[] = [];

  const emit = (phase: VerifyLoopPhase, attempt: number, message: string): void => {
    onProgress?.({ phase, attempt, maxRetries, message });
  };

  let latestParsed: ParsedAiResponse | null = null;
  let latestMergedParams: Record<string, string> = { ...baseParams };
  let latestVerification: VerifyLoopVerification | null = null;
  let lastCandidateSource = originalSource;

  const buildCancelledResult = (attempt: number): VerifyLoopResult => {
    emit('cancelled', attempt, 'Cancelled by user.');
    return {
      status: 'cancelled',
      explanation: latestParsed?.explanation ?? '',
      proposedSource: latestParsed?.proposedSource ?? null,
      paramsPatch: latestParsed?.paramsPatch ?? null,
      mergedParams: latestMergedParams,
      paramsPatchError: latestParsed?.paramsPatchError ?? null,
      diff: latestParsed?.diff ?? null,
      verification: latestVerification,
      attempts
    };
  };

  if (signal?.aborted) {
    return buildCancelledResult(0);
  }

  const promptPayload = buildPromptPayload({
    task,
    userMessage,
    context,
    flags
  });
  let messages: AiMessage[] = [{ role: 'user', content: promptPayload.userPrompt }];

  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    if (signal?.aborted) {
      return buildCancelledResult(attempt);
    }

    if (attempt === 0) {
      emit('generating', 0, 'Generating response…');
    }

    let chatRes: AiChatResponse;
    try {
      chatRes = await sendChatImpl({
        config,
        system: promptPayload.system,
        messages,
        signal
      });
    } catch (err) {
      if (isAbortError(err, signal)) {
        return buildCancelledResult(attempt);
      }
      const safeError = normalizeAiError(err, config.apiKey);
      emit('error', attempt, safeError.message);
      return {
        status: 'error',
        explanation: latestParsed?.explanation ?? '',
        proposedSource: latestParsed?.proposedSource ?? null,
        paramsPatch: latestParsed?.paramsPatch ?? null,
        mergedParams: latestMergedParams,
        paramsPatchError: latestParsed?.paramsPatchError ?? null,
        diff: latestParsed?.diff ?? null,
        verification: latestVerification,
        attempts,
        error: safeError
      };
    }

    if (signal?.aborted) {
      return buildCancelledResult(attempt);
    }

    const rawResponse = chatRes.text;
    const parsed = parseAiResponse(rawResponse, originalSource, context.params, paramKinds);
    const mergedParams: Record<string, string> = {
      ...baseParams,
      ...(parsed.paramsPatch ?? {})
    };
    latestParsed = parsed;
    latestMergedParams = mergedParams;

    // Prose-only short-circuit on the initial turn (no .pruv block and no malformed params block).
    if (attempt === 0 && parsed.proposedSource === null && parsed.paramsPatchError === null) {
      const record: VerifyAttemptRecord = {
        attempt: 0,
        rawResponse,
        parsed,
        mergedParams,
        compileOk: true,
        compileErrors: [],
        z3Status: 'skipped',
        z3Summary: null,
        z3Counterexample: null,
        auditFindings: [],
        highAuditCount: 0,
        passed: true,
        failureReason: null
      };
      attempts.push(record);
      emit('prose_only', 0, 'Completed prose response (no contract patch to verify).');
      return {
        status: 'prose_only',
        explanation: parsed.explanation,
        proposedSource: null,
        paramsPatch: parsed.paramsPatch,
        mergedParams,
        paramsPatchError: null,
        diff: null,
        verification: null,
        attempts
      };
    }

    // No-op echoed contract short-circuit on the initial turn (identical .pruv block, no params patch/error).
    if (
      attempt === 0 &&
      parsed.proposedSource !== null &&
      parsed.paramsPatch === null &&
      parsed.paramsPatchError === null &&
      parsed.diff !== null &&
      !parsed.diff.hasChanges
    ) {
      const record: VerifyAttemptRecord = {
        attempt: 0,
        rawResponse,
        parsed,
        mergedParams,
        compileOk: true,
        compileErrors: [],
        z3Status: 'skipped',
        z3Summary: null,
        z3Counterexample: null,
        auditFindings: [],
        highAuditCount: 0,
        passed: true,
        failureReason: null
      };
      attempts.push(record);
      emit('prose_only', 0, 'Completed prose response (no contract changes).');
      return {
        status: 'prose_only',
        explanation: parsed.explanation,
        proposedSource: null,
        paramsPatch: null,
        mergedParams,
        paramsPatchError: null,
        diff: null,
        verification: null,
        attempts
      };
    }

    let record: VerifyAttemptRecord;

    if (parsed.paramsPatchError !== null || parsed.proposedSource === null) {
      const compileErrors: string[] = [];
      if (parsed.paramsPatchError !== null) {
        compileErrors.push(parsed.paramsPatchError);
      }
      if (parsed.proposedSource === null) {
        compileErrors.push(
          attempt > 0
            ? 'Repair response omitted a complete ```pruv code block.'
            : 'Response did not include a complete ```pruv code block.'
        );
      }

      if (parsed.proposedSource !== null) {
        lastCandidateSource = parsed.proposedSource;
      }

      const failureReason = buildFailureReason({
        paramsPatchError: parsed.paramsPatchError,
        compileOk: false,
        compileErrors,
        z3Status: 'skipped',
        z3Summary: null
      });

      record = {
        attempt,
        rawResponse,
        parsed,
        mergedParams,
        compileOk: false,
        compileErrors,
        z3Status: 'skipped',
        z3Summary: null,
        z3Counterexample: null,
        auditFindings: [],
        highAuditCount: 0,
        passed: false,
        failureReason
      };
      attempts.push(record);
      latestVerification = {
        compileOk: false,
        compileErrors,
        z3Status: 'skipped',
        z3Summary: null,
        z3Counterexample: null,
        auditFindings: [],
        highAuditCount: 0,
        offlineFallback: false
      };
    } else {
      lastCandidateSource = parsed.proposedSource;

      if (signal?.aborted) {
        return buildCancelledResult(attempt);
      }

      emit(
        'verifying',
        attempt,
        attempt === 0
          ? 'Verifying candidate with pruv + Z3…'
          : `Re-verifying repair ${attempt} of ${maxRetries}…`
      );

      let verifyRes: VerifyCandidateResult;
      try {
        verifyRes = await verifyImpl({
          source: parsed.proposedSource,
          params: mergedParams,
          signal
        });
      } catch (err) {
        if (isAbortError(err, signal)) {
          return buildCancelledResult(attempt);
        }
        const detail = err instanceof Error ? err.message : String(err);
        verifyRes = offlineResult(`Verification API is unreachable: ${detail}`);
      }

      if (signal?.aborted) {
        return buildCancelledResult(attempt);
      }

      if (!verifyRes.reachable) {
        const offlineReason =
          verifyRes.offlineMessage || verifyRes.z3Summary || 'Verification API is unreachable.';
        record = {
          attempt,
          rawResponse,
          parsed,
          mergedParams,
          compileOk: false,
          compileErrors: [],
          z3Status: 'offline',
          z3Summary: offlineReason,
          z3Counterexample: null,
          auditFindings: [],
          highAuditCount: 0,
          passed: false,
          failureReason: offlineReason
        };
        attempts.push(record);
        latestVerification = {
          compileOk: false,
          compileErrors: [],
          z3Status: 'offline',
          z3Summary: offlineReason,
          z3Counterexample: null,
          auditFindings: [],
          highAuditCount: 0,
          offlineFallback: true
        };
        emit('unverified', attempt, offlineReason);
        return {
          status: 'unverified',
          explanation: parsed.explanation,
          proposedSource: parsed.proposedSource,
          paramsPatch: parsed.paramsPatch,
          mergedParams,
          paramsPatchError: parsed.paramsPatchError,
          diff: parsed.diff,
          verification: latestVerification,
          attempts
        };
      }

      let auditFindings: AiAuditFindingInput[] = [];
      if (
        verifyRes.compileOk &&
        verifyRes.compiledContract !== undefined &&
        verifyRes.compiledContract !== null
      ) {
        try {
          auditFindings = await auditImpl(verifyRes.compiledContract);
        } catch {
          auditFindings = [];
        }
      }

      if (signal?.aborted) {
        return buildCancelledResult(attempt);
      }

      const highAuditCount = auditFindings.filter((f) => f.status === 'FAIL').length;
      const passed =
        verifyRes.compileOk === true &&
        verifyRes.z3Proved === true &&
        parsed.paramsPatchError === null;

      const failureReason = passed
        ? null
        : buildFailureReason({
            paramsPatchError: parsed.paramsPatchError,
            compileOk: verifyRes.compileOk,
            compileErrors: verifyRes.compileErrors,
            z3Status: verifyRes.z3Status,
            z3Summary: verifyRes.z3Summary
          });

      record = {
        attempt,
        rawResponse,
        parsed,
        mergedParams,
        compileOk: verifyRes.compileOk,
        compileErrors: verifyRes.compileErrors,
        z3Status: verifyRes.z3Status,
        z3Summary: verifyRes.z3Summary,
        z3Counterexample: verifyRes.z3Counterexample,
        auditFindings,
        highAuditCount,
        passed,
        failureReason
      };
      attempts.push(record);
      latestVerification = {
        compileOk: verifyRes.compileOk,
        compileErrors: verifyRes.compileErrors,
        z3Status: verifyRes.z3Status,
        z3Summary: verifyRes.z3Summary,
        z3Counterexample: verifyRes.z3Counterexample,
        auditFindings,
        highAuditCount,
        offlineFallback: false
      };

      if (passed) {
        emit('verified', attempt, 'Compiled and formally verified by Z3.');
        return {
          status: 'verified',
          explanation: parsed.explanation,
          proposedSource: parsed.proposedSource,
          paramsPatch: parsed.paramsPatch,
          mergedParams,
          paramsPatchError: null,
          diff: parsed.diff,
          verification: latestVerification,
          attempts
        };
      }
    }

    // Step C: Bounded auto-repair when retry budget remains.
    if (attempt < maxRetries) {
      if (signal?.aborted) {
        return buildCancelledResult(attempt);
      }

      const nextAttempt = attempt + 1;
      emit('repairing', nextAttempt, `Repairing candidate (attempt ${nextAttempt} of ${maxRetries})…`);

      const repairPrompt = buildRepairPrompt({
        attempt: nextAttempt,
        maxRetries,
        candidateSource: record.parsed.proposedSource ?? lastCandidateSource,
        compileErrors: record.compileErrors,
        z3Summary: record.z3Summary,
        z3Counterexample: toCounterexampleRecord(record.z3Counterexample),
        auditFlags: record.auditFindings.filter((f) => f.status !== 'PASS')
      });

      messages = [
        { role: 'user', content: promptPayload.userPrompt },
        { role: 'assistant', content: rawResponse },
        { role: 'user', content: repairPrompt }
      ];
    }
  }

  const finalAttempt = attempts[attempts.length - 1]!;
  emit(
    'unverified',
    finalAttempt.attempt,
    finalAttempt.failureReason ?? 'Verification failed after maximum repair attempts.'
  );

  return {
    status: 'unverified',
    explanation: finalAttempt.parsed.explanation,
    proposedSource: finalAttempt.parsed.proposedSource,
    paramsPatch: finalAttempt.parsed.paramsPatch,
    mergedParams: finalAttempt.mergedParams,
    paramsPatchError: finalAttempt.parsed.paramsPatchError,
    diff: finalAttempt.parsed.diff,
    verification: latestVerification,
    attempts
  };
}
