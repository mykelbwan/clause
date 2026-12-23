import { isCanonicalU64, type CustomProgramDefinition } from '@clause/abi3';

export const DEFAULT_RPC_URL = 'http://127.0.0.1:9601';

/** Strict read-only / verify allowlist verified against live parano1d RPC. */
export const ALLOWED_RPC_METHODS = [
  'paranoid_getContractProtocol',
  'paranoid_createObject',
  'paranoid_getObjectStatus',
  'paranoid_getObjectInstances',
  'paranoid_verifyReceipt',
  'paranoid_verifyObjectReceipt'
] as const;

export type AllowedRpcMethod = (typeof ALLOWED_RPC_METHODS)[number];

export const LOCAL_OWNER_RPC_METHODS = [
  'paranoid_walletWatchObject',
  'paranoid_walletFundObject',
  'paranoid_previewObjectCall',
  'paranoid_walletCallObject'
] as const;

export type LocalOwnerRpcMethod = (typeof LOCAL_OWNER_RPC_METHODS)[number];

const ALLOWED_SET = new Set<string>(ALLOWED_RPC_METHODS);
const LOCAL_OWNER_SET = new Set<string>(LOCAL_OWNER_RPC_METHODS);

/** Verified receipt bounds from AGENT.md §3.2 */
export const MAX_PAYMENT_RECEIPT_BYTES = 128 * 1024; // 131,072 bytes
export const MAX_CONTRACT_RECEIPT_BYTES = 1_110_624; // 1,110,624 bytes
export const MAX_HTTP_BODY_BYTES = 2_237_632; // 2,237,632 bytes

const MIN_RAW_HEX_RECEIPT_BYTES = 32;
const HEX_EVEN_RE = /^(?:[0-9a-fA-F]{2})+$/;
const HEX_32B_RE = /^[0-9a-fA-F]{64}$/;
const OPENING_HEX_RE = /^[0-9a-fA-F]{1398}$/;
const HEADER_212B_HEX_RE = /^[0-9a-fA-F]{424}$/;

const ALLOWED_RECEIPT_KEYS = new Set([
  'kind',
  'object_id',
  'opening_hex',
  'txid',
  'claimed_height',
  'merkle_proof',
  'header_hex',
  'block_hash',
  'slot_index',
  'call',
  'receipt_hex'
]);

const RAW_U64_BRAND = Symbol('clause.rawU64');

/** Lossless unsigned 64-bit integer token emitted unquoted in JSON. */
export interface RawU64Token {
  readonly [RAW_U64_BRAND]: true;
  readonly decimal: string;
}

export function rawU64(value: string | bigint): RawU64Token {
  const decimal = typeof value === 'bigint' ? value.toString(10) : value;
  if (!isCanonicalU64(decimal)) {
    throw new RangeError(
      `Invalid u64 token: ${JSON.stringify(decimal)} (expected canonical unsigned decimal 0..18446744073709551615)`
    );
  }
  return { [RAW_U64_BRAND]: true, decimal };
}

export function isRawU64Token(value: unknown): value is RawU64Token {
  return (
    typeof value === 'object' &&
    value !== null &&
    RAW_U64_BRAND in value &&
    typeof (value as RawU64Token).decimal === 'string'
  );
}

/**
 * Serializes JSON losslessly while emitting `RawU64Token` values as raw unquoted
 * decimal integer tokens (never converting through JS `Number`).
 */
