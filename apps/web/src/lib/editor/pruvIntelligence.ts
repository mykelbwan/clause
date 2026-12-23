import { isCanonicalU64 } from '@clause/abi3';
import type { ApiDiagnostic } from '$lib/api';

export interface PruvSymbol {
  name: string;
  kind: 'param' | 'const' | 'state' | 'let';
  type: string;
  mutability: string;
  line: number;
  column: number;
  doc: string;
}

export interface HoverInfo {
  title: string;
  type: string;
  mutability: string;
  description: string;
  warning?: string;
}

export interface CompletionEntry {
  label: string;
  type: 'keyword' | 'type' | 'property' | 'variable' | 'constant' | 'function';
  detail: string;
  info?: string;
  boost?: number;
}

export interface PruvLintDiagnostic {
  from: number;
  to: number;
  severity: 'error' | 'warning' | 'info';
  message: string;
  source: 'pruv' | 'clause-static';
  line: number;
  column: number;
}

export interface InlayHint {
  line: number;
  text: string;
  kind: 'type' | 'op';
}

export const PRUV_KEYWORDS: ReadonlyArray<{ name: string; detail: string; doc: string }> = [
  { name: 'contract', detail: 'keyword', doc: 'Declares an ABI 3 contract with one policy block and one call block.' },
  { name: 'param', detail: 'keyword', doc: 'Compile-time parameter supplied via params.json (lossless decimal u64 string, bool, or o1… address).' },
  { name: 'const', detail: 'keyword', doc: 'Compile-time constant expression evaluated before instruction lowering.' },
  { name: 'state', detail: 'keyword', doc: 'Persistent u64 register slot (at most 2 per ABI 3 contract: state0, state1).' },
  { name: 'policy', detail: 'keyword', doc: 'Explicit 13-field ABI 3 policy block (authorities, recipients, deadline, limits, mode bits).' },
  { name: 'call', detail: 'keyword', doc: 'Single deterministic transition program lowered to at most 16 ABI 3 instructions.' },
  { name: 'when', detail: 'keyword', doc: 'Predicated block or statement guarded by a boolean predicate source.' },
  { name: 'require', detail: 'keyword', doc: 'Runtime assertion checked by the ABI 3 VM (lowers to assert_equal / assert_less_or_equal).' },
  { name: 'ensures', detail: 'keyword', doc: 'Formal postcondition checked universally by Z3 over QF_BV bitvectors.' },
  { name: 'old', detail: 'builtin fn', doc: 'References the pre-call value of a persistent state register inside ensures.' },
  { name: 'min', detail: 'builtin fn', doc: 'Unsigned u64 minimum of two operands (lowers to opcode min).' },
  { name: 'max', detail: 'builtin fn', doc: 'Unsigned u64 maximum of two operands (lowers to opcode max).' },
  { name: 'let', detail: 'keyword', doc: 'Binds a local temporary value allocated into scratch0 or scratch1.' },
  { name: 'if', detail: 'keyword', doc: 'Conditional branch compiled to predicated instructions.' },
  { name: 'else', detail: 'keyword', doc: 'Inverted predicate branch of an if statement.' },
  { name: 'true', detail: 'bool literal', doc: 'Boolean constant 1.' },
  { name: 'false', detail: 'bool literal', doc: 'Boolean constant 0.' }
];

export const PRUV_TYPES: ReadonlyArray<{ name: string; detail: string; doc: string }> = [
  { name: 'u64', detail: 'type', doc: 'Unsigned 64-bit integer (0 .. 18446744073709551615). All arithmetic is checked against overflow/underflow.' },
  { name: 'bool', detail: 'type', doc: 'Boolean predicate value (0 or 1). Non-boolean predicate values halt with NonBooleanPredicate.' },
  { name: 'address', detail: 'type', doc: 'Canonical Parano1d bech32m address (o1… encoding a 32-byte commitment). Belongs in policy {}.' }
];

