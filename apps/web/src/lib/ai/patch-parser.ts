import { isCanonicalU64 } from '@clause/abi3';

export type ParamKind = 'u64' | 'address';

export interface LineDiffEntry {
  type: 'unchanged' | 'added' | 'removed';
  oldLine: number | null;
  newLine: number | null;
  text: string;
}

export interface LineDiffResult {
  lines: LineDiffEntry[];
  addedCount: number;
  removedCount: number;
  hasChanges: boolean;
}

export interface ParsedAiResponse {
  explanation: string;
  proposedSource: string | null;
  paramsPatch: Record<string, string> | null;
  paramsPatchError: string | null;
  diff: LineDiffResult | null;
}

const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const CONTROL_CHAR_RE = /[\u0000-\u001f\u007f]/;
const NUMERIC_LIKE_RE = /^[+-]?[\d.eE_+\-\s]+$/;
const ADDRESS_KEY_RE = /(?:^|_)(?:key|authority|recipient|owner|payer|payee|beneficiary|addr|address)$/;
const U64_KEY_RE =
  /(?:^|_)(?:height|at|blocks|period|amount|budget|fee|payment|payout|retained|reserve|deadline|expiry|unlock|mature|tranche|due|count|spent|calls|max|min)$/;
const MAX_LCS_CELLS = 4_000_000;

/**
 * Validates that `value` is a canonical unsigned 64-bit decimal string
 * (`"0"` .. `"18446744073709551615"`).
 * Rejects leading zeros (`"01"`), negatives, plus signs, floats, scientific notation,
 * whitespace, non-strings, and values `> 2^64 - 1`.
 */
export function isCanonicalU64String(value: string): boolean {
  if (typeof value !== 'string') return false;
  return isCanonicalU64(value);
}

function splitLines(text: string): string[] {
  if (text.length === 0) return [];
  return text.replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n');
}

/**
 * Computes a pure-TypeScript LCS line diff between `original` and `proposed`.
 */
export function computeLineDiff(original: string, proposed: string): LineDiffResult {
  const a = splitLines(original);
  const b = splitLines(proposed);

  // Trim shared prefix and suffix to keep the DP matrix small and fast.
  let prefixLen = 0;
  while (prefixLen < a.length && prefixLen < b.length && a[prefixLen] === b[prefixLen]) {
    prefixLen += 1;
  }

  let suffixLen = 0;
  while (
    suffixLen < a.length - prefixLen &&
    suffixLen < b.length - prefixLen &&
    a[a.length - 1 - suffixLen] === b[b.length - 1 - suffixLen]
  ) {
    suffixLen += 1;
  }

  const midA = a.slice(prefixLen, a.length - suffixLen);
  const midB = b.slice(prefixLen, b.length - suffixLen);

  const lines: LineDiffEntry[] = [];
  let addedCount = 0;
  let removedCount = 0;

  for (let i = 0; i < prefixLen; i++) {
    lines.push({
      type: 'unchanged',
      oldLine: i + 1,
      newLine: i + 1,
      text: a[i]!
    });
  }

  const m = midA.length;
  const n = midB.length;

  if (m === 0 && n > 0) {
    for (let j = 0; j < n; j++) {
      lines.push({
        type: 'added',
        oldLine: null,
        newLine: prefixLen + j + 1,
        text: midB[j]!
      });
      addedCount += 1;
    }
  } else if (n === 0 && m > 0) {
    for (let i = 0; i < m; i++) {
      lines.push({
        type: 'removed',
        oldLine: prefixLen + i + 1,
        newLine: null,
        text: midA[i]!
      });
      removedCount += 1;
    }
  } else if (m > 0 && n > 0) {
    if (m * n > MAX_LCS_CELLS) {
      // Safe fallback for pathologically large changed regions.
      for (let i = 0; i < m; i++) {
        lines.push({
          type: 'removed',
          oldLine: prefixLen + i + 1,
          newLine: null,
          text: midA[i]!
        });
        removedCount += 1;
      }
      for (let j = 0; j < n; j++) {
        lines.push({
          type: 'added',
          oldLine: null,
          newLine: prefixLen + j + 1,
          text: midB[j]!
        });
        addedCount += 1;
      }
    } else {
      const cols = n + 1;
      const dp = new Int32Array((m + 1) * cols);

      for (let i = m - 1; i >= 0; i--) {
        for (let j = n - 1; j >= 0; j--) {
          if (midA[i] === midB[j]) {
            dp[i * cols + j] = dp[(i + 1) * cols + (j + 1)]! + 1;
          } else {
            const down = dp[(i + 1) * cols + j]!;
            const right = dp[i * cols + (j + 1)]!;
            dp[i * cols + j] = down >= right ? down : right;
          }
        }
      }

      let i = 0;
      let j = 0;
      while (i < m && j < n) {
        if (midA[i] === midB[j]) {
          lines.push({
            type: 'unchanged',
            oldLine: prefixLen + i + 1,
            newLine: prefixLen + j + 1,
            text: midA[i]!
          });
          i += 1;
          j += 1;
        } else if (dp[(i + 1) * cols + j]! >= dp[i * cols + (j + 1)]!) {
          lines.push({
            type: 'removed',
            oldLine: prefixLen + i + 1,
            newLine: null,
            text: midA[i]!
          });
          removedCount += 1;
          i += 1;
        } else {
          lines.push({
            type: 'added',
            oldLine: null,
            newLine: prefixLen + j + 1,
            text: midB[j]!
          });
          addedCount += 1;
          j += 1;
        }
      }

      while (i < m) {
        lines.push({
          type: 'removed',
          oldLine: prefixLen + i + 1,
          newLine: null,
          text: midA[i]!
        });
        removedCount += 1;
        i += 1;
      }

      while (j < n) {
        lines.push({
          type: 'added',
          oldLine: null,
          newLine: prefixLen + j + 1,
          text: midB[j]!
        });
        addedCount += 1;
        j += 1;
      }
    }
  }

  const tailStartA = a.length - suffixLen;
  const tailStartB = b.length - suffixLen;
  for (let k = 0; k < suffixLen; k++) {
    lines.push({
      type: 'unchanged',
      oldLine: tailStartA + k + 1,
      newLine: tailStartB + k + 1,
      text: a[tailStartA + k]!
    });
  }

  return {
    lines,
    addedCount,
    removedCount,
    hasChanges: addedCount > 0 || removedCount > 0
  };
}