export function serializeJsonLossless(value: unknown, space = 0): string {
  const indentUnit = space > 0 ? ' '.repeat(space) : '';

  const encode = (val: unknown, depth: number): string => {
    if (isRawU64Token(val)) {
      if (!isCanonicalU64(val.decimal)) {
        throw new RangeError(`Invalid RawU64Token decimal: ${val.decimal}`);
      }
      return val.decimal;
    }
    if (val === null || val === undefined) return 'null';
    if (typeof val === 'boolean') return val ? 'true' : 'false';
    if (typeof val === 'string') return JSON.stringify(val);
    if (typeof val === 'number') {
      if (!Number.isSafeInteger(val) && !Number.isFinite(val)) {
        throw new RangeError(`Non-finite JSON number: ${val}`);
      }
      if (Number.isInteger(val) && !Number.isSafeInteger(val)) {
        throw new RangeError(`Unsafe integer ${val}; use rawU64() for values > 2^53 - 1`);
      }
      return JSON.stringify(val);
    }
    if (typeof val === 'bigint') {
      return rawU64(val).decimal;
    }
    if (Array.isArray(val)) {
      if (val.length === 0) return '[]';
      if (!indentUnit) {
        return `[${val.map((item) => encode(item, depth + 1)).join(',')}]`;
      }
      const pad = indentUnit.repeat(depth + 1);
      const closePad = indentUnit.repeat(depth);
      return `[\n${val.map((item) => `${pad}${encode(item, depth + 1)}`).join(',\n')}\n${closePad}]`;
    }
    if (typeof val === 'object') {
      const entries = Object.entries(val as Record<string, unknown>).filter(
        ([, v]) => v !== undefined
      );
      if (entries.length === 0) return '{}';
      if (!indentUnit) {
        return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${encode(v, depth + 1)}`).join(',')}}`;
      }
      const pad = indentUnit.repeat(depth + 1);
      const closePad = indentUnit.repeat(depth);
      return `{\n${entries.map(([k, v]) => `${pad}${JSON.stringify(k)}: ${encode(v, depth + 1)}`).join(',\n')}\n${closePad}}`;
    }
    throw new TypeError(`Unsupported JSON value type: ${typeof val}`);
  };

  return encode(value, 0);
}

/**
 * Converts a `CustomProgramDefinition` into the exact wire shape accepted by the live
 * `parano1d` `paranoid_createObject` RPC:
 * - Wrapper `{ kind: "custom_program", definition: { ... } }` IS required by parano1d.
 * - `state` and `program[].immediate` MUST remain quoted canonical decimal strings.
 * - Policy fields (`deadline_height`, `max_fee_micronoid`, `max_payout_micronoid`,
 *   `min_retained_micronoid`) MUST be unquoted JSON `u64` integer tokens.
 */
export function toCreateObjectRpcPayload(def: CustomProgramDefinition): Record<string, unknown> {
  const inner = def.definition;
  return {
    kind: 'custom_program',
    definition: {
      state: [inner.state[0], inner.state[1]],
      program: inner.program.map((inst) => ({
        opcode: inst.opcode,
        destination: inst.destination,
        left: inst.left,
        right: inst.right,
        predicate: { source: inst.predicate.source, inverted: inst.predicate.inverted },
        immediate: inst.immediate
      })),
      claim_authority: inner.claim_authority,
      recovery_authority: inner.recovery_authority,
      claim_recipient: inner.claim_recipient,
      recovery_recipient: inner.recovery_recipient,
      deadline_height: rawU64(inner.deadline_height),
      max_fee_micronoid: rawU64(inner.max_fee_micronoid),
      max_payout_micronoid: rawU64(inner.max_payout_micronoid),
      min_retained_micronoid: rawU64(inner.min_retained_micronoid),
      claim_can_continue: inner.claim_can_continue,
      claim_can_close: inner.claim_can_close,
      recovery_can_continue: inner.recovery_can_continue,
      recovery_can_close: inner.recovery_can_close,
      unrestricted_payout_recipient: inner.unrestricted_payout_recipient
    }
  };
}

/** Builds exact `[opening_hex, deposit_u64, fee_u64]` params for `paranoid_walletFundObject`. */
export function buildFundObjectParams(
  openingHex: string,
  depositStr: string,
  feeStr: string
): [string, RawU64Token, RawU64Token] {
  return [openingHex, rawU64(depositStr), rawU64(feeStr)];
}

export interface PreviewObjectCallInput {
  openingHex: string;
  slotIndex: string;
  creationId: string;
  terminal: boolean;
  payoutAddress: string;
  payoutStr: string;
  feeStr: string;
}