export const PRUV_POLICY_FIELDS: ReadonlyArray<{ name: string; type: string; doc: string }> = [
  { name: 'claim_authority', type: 'o1… address', doc: 'Authority key permitted to sign calls when height < deadline_height.' },
  { name: 'recovery_authority', type: 'o1… address', doc: 'Authority key permitted to sign calls when height >= deadline_height.' },
  { name: 'claim_recipient', type: 'o1… address', doc: 'Default payout recipient (and closing recipient) on the claim branch.' },
  { name: 'recovery_recipient', type: 'o1… address', doc: 'Default payout recipient (and closing recipient) on the recovery branch.' },
  { name: 'deadline_height', type: 'u64 block height', doc: 'Boundary height separating claim (height < deadline) from recovery (height >= deadline).' },
  { name: 'max_fee_micronoid', type: 'u64 μNOID', doc: 'Maximum transaction fee allowed on ANY call, including terminal close.' },
  { name: 'max_payout_micronoid', type: 'u64 μNOID', doc: 'Maximum Output 1 payout on a continuing call.' },
  { name: 'min_retained_micronoid', type: 'u64 μNOID', doc: 'Minimum Output 0 successor balance on a continuing call.' },
  { name: 'claim_can_continue', type: 'bool', doc: 'Mode bit 0 (CLAIM_CONTINUE=1): allows non-terminal calls before deadline.' },
  { name: 'claim_can_close', type: 'bool', doc: 'Mode bit 1 (CLAIM_CLOSE=2): allows terminal close calls before deadline.' },
  { name: 'recovery_can_continue', type: 'bool', doc: 'Mode bit 2 (RECOVERY_CONTINUE=4): allows non-terminal calls at/after deadline.' },
  { name: 'recovery_can_close', type: 'bool', doc: 'Mode bit 3 (RECOVERY_CLOSE=8): allows terminal close calls at/after deadline.' },
  { name: 'unrestricted_payout_recipient', type: 'bool', doc: 'Mode bit 4 (ANY_PAYOUT_RECIPIENT=16): lifts the fixed payout recipient restriction.' }
];

const TERMINAL_CLOSE_WARNING =
  'On a terminal close, Output 0 pays the closing recipient (retained = input_amount - fee) and Output 1 is absent (payout = 0).';

export const PRUV_CONTEXT_OPERANDS: ReadonlyArray<{
  name: string;
  type: string;
  doc: string;
  warning?: string;
}> = [
  { name: 'height', type: 'u64 block height', doc: 'Inclusion height of the calling transaction.' },
  { name: 'fee', type: 'u64 μNOID', doc: 'Transaction fee paid in μNOID (bounded by max_fee_micronoid).' },
  {
    name: 'payout',
    type: 'u64 μNOID',
    doc: 'Output 1 payout value in μNOID for continuing calls.',
    warning: TERMINAL_CLOSE_WARNING
  },
  {
    name: 'retained',
    type: 'u64 μNOID',
    doc: 'Output 0 value remaining in the successor object (continuing) or sent to the closing recipient (terminal).',
    warning: TERMINAL_CLOSE_WARNING
  },
  { name: 'input_amount', type: 'u64 μNOID', doc: 'Input UTXO balance consumed by this call (input_amount = retained + payout + fee).' },
  { name: 'before_deadline', type: 'bool', doc: 'True when height < deadline_height (claim branch active).' },
  { name: 'after_deadline', type: 'bool', doc: 'True when height >= deadline_height (recovery branch active).' },
  { name: 'terminal', type: 'bool', doc: 'True when the call closes the contract object permanently (no successor).' },
  { name: 'has_payout', type: 'bool', doc: 'True when !terminal && payout > 0 (Output 1 exists).' },
  { name: 'payout_owner0', type: 'u64', doc: 'Word 0 (bytes 0..8 LE) of Output 1 payout owner address (0 on terminal close).' },
  { name: 'payout_owner1', type: 'u64', doc: 'Word 1 (bytes 8..16 LE) of Output 1 payout owner address (0 on terminal close).' },
  { name: 'payout_owner2', type: 'u64', doc: 'Word 2 (bytes 16..24 LE) of Output 1 payout owner address (0 on terminal close).' },
  { name: 'payout_owner3', type: 'u64', doc: 'Word 3 (bytes 24..32 LE) of Output 1 payout owner address (0 on terminal close).' },
  { name: 'input_creation_id', type: 'u64', doc: 'Creation ID of the spent contract instance UTXO.' },
  { name: 'input_slot', type: 'u64', doc: 'Slot index (u32 zero-extended) of the spent contract instance.' },
  { name: 'retained_slot', type: 'u64', doc: 'Output slot index of the retained Output 0.' },
  { name: 'payout_slot', type: 'u64', doc: 'Output slot index of Output 1 payout (0 when absent).' },
  { name: 'zero', type: 'u64', doc: 'Built-in constant 0.' },
  { name: 'one', type: 'u64', doc: 'Built-in constant 1.' },
  { name: 'state0', type: 'u64', doc: 'Persistent ABI 3 state register 0 (low 8 bytes of packed state).' },
  { name: 'state1', type: 'u64', doc: 'Persistent ABI 3 state register 1 (high 8 bytes of packed state).' },
  { name: 'scratch0', type: 'u64', doc: 'Zero-initialized ephemeral scratch register 0 (predicate-capable).' },
  { name: 'scratch1', type: 'u64', doc: 'Zero-initialized ephemeral scratch register 1 (predicate-capable).' }
];