interface ParsedFenceBlock {
  info: string;
  content: string;
  startLine: number;
  endLine: number;
}

function extractFencedBlocks(rawText: string): { lines: string[]; blocks: ParsedFenceBlock[] } {
  const lines = rawText.replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n');
  const blocks: ParsedFenceBlock[] = [];

  let i = 0;
  while (i < lines.length) {
    const openMatch = lines[i]!.match(/^\s*```([^`]*)$/);
    if (!openMatch) {
      i += 1;
      continue;
    }

    const info = openMatch[1]!.trim();
    const startLine = i;
    let closeLine = -1;
    for (let j = i + 1; j < lines.length; j++) {
      if (/^\s*```\s*$/.test(lines[j]!)) {
        closeLine = j;
        break;
      }
    }

    if (closeLine === -1) {
      // Unclosed fence — stop treating remaining text as a valid closed block.
      break;
    }

    blocks.push({
      info,
      content: lines.slice(startLine + 1, closeLine).join('\n'),
      startLine,
      endLine: closeLine
    });
    i = closeLine + 1;
  }

  return { lines, blocks };
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    return false;
  }
  const proto = Object.getPrototypeOf(value) as unknown;
  return proto === Object.prototype || proto === null;
}

function inferParamKind(
  key: string,
  value: string,
  currentParams?: Record<string, string>,
  paramKinds?: Record<string, ParamKind>
): ParamKind {
  if (paramKinds && Object.prototype.hasOwnProperty.call(paramKinds, key)) {
    return paramKinds[key]!;
  }
  if (currentParams && Object.prototype.hasOwnProperty.call(currentParams, key)) {
    const existing = currentParams[key]!;
    if (isCanonicalU64String(existing)) return 'u64';
    if (existing.startsWith('o1')) return 'address';
  }
  if (ADDRESS_KEY_RE.test(key) && !U64_KEY_RE.test(key)) {
    return 'address';
  }
  if (U64_KEY_RE.test(key)) {
    return 'u64';
  }
  if (NUMERIC_LIKE_RE.test(value)) {
    return 'u64';
  }
  return 'address';
}

function hasForbiddenRawKey(rawJson: string): string | null {
  // Catch forbidden keys even if a parser or reviver normalizes them away.
  const keyMatch = rawJson.match(/"(__proto__|constructor|prototype)"\s*:/);
  return keyMatch ? keyMatch[1]! : null;
}

function validateParamsJson(
  rawJson: string,
  currentParams?: Record<string, string>,
  paramKinds?: Record<string, ParamKind>
): { ok: true; patch: Record<string, string> } | { ok: false; error: string } {
  const trimmed = rawJson.trim();
  if (trimmed.length === 0) {
    return { ok: false, error: 'clause-params block is empty; expected a JSON object of string values.' };
  }

  const forbiddenInRaw = hasForbiddenRawKey(trimmed);
  if (forbiddenInRaw) {
    return {
      ok: false,
      error: `Rejected forbidden parameter key "${forbiddenInRaw}" (prototype pollution guard).`
    };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed, (key, value: unknown) => {
      if (FORBIDDEN_KEYS.has(key)) {
        throw new Error(`Rejected forbidden parameter key "${key}" (prototype pollution guard).`);
      }
      return value;
    });
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    return { ok: false, error: `Invalid clause-params JSON: ${detail}` };
  }

  if (!isPlainObject(parsed)) {
    return {
      ok: false,
      error: 'clause-params must be a flat JSON object mapping parameter names to quoted strings.'
    };
  }

  const keys = Object.getOwnPropertyNames(parsed);
  if (keys.length === 0) {
    return { ok: false, error: 'clause-params object is empty.' };
  }

  const patch = Object.create(null) as Record<string, string>;

  for (const key of keys) {
    if (FORBIDDEN_KEYS.has(key)) {
      return {
        ok: false,
        error: `Rejected forbidden parameter key "${key}" (prototype pollution guard).`
      };
    }
    if (key.trim().length === 0 || CONTROL_CHAR_RE.test(key)) {
      return {
        ok: false,
        error: `Invalid parameter name ${JSON.stringify(key)}.`
      };
    }

    const rawVal = parsed[key];
    if (typeof rawVal === 'number') {
      return {
        ok: false,
        error: `Parameter "${key}" must be a quoted canonical decimal string, not a raw JSON number (received ${String(rawVal)}).`
      };
    }
    if (typeof rawVal !== 'string') {
      return {
        ok: false,
        error: `Parameter "${key}" must be a quoted string (received ${rawVal === null ? 'null' : typeof rawVal}).`
      };
    }

    const kind = inferParamKind(key, rawVal, currentParams, paramKinds);
    if (kind === 'u64') {
      if (!isCanonicalU64String(rawVal)) {
        return {
          ok: false,
          error: `Parameter "${key}" must be a canonical u64 decimal string ("0".."18446744073709551615"), got ${JSON.stringify(rawVal)}.`
        };
      }
    } else {
      if (rawVal.trim().length === 0 || CONTROL_CHAR_RE.test(rawVal)) {
        return {
          ok: false,
          error: `Address parameter "${key}" must be a non-empty string with no control characters or newlines.`
        };
      }
    }

    patch[key] = rawVal;
  }

  return { ok: true, patch: { ...patch } };
}

function isExplicitPruvBlock(block: ParsedFenceBlock): boolean {
  const firstToken = block.info.split(/\s+/)[0]?.toLowerCase() ?? '';
  return firstToken === 'pruv';
}

function isExplicitParamsBlock(block: ParsedFenceBlock): boolean {
  const lower = block.info.toLowerCase();
  return /\bclause-params\b/.test(lower);
}

function isCandidateJsonParamsBlock(
  block: ParsedFenceBlock,
  currentParams?: Record<string, string>,
  paramKinds?: Record<string, ParamKind>
): boolean {
  const firstToken = block.info.split(/\s+/)[0]?.toLowerCase() ?? '';
  if (firstToken !== 'json') return false;

  const knownKeys = new Set<string>([
    ...Object.keys(currentParams ?? {}),
    ...Object.keys(paramKinds ?? {})
  ]);
  if (knownKeys.size === 0) return false;

  try {
    const parsed: unknown = JSON.parse(block.content.trim());
    if (!isPlainObject(parsed)) return false;
    const keys = Object.getOwnPropertyNames(parsed);
    if (keys.length === 0) return false;
    return keys.every((k) => knownKeys.has(k));
  } catch {
    return false;
  }
}

/**
 * Parses an assistant response into prose explanation, optional complete `.pruv` source,
 * fail-closed validated `clause-params` patch, and an LCS line diff against `originalSource`.
 */
export function parseAiResponse(
  rawText: string,
  originalSource: string,
  currentParams?: Record<string, string>,
  paramKinds?: Record<string, ParamKind>
): ParsedAiResponse {
  const { lines, blocks } = extractFencedBlocks(rawText);

  const removedLines = new Set<number>();
  let proposedSource: string | null = null;
  let paramsBlock: ParsedFenceBlock | null = null;

  for (const block of blocks) {
    if (isExplicitPruvBlock(block)) {
      if (block.content.trim().length > 0) {
        proposedSource = block.content;
      }
      for (let ln = block.startLine; ln <= block.endLine; ln++) {
        removedLines.add(ln);
      }
      continue;
    }

    if (
      isExplicitParamsBlock(block) ||
      isCandidateJsonParamsBlock(block, currentParams, paramKinds)
    ) {
      paramsBlock = block;
      for (let ln = block.startLine; ln <= block.endLine; ln++) {
        removedLines.add(ln);
      }
    }
  }

  const explanationLines: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    if (!removedLines.has(i)) {
      explanationLines.push(lines[i]!);
    }
  }
  const explanation = explanationLines
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

  let paramsPatch: Record<string, string> | null = null;
  let paramsPatchError: string | null = null;

  if (paramsBlock !== null) {
    const validation = validateParamsJson(paramsBlock.content, currentParams, paramKinds);
    if (validation.ok) {
      paramsPatch = validation.patch;
    } else {
      paramsPatch = null;
      paramsPatchError = validation.error;
    }
  }

  const diff = proposedSource !== null ? computeLineDiff(originalSource, proposedSource) : null;

  return {
    explanation,
    proposedSource,
    paramsPatch,
    paramsPatchError,
    diff
  };
}