/**
 * Builds the exact request body expected by `paranoid_previewObjectCall`:
 * `{ opening_hex, slot_index: u64, creation_id: u64, terminal: bool, payout: null | { address, amount_micronoid: u64 }, fee_micronoid: u64 }`.
 */
export function buildPreviewObjectCallBody(input: PreviewObjectCallInput): Record<string, unknown> {
  const payoutToken = rawU64(input.terminal ? '0' : input.payoutStr);
  const payout =
    input.terminal || payoutToken.decimal === '0'
      ? null
      : {
          address: input.payoutAddress,
          amount_micronoid: payoutToken
        };
  return {
    opening_hex: input.openingHex,
    slot_index: rawU64(input.slotIndex),
    creation_id: rawU64(input.creationId),
    terminal: input.terminal,
    payout,
    fee_micronoid: rawU64(input.feeStr)
  };
}

export interface RpcResponse<T = unknown> {
  jsonrpc: string;
  id: number | string | null;
  result?: T;
  error?: { code: number; message: string; data?: unknown };
}

export interface RpcTransportOptions {
  /** Base URL for the backend API (empty string for same-origin). */
  proxyBaseUrl?: string;
  /** When true and endpoint is loopback, route through POST /api/rpc-proxy to avoid CORS. */
  useProxy?: boolean;
}

export interface ObjectInstanceEntry {
  slot_index: number | string;
  creation_id: number | string;
  value?: number | string;
  balance_micronoid?: string;
  amount_micronoid?: string;
  amount?: string;
  height?: string;
}

export interface CallPreviewResult {
  txid: string;
  call_height: number | string;
  authority: string;
  recovery: boolean | string;
  fee: number | string;
  retained: number | string;
  payout: number | string;
  successor: unknown;
  [k: string]: unknown;
}

export interface CallReviewGuards {
  expected_txid: string;
  expected_call_height: RawU64Token;
  expected_authority: string;
  expected_recovery: boolean;
}

/**
 * Strictly checks whether an RPC URL resolves to loopback (`127.0.0.1`, `localhost`, or `[::1]`).
 * Rejects remote hosts, LAN IPs, non-http(s) schemes, and malformed URLs.
 */
export function isLoopbackRpcUrl(endpoint: string): boolean {
  const trimmed = endpoint.trim();
  if (!trimmed) return false;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
    const host = parsed.hostname.toLowerCase();
    return host === '127.0.0.1' || host === 'localhost' || host === '[::1]';
  } catch {
    return false;
  }
}

export function assertLoopbackRpcUrl(endpoint: string): void {
  if (!isLoopbackRpcUrl(endpoint)) {
    throw new Error(
      `Local Owner Mode blocked: RPC URL "${endpoint}" is not loopback. Only http://127.0.0.1, http://localhost, or http://[::1] is permitted.`
    );
  }
}

export function assertAllowedRpcMethod(method: string): asserts method is AllowedRpcMethod {
  if (!ALLOWED_SET.has(method)) {
    throw new Error(
      `RPC method "${method}" is blocked. Clause strictly allowlists read-only methods: ${ALLOWED_RPC_METHODS.join(', ')}`
    );
  }
}

export function assertLocalOwnerRpcMethod(
  method: string,
  endpoint: string,
  localOwnerEnabled: boolean
): asserts method is LocalOwnerRpcMethod {
  if (!localOwnerEnabled) {
    throw new Error(
      `RPC method "${method}" requires explicitly enabling Local Owner Mode (Loopback Only).`
    );
  }
  assertLoopbackRpcUrl(endpoint);
  if (!LOCAL_OWNER_SET.has(method)) {
    throw new Error(
      `RPC method "${method}" is not in the Local Owner allowlist: ${LOCAL_OWNER_RPC_METHODS.join(', ')}`
    );
  }
}