const KEYWORD_MAP = new Map(PRUV_KEYWORDS.map((k) => [k.name, k]));
const TYPE_MAP = new Map(PRUV_TYPES.map((t) => [t.name, t]));
const POLICY_MAP = new Map(PRUV_POLICY_FIELDS.map((p) => [p.name, p]));
const OPERAND_MAP = new Map(PRUV_CONTEXT_OPERANDS.map((o) => [o.name, o]));

function stripLineComment(line: string): string {
  const idx = line.indexOf('//');
  return idx >= 0 ? line.slice(0, idx) : line;
}

/**
 * Extracts user-declared param, const, state, and let symbols from .pruv source.
 */
export function extractPruvSymbols(source: string): PruvSymbol[] {
  const lines = source.split(/\r?\n/);
  const symbols: PruvSymbol[] = [];

  for (let i = 0; i < lines.length; i++) {
    const lineNo = i + 1;
    const code = stripLineComment(lines[i] ?? '');

    const declMatch = code.match(/\b(param|const|state)\s+([a-zA-Z_][a-zA-Z0-9_]*)\s*:\s*(u64|bool|address)\b/);
    if (declMatch) {
      const kind = declMatch[1] as 'param' | 'const' | 'state';
      const name = declMatch[2]!;
      const type = declMatch[3]!;
      const col = (declMatch.index ?? 0) + declMatch[0].indexOf(name) + 1;
      symbols.push({
        name,
        kind,
        type,
        mutability:
          kind === 'state'
            ? 'persistent register'
            : kind === 'param'
              ? 'compile-time param'
              : 'compile-time const',
        line: lineNo,
        column: col,
        doc:
          kind === 'state'
            ? `User-declared persistent ABI 3 state register (${type}).`
            : kind === 'param'
              ? `User-declared parameter bound from params.json (${type}).`
              : `User-declared compile-time constant (${type}).`
      });
      continue;
    }

    const letMatch = code.match(/\blet\s+([a-zA-Z_][a-zA-Z0-9_]*)(?:\s*:\s*(u64|bool|address))?\s*=/);
    if (letMatch) {
      const name = letMatch[1]!;
      const type = letMatch[2] ?? 'u64';
      const col = (letMatch.index ?? 0) + letMatch[0].indexOf(name) + 1;
      symbols.push({
        name,
        kind: 'let',
        type,
        mutability: 'ephemeral (scratch)',
        line: lineNo,
        column: col,
        doc: `Local binding lowered into scratch0/scratch1.`
      });
    }
  }

  return symbols;
}

/**
 * Checks whether the given character offset sits inside a `policy { ... }` block.
 */
