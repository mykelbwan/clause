import { isCanonicalU64 } from "@clause/abi3";

export const MAX_SOURCE_BYTES = 64 * 1024;
export const MAX_BODY_BYTES = 64 * 1024;

export interface CompileVerifyRequest {
  source: string;
  params: Record<string, string | boolean>;
}

export class ValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ValidationError";
  }
}

const PARAM_NAME_RE = /^[a-zA-Z_][a-zA-Z0-9_]*$/;
const O1_ADDR_RE = /^o1[023456789acdefghjklmnpqrstuvwxyz]+$/;

/**
 * Validate incoming request body strictly:
 * - source must be a non-empty string <= 64 KiB
 * - params must be a plain object mapping identifier -> boolean | o1... address | canonical decimal u64 string
 * - Raw JS numbers are ALWAYS rejected (lossless u64 rule).
 */
export function validateCompileRequest(body: unknown): CompileVerifyRequest {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    throw new ValidationError("Request body must be a JSON object");
  }
  const obj = body as Record<string, unknown>;
  const keys = Object.keys(obj);
  for (const k of keys) {
    if (k !== "source" && k !== "params") {
      throw new ValidationError(`Unexpected request field "${k}"`);
    }
  }

  if (typeof obj.source !== "string" || obj.source.trim().length === 0) {
    throw new ValidationError('"source" must be a non-empty string');
  }
  const sourceBytes = Buffer.byteLength(obj.source, "utf8");
  if (sourceBytes > MAX_SOURCE_BYTES) {
    throw new ValidationError(
      `"source" exceeds maximum size of ${MAX_SOURCE_BYTES} bytes`,
    );
  }

  const rawParams = obj.params ?? {};
  if (!rawParams || typeof rawParams !== "object" || Array.isArray(rawParams)) {
    throw new ValidationError('"params" must be a JSON object');
  }

  const validated: Record<string, string | boolean> = {};
  for (const [k, v] of Object.entries(rawParams as Record<string, unknown>)) {
    if (!PARAM_NAME_RE.test(k)) {
      throw new ValidationError(`Invalid parameter name "${k}"`);
    }
    if (typeof v === "boolean") {
      validated[k] = v;
      continue;
    }
    if (typeof v === "number") {
      throw new ValidationError(
        `Parameter "${k}" must be a canonical decimal u64 string, not a JSON number`,
      );
    }
    if (typeof v === "string") {
      if (v.startsWith("o1")) {
        if (!O1_ADDR_RE.test(v)) {
          throw new ValidationError(
            `Parameter "${k}" has invalid o1 address characters`,
          );
        }
        validated[k] = v;
        continue;
      }
      if (!isCanonicalU64(v)) {
        throw new ValidationError(
          `Parameter "${k}" must be a canonical decimal u64 string (no leading zeroes, signs, or decimals) or o1 address; got "${v}"`,
        );
      }
      validated[k] = v;
      continue;
    }
    throw new ValidationError(
      `Parameter "${k}" has unsupported type "${typeof v}"`,
    );
  }

  return { source: obj.source, params: validated };
}

/**
 * Validate a custom_program JSON definition for POST /api/encode.
 * Ensures lossless decimal u64 strings (rejects raw JS numbers) and bounded payload.
 */
export function validateEncodeRequest(body: unknown): Record<string, unknown> {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    throw new ValidationError("Request body must be a JSON object");
  }
  const raw = body as Record<string, unknown>;
  const defWrapper =
    "definition" in raw &&
    raw.definition &&
    typeof raw.definition === "object" &&
    !Array.isArray(raw.definition)
      ? raw
      : "program" in raw
        ? { kind: "custom_program", definition: raw }
        : null;

  if (!defWrapper) {
    throw new ValidationError(
      'Expected a custom_program JSON object ({ kind: "custom_program", definition: { ... } })',
    );
  }
  if (defWrapper.kind !== "custom_program") {
    throw new ValidationError(
      `Unsupported definition kind "${String(defWrapper.kind)}" (expected "custom_program")`,
    );
  }
  const inner = defWrapper.definition as Record<string, unknown>;

  const requiredStrings = [
    "claim_authority",
    "recovery_authority",
    "claim_recipient",
    "recovery_recipient",
  ];
  for (const field of requiredStrings) {
    const val = inner[field];
    if (typeof val !== "string" || !O1_ADDR_RE.test(val)) {
      throw new ValidationError(
        `Field "${field}" must be a valid o1… bech32m address`,
      );
    }
  }

  const requiredU64 = [
    "deadline_height",
    "max_fee_micronoid",
    "max_payout_micronoid",
    "min_retained_micronoid",
  ];
  for (const field of requiredU64) {
    const val = inner[field];
    if (typeof val === "number") {
      throw new ValidationError(
        `Field "${field}" must be a canonical decimal u64 string, not a JSON number`,
      );
    }
    if (typeof val !== "string" || !isCanonicalU64(val)) {
      throw new ValidationError(
        `Field "${field}" must be a canonical decimal u64 string`,
      );
    }
  }

  const requiredBools = [
    "claim_can_continue",
    "claim_can_close",
    "recovery_can_continue",
    "recovery_can_close",
    "unrestricted_payout_recipient",
  ];
  for (const field of requiredBools) {
    if (typeof inner[field] !== "boolean") {
      throw new ValidationError(`Field "${field}" must be a boolean`);
    }
  }

  if (!Array.isArray(inner.state) || inner.state.length !== 2) {
    throw new ValidationError(
      'Field "state" must be a 2-element array of canonical decimal u64 strings',
    );
  }
  for (let i = 0; i < 2; i++) {
    const sv = inner.state[i];
    if (typeof sv === "number") {
      throw new ValidationError(
        `state[${i}] must be a canonical decimal u64 string, not a JSON number`,
      );
    }
    if (typeof sv !== "string" || !isCanonicalU64(sv)) {
      throw new ValidationError(
        `state[${i}] must be a canonical decimal u64 string`,
      );
    }
  }

  if (!Array.isArray(inner.program) || inner.program.length > 16) {
    throw new ValidationError(
      'Field "program" must be an array of at most 16 instructions',
    );
  }
  for (let i = 0; i < inner.program.length; i++) {
    const step = inner.program[i];
    if (!step || typeof step !== "object" || Array.isArray(step)) {
      throw new ValidationError(`program[${i}] must be an object`);
    }
    const imm = (step as Record<string, unknown>).immediate;
    if (typeof imm === "number") {
      throw new ValidationError(
        `program[${i}].immediate must be a canonical decimal u64 string, not a JSON number`,
      );
    }
    if (typeof imm !== "string" || !isCanonicalU64(imm)) {
      throw new ValidationError(
        `program[${i}].immediate must be a canonical decimal u64 string`,
      );
    }
  }

  return defWrapper;
}