export function buildCallReviewGuards(preview: CallPreviewResult): CallReviewGuards {
  const required: Array<keyof CallPreviewResult> = [
    'txid',
    'call_height',
    'authority',
    'recovery'
  ];
  for (const field of required) {
    const val = preview[field];
    if (val === undefined || val === null || String(val).trim().length === 0) {
      throw new Error(`Preview response missing required review guard field "${String(field)}"`);
    }
  }
  let expectedRecovery: boolean;
  if (typeof preview.recovery === 'boolean') {
    expectedRecovery = preview.recovery;
  } else if (preview.recovery === 'true' || preview.recovery === 'false') {
    expectedRecovery = preview.recovery === 'true';
  } else {
    throw new Error(`Preview response field "recovery" must be a boolean (got ${JSON.stringify(preview.recovery)})`);
  }
  return {
    expected_txid: String(preview.txid),
    expected_call_height: rawU64(String(preview.call_height)),
    expected_authority: String(preview.authority),
    expected_recovery: expectedRecovery
  };
}

function buildRpcRequestInit(
  endpoint: string,
  rawBody: string,
  signal: AbortSignal,
  transport?: RpcTransportOptions
): { url: string; init: RequestInit } {
  const useProxy = Boolean(transport?.useProxy && isLoopbackRpcUrl(endpoint));
  if (useProxy) {
    const base = (transport?.proxyBaseUrl ?? '').replace(/\/+$/, '');
    return {
      url: `${base}/api/rpc-proxy`,
      init: {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Clause-Rpc-Target': endpoint.trim()
        },
        body: rawBody,
        signal
      }
    };
  }
  return {
    url: endpoint.trim(),
    init: {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: rawBody,
      signal
    }
  };
}

async function parseRpcResponse<T>(res: Response): Promise<T> {
  const text = await res.text();
  let payload: RpcResponse<T> & { ok?: boolean; error?: unknown };
  try {
    payload = JSON.parse(text) as RpcResponse<T> & { ok?: boolean; error?: unknown };
  } catch {
    if (!res.ok) {
      throw new Error(`RPC HTTP ${res.status}: ${res.statusText}`);
    }
    throw new Error('RPC returned invalid JSON response');
  }
  if (!res.ok) {
    if (typeof payload.error === 'string') {
      throw new Error(`RPC HTTP ${res.status}: ${payload.error}`);
    }
    if (payload.error && typeof payload.error === 'object' && 'message' in payload.error) {
      const rpcErr = payload.error as { code?: number; message: string; data?: unknown };
      const detail = rpcErr.data ? ` (${typeof rpcErr.data === 'string' ? rpcErr.data : JSON.stringify(rpcErr.data)})` : '';
      throw new Error(`RPC error ${rpcErr.code ?? res.status}: ${rpcErr.message}${detail}`);
    }
    throw new Error(`RPC HTTP ${res.status}: ${res.statusText}`);
  }
  if (payload.error) {
    if (typeof payload.error === 'string') {
      throw new Error(`RPC error: ${payload.error}`);
    }
    const rpcErr = payload.error as { code: number; message: string; data?: unknown };
    const detail = rpcErr.data ? ` (${typeof rpcErr.data === 'string' ? rpcErr.data : JSON.stringify(rpcErr.data)})` : '';
    throw new Error(`RPC error ${rpcErr.code}: ${rpcErr.message}${detail}`);
  }
  return payload.result as T;
}