export function isInsidePolicyBlock(source: string, pos: number): boolean {
  const before = source.slice(0, pos);
  const policyIdx = before.lastIndexOf('policy');
  if (policyIdx < 0) return false;
  const afterPolicy = before.slice(policyIdx + 'policy'.length);
  const openBrace = afterPolicy.indexOf('{');
  if (openBrace < 0) return false;
  let depth = 0;
  for (let i = openBrace; i < afterPolicy.length; i++) {
    const ch = afterPolicy[i];
    if (ch === '{') depth += 1;
    else if (ch === '}') {
      depth -= 1;
      if (depth === 0) return false;
    }
  }
  return depth > 0;
}

/**
 * Returns context-aware autocomplete entries for a cursor position in `.pruv`.
 */
export function getPruvCompletions(source: string, pos: number): CompletionEntry[] {
  const inPolicy = isInsidePolicyBlock(source, pos);
  const symbols = extractPruvSymbols(source);
  const entries: CompletionEntry[] = [];

  if (inPolicy) {
    for (const f of PRUV_POLICY_FIELDS) {
      entries.push({
        label: f.name,
        type: 'property',
        detail: f.type,
        info: f.doc,
        boost: 20
      });
    }
    for (const sym of symbols) {
      if (sym.kind === 'param' || sym.kind === 'const') {
        entries.push({
          label: sym.name,
          type: 'constant',
          detail: `${sym.kind}: ${sym.type}`,
          info: sym.doc,
          boost: 10
        });
      }
    }
    entries.push(
      { label: 'true', type: 'keyword', detail: 'bool', boost: 5 },
      { label: 'false', type: 'keyword', detail: 'bool', boost: 5 }
    );
    return entries;
  }

  for (const sym of symbols) {
    entries.push({
      label: sym.name,
      type: sym.kind === 'state' ? 'variable' : sym.kind === 'let' ? 'variable' : 'constant',
      detail: `${sym.kind}: ${sym.type}`,
      info: sym.doc,
      boost: 18
    });
  }

  for (const op of PRUV_CONTEXT_OPERANDS) {
    entries.push({
      label: op.name,
      type: 'variable',
      detail: op.type,
      info: op.warning ? `${op.doc}\n\n⚠ ${op.warning}` : op.doc,
      boost: 12
    });
  }

  for (const kw of PRUV_KEYWORDS) {
    entries.push({
      label: kw.name,
      type: kw.name === 'old' || kw.name === 'min' || kw.name === 'max' ? 'function' : 'keyword',
      detail: kw.detail,
      info: kw.doc,
      boost: 8
    });
  }

  for (const ty of PRUV_TYPES) {
    entries.push({
      label: ty.name,
      type: 'type',
      detail: 'type',
      info: ty.doc,
      boost: 6
    });
  }

  return entries;
}

/**
 * Resolves hover tooltip metadata for an identifier at the cursor.
 */
export function getHoverInfo(word: string, source: string): HoverInfo | null {
  const op = OPERAND_MAP.get(word);
  if (op) {
    return {
      title: op.name,
      type: op.type,
      mutability: op.name.startsWith('state')
        ? 'persistent register'
        : op.name.startsWith('scratch')
          ? 'ephemeral scratch'
          : 'read-only context',
      description: op.doc,
      warning: op.warning
    };
  }

  const pf = POLICY_MAP.get(word);
  if (pf) {
    return {
      title: pf.name,
      type: pf.type,
      mutability: 'immutable policy field',
      description: pf.doc
    };
  }

  const kw = KEYWORD_MAP.get(word);
  if (kw) {
    return {
      title: kw.name,
      type: kw.detail,
      mutability: 'language construct',
      description: kw.doc
    };
  }

  const ty = TYPE_MAP.get(word);
  if (ty) {
    return {
      title: ty.name,
      type: 'primitive type',
      mutability: 'type annotation',
      description: ty.doc
    };
  }

  const symbols = extractPruvSymbols(source);
  const sym = symbols.find((s) => s.name === word);
  if (sym) {
    return {
      title: sym.name,
      type: sym.type === 'u64' ? 'u64 μNOID / integer' : sym.type === 'address' ? 'o1… address' : 'bool',
      mutability: sym.mutability,
      description: sym.doc
    };
  }

  return null;
}

