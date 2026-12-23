import { decodeOpeningHex, encodeOpeningHex } from './codec.js';

export const PARANO1D_CONTRACT_FORMAT = 'parano1d-contract' as const;
export const PARANO1D_CONTRACT_VERSION = 1 as const;
export const PARANO1D_CONTRACT_FILE_LIMIT_BYTES = 5 * 1024 * 1024;
export const PARANO1D_CONTRACT_NAME_MAX_CODE_POINTS = 64;
export const PARANO1D_OPENING_MAX_BYTES = 4096;

export type Parano1dReceiptKind = 'funding' | 'call';

export interface Parano1dSharedProof {
  kind: Parano1dReceiptKind;
  receipt_hex: string;
}

export interface Parano1dContractFile {
  format: typeof PARANO1D_CONTRACT_FORMAT;
  version: typeof PARANO1D_CONTRACT_VERSION;
  name: string;
  opening_hex: string;
  proof: Parano1dSharedProof | null;
}

const CONTRACT_FILE_KEYS = new Set(['format', 'version', 'name', 'opening_hex', 'proof']);
const SHARED_PROOF_KEYS = new Set(['kind', 'receipt_hex']);
const VALID_RECEIPT_KINDS = new Set<string>(['funding', 'call']);
const CONTROL_CHAR_GLOBAL_RE = /\p{Cc}/gu;
const CONTROL_CHAR_RE = /\p{Cc}/u;
const EVEN_HEX_RE = /^[0-9a-fA-F]+$/;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false;
  }
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function assertAllowedKeys(obj: Record<string, unknown>, allowed: Set<string>, label: string): void {
  for (const key of Object.keys(obj)) {
    if (!allowed.has(key)) {
      throw new Error(`Unexpected ${label} field: "${key}"`);
    }
  }
}

function isNonEmptyEvenHex(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length % 2 === 0 && EVEN_HEX_RE.test(value);
}

function validateSharedProof(raw: unknown): Parano1dSharedProof {
  if (!isPlainObject(raw)) {
    throw new Error('Invalid proof: expected a plain object or null');
  }
  assertAllowedKeys(raw, SHARED_PROOF_KEYS, 'proof');
  if (typeof raw.kind !== 'string' || !VALID_RECEIPT_KINDS.has(raw.kind)) {
    throw new Error(`Invalid proof.kind: expected "funding" or "call"`);
  }
  if (!isNonEmptyEvenHex(raw.receipt_hex)) {
    throw new Error('Invalid proof.receipt_hex: expected non-empty even-length hexadecimal string');
  }
  return {
    kind: raw.kind as Parano1dReceiptKind,
    receipt_hex: raw.receipt_hex.toLowerCase(),
  };
}

/**
 * Strip Unicode control characters, trim surrounding whitespace, and truncate
 * to at most 64 Unicode code points to satisfy parano1d's `validate_name`.
 * Empty string `""` is allowed.
 */
export function sanitizeContractName(raw: string): string {
  const cleaned = raw.replace(CONTROL_CHAR_GLOBAL_RE, '').trim();
  return Array.from(cleaned).slice(0, PARANO1D_CONTRACT_NAME_MAX_CODE_POINTS).join('');
}

/**
 * Mirrors parano1d's `validate_name`: at most 64 Unicode code points and no
 * Unicode control characters (`Cc`). Empty string `""` is allowed.
 */
export function validateContractName(name: string): boolean {
  if (typeof name !== 'string') {
    return false;
  }
  return Array.from(name).length <= PARANO1D_CONTRACT_NAME_MAX_CODE_POINTS && !CONTROL_CHAR_RE.test(name);
}

/**
 * Build an exact 5-key `parano1d-contract` v1 object matching `noid_gui`'s
 * `ContractFile` (`#[serde(deny_unknown_fields)]`).
 */
export function buildParano1dContractFile(input: {
  name: string;
  openingHex: string;
  proof?: Parano1dSharedProof | null;
}): Parano1dContractFile {
  if (typeof input.openingHex !== 'string') {
    throw new Error('Invalid openingHex: expected a string');
  }
  const trimmedOpening = input.openingHex.trim();
  const decoded = decodeOpeningHex(trimmedOpening);
  const normalizedOpeningHex = encodeOpeningHex(decoded);
  const normalizedProof =
    input.proof === undefined || input.proof === null ? null : validateSharedProof(input.proof);

  return {
    format: PARANO1D_CONTRACT_FORMAT,
    version: PARANO1D_CONTRACT_VERSION,
    name: sanitizeContractName(input.name),
    opening_hex: normalizedOpeningHex,
    proof: normalizedProof,
  };
}

/**
 * Strictly parse and validate a `parano1d-contract` v1 JSON object, mirroring
 * `noid_gui`'s `read_contract_file` (`#[serde(deny_unknown_fields)]`).
 */
export function parseParano1dContractFile(raw: unknown): Parano1dContractFile {
  if (!isPlainObject(raw)) {
    throw new Error('Invalid contract file: expected a JSON object');
  }
  assertAllowedKeys(raw, CONTRACT_FILE_KEYS, 'contract file');

  if (raw.format !== PARANO1D_CONTRACT_FORMAT) {
    throw new Error(
      `Unsupported contract file format: expected "${PARANO1D_CONTRACT_FORMAT}", got ${JSON.stringify(raw.format)}`,
    );
  }
  if (typeof raw.version !== 'number' || !Number.isInteger(raw.version) || raw.version !== PARANO1D_CONTRACT_VERSION) {
    throw new Error(
      `Unsupported contract file version: expected ${PARANO1D_CONTRACT_VERSION}, got ${JSON.stringify(raw.version)}`,
    );
  }
  if (typeof raw.name !== 'string' || !validateContractName(raw.name)) {
    throw new Error('Contract name must be at most 64 characters without control characters.');
  }
  if (!isNonEmptyEvenHex(raw.opening_hex)) {
    throw new Error('Invalid opening_hex: expected non-empty even-length hexadecimal string');
  }
  if (raw.opening_hex.length / 2 > PARANO1D_OPENING_MAX_BYTES) {
    throw new Error(
      `Contract terms exceed ${PARANO1D_OPENING_MAX_BYTES} byte limit (got ${raw.opening_hex.length / 2} bytes).`,
    );
  }

  let proof: Parano1dSharedProof | null = null;
  if (Object.hasOwn(raw, 'proof') && raw.proof !== undefined && raw.proof !== null) {
    proof = validateSharedProof(raw.proof);
  }

  return {
    format: PARANO1D_CONTRACT_FORMAT,
    version: PARANO1D_CONTRACT_VERSION,
    name: raw.name,
    opening_hex: raw.opening_hex.toLowerCase(),
    proof,
  };
}