export async function callLocalOwnerRpc<T = unknown>(
  endpoint: string,
  method: LocalOwnerRpcMethod,
  params: unknown[],
  localOwnerEnabled: boolean,
  fetchImpl: typeof fetch = fetch,
  timeoutMs = 15_000,
  transport?: RpcTransportOptions
): Promise<T> {
  assertLocalOwnerRpcMethod(method, endpoint, localOwnerEnabled);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const rawBody = serializeJsonLossless({ jsonrpc: '2.0', id: 1, method, params });
  try {
    const req = buildRpcRequestInit(endpoint, rawBody, controller.signal, transport);
    const res = await fetchImpl(req.url, req.init);
    return await parseRpcResponse<T>(res);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Executes `paranoid_walletCallObject` strictly bound to all 4 `expected_*` guards
 * produced by `paranoid_previewObjectCall`. Never modifies the reviewed call payload.
 */
export async function executeReviewedObjectCall<T = unknown>(
  endpoint: string,
  requestBody: Record<string, unknown>,
  preview: CallPreviewResult,
  localOwnerEnabled: boolean,
  fetchImpl: typeof fetch = fetch,
  transport?: RpcTransportOptions
): Promise<T> {
  const guards = buildCallReviewGuards(preview);
  const boundRequest = {
    ...requestBody,
    ...guards
  };
  return callLocalOwnerRpc<T>(
    endpoint,
    'paranoid_walletCallObject',
    [boundRequest],
    localOwnerEnabled,
    fetchImpl,
    15_000,
    transport
  );
}

export async function callReadOnlyRpc<T = unknown>(
  endpoint: string,
  method: AllowedRpcMethod,
  params: unknown[] = [],
  fetchImpl: typeof fetch = fetch,
  timeoutMs = 10_000,
  transport?: RpcTransportOptions
): Promise<T> {
  assertAllowedRpcMethod(method);
  const url = endpoint.trim();
  if (!/^https?:\/\//.test(url)) {
    throw new Error('RPC endpoint must start with http:// or https://');
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const rawBody = serializeJsonLossless({ jsonrpc: '2.0', id: 1, method, params });
  try {
    const req = buildRpcRequestInit(endpoint, rawBody, controller.signal, transport);
    const res = await fetchImpl(req.url, req.init);
    return await parseRpcResponse<T>(res);
  } finally {
    clearTimeout(timer);
  }
}

export interface ReceiptValidation {
  ok: boolean;
  kind: 'payment' | 'contract' | 'unknown';
  byteLength: number;
  error?: string;
  errors?: string[];
}

/**
 * Strictly validates raw hex or structured JSON receipt payloads against
 * Parano1d receipt format and ABI 3 byte limits.
 */
export function validateReceiptBounds(
  rawInput: string,
  kindHint?: 'payment' | 'contract'
): ReceiptValidation {
  const trimmed = rawInput.trim();
  if (!trimmed) {
    return {
      ok: false,
      kind: 'unknown',
      byteLength: 0,
      error: 'Paste a receipt payload first.',
      errors: ['Empty receipt payload']
    };
  }

  let inferredKind: 'payment' | 'contract' = kindHint ?? 'payment';
  let byteLength = new TextEncoder().encode(trimmed).byteLength;

  if (trimmed.startsWith('{')) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      return {
        ok: false,
        kind: 'unknown',
        byteLength,
        error: 'Invalid JSON receipt payload.',
        errors: ['Malformed JSON syntax']
      };
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return {
        ok: false,
        kind: 'unknown',
        byteLength,
        error: 'Receipt JSON must be an object.',
        errors: ['Expected JSON object']
      };
    }
    const obj = parsed as Record<string, unknown>;
    if ('object_id' in obj || 'opening_hex' in obj || 'call' in obj || obj.kind === 'contract') {
      inferredKind = 'contract';
    }

    const errors: string[] = [];

    for (const key of Object.keys(obj)) {
      if (!ALLOWED_RECEIPT_KEYS.has(key)) {
        errors.push(`Unknown receipt field "${key}"`);
      }
    }

    if (obj.kind !== undefined && obj.kind !== 'payment' && obj.kind !== 'contract') {
      errors.push(`Invalid "kind" value: expected "payment" or "contract"`);
    }

    if (typeof obj.txid !== 'string' || !HEX_32B_RE.test(obj.txid)) {
      errors.push('Field "txid" must be a 64-character hexadecimal string (32 bytes)');
    }

    if (typeof obj.claimed_height !== 'string' || !isCanonicalU64(obj.claimed_height)) {
      errors.push('Field "claimed_height" must be a canonical decimal u64 string');
    }

    const hasValidProof =
      Array.isArray(obj.merkle_proof) &&
      obj.merkle_proof.length > 0 &&
      obj.merkle_proof.every((entry) => typeof entry === 'string' && HEX_EVEN_RE.test(entry));
    const hasValidReceiptHex =
      typeof obj.receipt_hex === 'string' &&
      HEX_EVEN_RE.test(obj.receipt_hex) &&
      obj.receipt_hex.length >= MIN_RAW_HEX_RECEIPT_BYTES * 2;

    if (!hasValidProof && !hasValidReceiptHex) {
      errors.push(
        'Missing proof data: provide non-empty "merkle_proof" array of even-length hex strings (or "receipt_hex")'
      );
    }

    if (obj.header_hex !== undefined) {
      if (typeof obj.header_hex !== 'string' || !HEADER_212B_HEX_RE.test(obj.header_hex)) {
        errors.push('Field "header_hex" must be a 424-character hex string (212-byte block header)');
      }
    }

    if (obj.block_hash !== undefined) {
      if (typeof obj.block_hash !== 'string' || !HEX_32B_RE.test(obj.block_hash)) {
        errors.push('Field "block_hash" must be a 64-character hex string (32 bytes)');
      }
    }

    if (obj.opening_hex !== undefined) {
      if (typeof obj.opening_hex !== 'string' || !OPENING_HEX_RE.test(obj.opening_hex)) {
        errors.push('Field "opening_hex" must be a 1,398-character hex string (699-byte NOIDOBJ3 opening)');
      }
    }

    if (inferredKind === 'contract') {
      const hasObjectId = typeof obj.object_id === 'string' && obj.object_id.trim().length > 0;
      const hasOpening = typeof obj.opening_hex === 'string' && OPENING_HEX_RE.test(obj.opening_hex);
      if (!hasObjectId && !hasOpening) {
        errors.push('Contract receipts require a non-empty "object_id" or 699-byte "opening_hex"');
      }
    }

    if (errors.length > 0) {
      return {
        ok: false,
        kind: inferredKind,
        byteLength,
        error: errors.join('; '),
        errors
      };
    }
  } else if (/^[0-9a-fA-F]+$/.test(trimmed)) {
    if (trimmed.length % 2 !== 0) {
      return {
        ok: false,
        kind: 'unknown',
        byteLength: 0,
        error: 'Hex receipt must have an even length.',
        errors: ['Odd-length hexadecimal string']
      };
    }
    byteLength = trimmed.length / 2;
    if (byteLength < MIN_RAW_HEX_RECEIPT_BYTES) {
      return {
        ok: false,
        kind: inferredKind,
        byteLength,
        error: `Hex receipt is truncated (${byteLength} B; minimum ${MIN_RAW_HEX_RECEIPT_BYTES} B expected).`,
        errors: [`Truncated hex receipt (${byteLength} B)`]
      };
    }
    if (!kindHint && byteLength > MAX_PAYMENT_RECEIPT_BYTES) {
      inferredKind = 'contract';
    }
  } else {
    return {
      ok: false,
      kind: 'unknown',
      byteLength,
      error: 'Receipt must be a valid hex-encoded payload or JSON receipt object.',
      errors: ['Unrecognized receipt format']
    };
  }

  const limit = inferredKind === 'contract' ? MAX_CONTRACT_RECEIPT_BYTES : MAX_PAYMENT_RECEIPT_BYTES;
  if (byteLength > limit) {
    const msg = `${inferredKind === 'contract' ? 'Contract call' : 'Payment'} receipt exceeds ${limit.toLocaleString()} bytes (got ${byteLength.toLocaleString()} B).`;
    return {
      ok: false,
      kind: inferredKind,
      byteLength,
      error: msg,
      errors: [msg]
    };
  }
  return { ok: true, kind: inferredKind, byteLength };
}

export interface ReceiptVerifyResult {
  /** `null` when only offline format/byte-bound checks ran (never claim `true` without crypto verification). */
  merkleValid: boolean | null;
  canonical: boolean | null;
  liveUnspent: boolean | null;
  txid: string;
  claimedHeight: string;
  kind: 'payment' | 'contract';
  byteLength: number;
  note: string;
}