/**
 * Converts a 1-based (line, column) diagnostic into document offsets.
 */
export function lineColToOffsets(
  source: string,
  line: number | null,
  column: number | null
): { from: number; to: number; line: number; column: number } {
  const lines = source.split('\n');
  const safeLine = Math.max(1, Math.min(lines.length || 1, line ?? 1));
  let lineStart = 0;
  for (let i = 0; i < safeLine - 1; i++) {
    lineStart += (lines[i]?.length ?? 0) + 1;
  }
  const lineText = lines[safeLine - 1] ?? '';
  const safeCol = Math.max(1, Math.min(lineText.length + 1, column ?? 1));
  const from = Math.min(source.length, lineStart + safeCol - 1);
  // Highlight the token at `from`, or at least to end of line / 1 char
  const rest = lineText.slice(safeCol - 1);
  const tokenMatch = rest.match(/^[a-zA-Z0-9_]+/);
  const spanLen = tokenMatch ? tokenMatch[0].length : Math.max(1, Math.min(rest.length, 16));
  const to = Math.min(source.length, Math.max(from, from + spanLen));
  return { from, to, line: safeLine, column: safeCol };
}

/**
 * Maps `pruv` API diagnostics onto CodeMirror lint diagnostics.
 */
export function mapApiDiagnosticsToLint(
  source: string,
  diagnostics: ApiDiagnostic[]
): PruvLintDiagnostic[] {
  return diagnostics.map((d) => {
    const pos = lineColToOffsets(source, d.line, d.column);
    return {
      from: pos.from,
      to: pos.to,
      severity: 'error',
      message: d.message,
      source: 'pruv',
      line: pos.line,
      column: pos.column
    };
  });
}

/**
 * Instant client-side static checks:
 * 1) More than 2 `state` declarations (exceeds ABI 3 register limit)
 * 2) Non-canonical `u64` parameter inputs
 */
export function runStaticChecks(
  source: string,
  params: Record<string, string | boolean>
): PruvLintDiagnostic[] {
  const out: PruvLintDiagnostic[] = [];
  const symbols = extractPruvSymbols(source);

  const states = symbols.filter((s) => s.kind === 'state');
  if (states.length > 2) {
    for (const extra of states.slice(2)) {
      const pos = lineColToOffsets(source, extra.line, extra.column);
      out.push({
        from: pos.from,
        to: pos.to,
        severity: 'error',
        message: `ABI 3 allows at most 2 persistent state registers (found ${states.length}: "${extra.name}" exceeds state0/state1).`,
        source: 'clause-static',
        line: pos.line,
        column: pos.column
      });
    }
  }

  for (const sym of symbols) {
    if (sym.kind !== 'param' || sym.type !== 'u64') continue;
    const raw = params[sym.name];
    if (raw === undefined) continue;
    if (typeof raw !== 'string' || !isCanonicalU64(raw)) {
      const pos = lineColToOffsets(source, sym.line, sym.column);
      out.push({
        from: pos.from,
        to: pos.to,
        severity: 'warning',
        message: `Parameter "${sym.name}" must be a canonical decimal u64 string (no leading zeroes, signs, or decimals); got "${String(raw)}".`,
        source: 'clause-static',
        line: pos.line,
        column: pos.column
      });
    }
  }

  return out;
}

/**
 * Counts user-declared `state` registers in `.pruv` source (used for the live top STATE meter).
 */
export function countStateDeclarations(source: string): number {
  return extractPruvSymbols(source).filter((s) => s.kind === 'state').length;
}

/**
 * Resolves a `lineToSlots` map (keyed by 1-based line numbers in `referenceSource`)
 * onto the current document lines so inserting or deleting lines never shifts
 * opcode-cost badges or hover links onto the wrong statements.
 */
export function resolveDynamicLineToSlots(
  source: string,
  lineToSlots: Record<number, number[]>,
  referenceSource?: string
): Record<number, number[]> {
  const entries = Object.entries(lineToSlots)
    .map(([lineStr, slots]) => [Number(lineStr), slots] as const)
    .filter(([lineNo, slots]) => Number.isInteger(lineNo) && lineNo >= 1 && slots.length > 0)
    .sort((a, b) => a[0] - b[0]);

  if (entries.length === 0) return {};

  const currentLines = source.split(/\r?\n/).map((line) => stripLineComment(line).trim());

  if (!referenceSource) {
    const out: Record<number, number[]> = {};
    for (const [lineNo, slots] of entries) {
      if (lineNo <= currentLines.length) {
        out[lineNo] = slots;
      }
    }
    return out;
  }

  const refLines = referenceSource.split(/\r?\n/).map((line) => stripLineComment(line).trim());
  const usedTargetLines = new Set<number>();
  const resolved: Record<number, number[]> = {};
  let minSearchLine = 1;

  for (const [refLineNo, slots] of entries) {
    const expectedText = refLines[refLineNo - 1] ?? '';
    if (!expectedText) {
      if (refLineNo <= currentLines.length && !usedTargetLines.has(refLineNo)) {
        resolved[refLineNo] = slots;
        usedTargetLines.add(refLineNo);
      }
      continue;
    }

    // Fast path: line stayed at the exact same index and still matches.
    if (
      refLineNo >= minSearchLine &&
      refLineNo <= currentLines.length &&
      currentLines[refLineNo - 1] === expectedText &&
      !usedTargetLines.has(refLineNo)
    ) {
      resolved[refLineNo] = slots;
      usedTargetLines.add(refLineNo);
      minSearchLine = refLineNo + 1;
      continue;
    }

    // Dynamic path: search forward from previous matched statement first, picking closest match.
    let bestLine: number | null = null;
    let bestDist = Infinity;

    for (let idx = minSearchLine; idx <= currentLines.length; idx++) {
      if (usedTargetLines.has(idx)) continue;
      if (currentLines[idx - 1] === expectedText) {
        const dist = Math.abs(idx - refLineNo);
        if (dist < bestDist) {
          bestDist = dist;
          bestLine = idx;
        }
      }
    }

    // Fallback: search anywhere unused in the document in case statements were reordered.
    if (bestLine === null) {
      for (let idx = 1; idx <= currentLines.length; idx++) {
        if (usedTargetLines.has(idx)) continue;
        if (currentLines[idx - 1] === expectedText) {
          const dist = Math.abs(idx - refLineNo);
          if (dist < bestDist) {
            bestDist = dist;
            bestLine = idx;
          }
        }
      }
    }

    if (bestLine !== null) {
      resolved[bestLine] = slots;
      usedTargetLines.add(bestLine);
      if (bestLine >= minSearchLine) {
        minSearchLine = bestLine + 1;
      }
    }
  }

  return resolved;
}

/**
 * Computes subtle inlay type and opcode-count badges per line.
 */
export function computeInlayHints(
  source: string,
  lineToSlots: Record<number, number[]> = {},
  compiledAvailable = false,
  referenceSource?: string
): InlayHint[] {
  const hints: InlayHint[] = [];
  const symbols = extractPruvSymbols(source);
  for (const sym of symbols) {
    if (sym.kind === 'state') {
      hints.push({ line: sym.line, text: sym.type, kind: 'type' });
    } else if (sym.kind === 'param') {
      hints.push({
        line: sym.line,
        text: sym.type === 'u64' ? 'u64' : sym.type,
        kind: 'type'
      });
    }
  }

  if (compiledAvailable) {
    const resolvedMap = resolveDynamicLineToSlots(source, lineToSlots, referenceSource);
    for (const [lineStr, slots] of Object.entries(resolvedMap)) {
      const lineNo = Number(lineStr);
      if (!Number.isInteger(lineNo) || lineNo < 1 || slots.length === 0) continue;
      hints.push({
        line: lineNo,
        text: `+${slots.length} op${slots.length === 1 ? '' : 's'}`,
        kind: 'op'
      });
    }
  }

  return hints;
}
