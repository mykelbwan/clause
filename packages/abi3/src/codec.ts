import { decodeAddress, encodeAddress } from './bech32m.js';
import {
  ABI_VERSION,
  INSTRUCTION_BITS,
  MODE_BITS,
  NOOP_INSTRUCTION,
  OPCODE_ID,
  OPCODE_NAMES,
  OPENING_BYTES,
  OPENING_MAGIC,
  OPERAND_ID,
  OPERAND_NAMES,
  PREDICATE_SOURCE_ID,
  PREDICATE_SOURCE_NAMES,
  PROGRAM_STEPS,
  REGISTER_ID,
  REGISTER_NAMES,
  type CustomProgramDefinition,
  type DecodedOpening,
  type Instruction,
  type ObjectRules,
  type PlainEnglishSummary,
} from './types.js';
import {
  U64_MAX,
  bytesToHex,
  formatCanonicalU64,
  formatGroupedU64,
  formatMicroNoidAsNoid,
  hexToBytes,
  parseCanonicalU64,
  readU128LE,
  readU16LE,
  readU64LE,
  writeU128LE,
  writeU16LE,
  writeU64LE,
} from './u64.js';

export const BYTE_OFFSETS = {
  MAGIC: 0, // 8B: 0..8
  VERSION: 8, // 2B: 8..10
  PROGRAM: 10, // 512B: 10..522
  STATE: 522, // 16B: 522..538
  CLAIM_AUTHORITY: 538, // 32B: 538..570
  RECOVERY_AUTHORITY: 570, // 32B: 570..602
  DEADLINE: 602, // 8B: 602..610 (between authorities and recipients!)
  CLAIM_RECIPIENT: 610, // 32B: 610..642
  RECOVERY_RECIPIENT: 642, // 32B: 642..674
  MAX_FEE: 674, // 8B: 674..682
  MIN_RETAINED: 682, // 8B: 682..690
  MAX_PAYOUT: 690, // 8B: 690..698
  MODES: 698, // 1B: 698..699
} as const;

export function buildRules(flags: {
  maxFee: bigint;
  minRetained: bigint;
  maxPayout: bigint;
  claimCanContinue: boolean;
  claimCanClose: boolean;
  recoveryCanContinue: boolean;
  recoveryCanClose: boolean;
  unrestrictedPayoutRecipient: boolean;
}): ObjectRules {
  const modes =
    (flags.claimCanContinue ? MODE_BITS.CLAIM_CONTINUE : 0) |
    (flags.claimCanClose ? MODE_BITS.CLAIM_CLOSE : 0) |
    (flags.recoveryCanContinue ? MODE_BITS.RECOVERY_CONTINUE : 0) |
    (flags.recoveryCanClose ? MODE_BITS.RECOVERY_CLOSE : 0) |
    (flags.unrestrictedPayoutRecipient ? MODE_BITS.ANY_PAYOUT_RECIPIENT : 0);
  return {
    ...flags,
    modes,
  };
}

export function unpackRules(maxFee: bigint, minRetained: bigint, maxPayout: bigint, modes: number): ObjectRules {
  if (!Number.isInteger(modes) || modes < 0 || (modes & ~MODE_BITS.VALID_MODES) !== 0) {
    throw new Error(`Invalid mode byte: 0x${modes.toString(16)} (bits 5..7 must be zero)`);
  }
  return {
    maxFee,
    minRetained,
    maxPayout,
    modes,
    claimCanContinue: (modes & MODE_BITS.CLAIM_CONTINUE) !== 0,
    claimCanClose: (modes & MODE_BITS.CLAIM_CLOSE) !== 0,
    recoveryCanContinue: (modes & MODE_BITS.RECOVERY_CONTINUE) !== 0,
    recoveryCanClose: (modes & MODE_BITS.RECOVERY_CLOSE) !== 0,
    unrestrictedPayoutRecipient: (modes & MODE_BITS.ANY_PAYOUT_RECIPIENT) !== 0,
  };
}

export function isNoopInstruction(inst: Instruction): boolean {
  return (
    inst.opcode === 'keep' &&
    inst.destination === 'state0' &&
    inst.left === 'state0' &&
    inst.right === 'state0' &&
    inst.predicate.source === 'always' &&
    !inst.predicate.inverted &&
    inst.immediate === 0n
  );
}

/** Pack a single ABI 3 instruction into its canonical 20-bit descriptor + u64 immediate pair. */
export function encodeInstructionFields(inst: Instruction): [bigint, bigint] {
  const op = OPCODE_ID[inst.opcode];
  const dest = REGISTER_ID[inst.destination];
  const left = OPERAND_ID[inst.left];
  const right = OPERAND_ID[inst.right];
  const predSrc = PREDICATE_SOURCE_ID[inst.predicate.source];
  if (op === undefined || dest === undefined || left === undefined || right === undefined || predSrc === undefined) {
    throw new Error(`Invalid instruction field in ${JSON.stringify(inst)}`);
  }
  if (inst.immediate < 0n || inst.immediate > U64_MAX) {
    throw new RangeError(`Instruction immediate out of u64 range: ${inst.immediate.toString()}`);
  }
  const descriptor =
    BigInt(op) |
    (BigInt(dest) << 4n) |
    (BigInt(left) << 6n) |
    (BigInt(right) << 11n) |
    (BigInt(predSrc) << 16n) |
    (inst.predicate.inverted ? 1n << 19n : 0n);
  return [descriptor, inst.immediate];
}

/** Unpack a canonical 128-bit descriptor + 128-bit immediate pair into an Instruction. */
export function decodeInstructionFields(descriptor: bigint, immediate: bigint, step: number): Instruction {
  if (descriptor < 0n || descriptor >> BigInt(INSTRUCTION_BITS) !== 0n) {
    throw new Error(`Slot ${step}: non-zero reserved bits in instruction descriptor (0x${descriptor.toString(16)})`);
  }
  if (immediate < 0n || immediate > U64_MAX) {
    throw new Error(`Slot ${step}: instruction immediate exceeds u64::MAX (0x${immediate.toString(16)})`);
  }
  const opcodeId = Number(descriptor & 15n);
  const destId = Number((descriptor >> 4n) & 3n);
  const leftId = Number((descriptor >> 6n) & 31n);
  const rightId = Number((descriptor >> 11n) & 31n);
  const predSrcId = Number((descriptor >> 16n) & 7n);
  const inverted = (descriptor & (1n << 19n)) !== 0n;

  if (opcodeId >= OPCODE_NAMES.length) {
    throw new Error(`Slot ${step}: invalid opcode discriminant ${opcodeId}`);
  }
  if (leftId >= OPERAND_NAMES.length) {
    throw new Error(`Slot ${step}: invalid left operand discriminant ${leftId}`);
  }
  if (rightId >= OPERAND_NAMES.length) {
    throw new Error(`Slot ${step}: invalid right operand discriminant ${rightId}`);
  }
  if (predSrcId >= PREDICATE_SOURCE_NAMES.length) {
    throw new Error(`Slot ${step}: invalid predicate source discriminant ${predSrcId}`);
  }

  return {
    opcode: OPCODE_NAMES[opcodeId],
    destination: REGISTER_NAMES[destId],
    left: OPERAND_NAMES[leftId],
    right: OPERAND_NAMES[rightId],
    predicate: {
      source: PREDICATE_SOURCE_NAMES[predSrcId],
      inverted,
    },
    immediate,
  };
}

/** Count non-trailing-keep active instructions. */
export function countActiveInstructions(program: Instruction[]): number {
  let count = program.length;
  while (count > 0 && isNoopInstruction(program[count - 1])) {
    count--;
  }
  return count;
}

/** Decode a 699-byte NOIDOBJ3 opening hex string (1,398 hex chars). */
export function decodeOpeningHex(hex: string): DecodedOpening {
  const bytes = hexToBytes(hex);
  if (bytes.length !== OPENING_BYTES) {
    throw new Error(
      `Invalid opening length: got ${bytes.length} bytes (${bytes.length * 2} hex chars), expected ${OPENING_BYTES} bytes (${OPENING_BYTES * 2} hex chars)`,
    );
  }
  const magic = String.fromCharCode(...bytes.slice(BYTE_OFFSETS.MAGIC, BYTE_OFFSETS.MAGIC + 8));
  if (magic !== OPENING_MAGIC) {
    throw new Error(`Invalid magic bytes: got ${JSON.stringify(magic)}, expected "${OPENING_MAGIC}"`);
  }
  const abiVersion = readU16LE(bytes, BYTE_OFFSETS.VERSION);
  if (abiVersion !== ABI_VERSION) {
    throw new Error(`Unsupported ABI version: got ${abiVersion}, expected ${ABI_VERSION}`);
  }

  const program: Instruction[] = [];
  for (let i = 0; i < PROGRAM_STEPS; i++) {
    const base = BYTE_OFFSETS.PROGRAM + i * 32;
    const desc = readU128LE(bytes, base);
    const imm = readU128LE(bytes, base + 16);
    program.push(decodeInstructionFields(desc, imm, i));
  }

  const state0 = readU64LE(bytes, BYTE_OFFSETS.STATE);
  const state1 = readU64LE(bytes, BYTE_OFFSETS.STATE + 8);

  const claimAuthority = encodeAddress(bytes.slice(BYTE_OFFSETS.CLAIM_AUTHORITY, BYTE_OFFSETS.CLAIM_AUTHORITY + 32));
  const recoveryAuthority = encodeAddress(
    bytes.slice(BYTE_OFFSETS.RECOVERY_AUTHORITY, BYTE_OFFSETS.RECOVERY_AUTHORITY + 32),
  );
  const deadline = readU64LE(bytes, BYTE_OFFSETS.DEADLINE);
  const claimRecipient = encodeAddress(bytes.slice(BYTE_OFFSETS.CLAIM_RECIPIENT, BYTE_OFFSETS.CLAIM_RECIPIENT + 32));
  const recoveryRecipient = encodeAddress(
    bytes.slice(BYTE_OFFSETS.RECOVERY_RECIPIENT, BYTE_OFFSETS.RECOVERY_RECIPIENT + 32),
  );

  const maxFee = readU64LE(bytes, BYTE_OFFSETS.MAX_FEE);
  const minRetained = readU64LE(bytes, BYTE_OFFSETS.MIN_RETAINED);
  const maxPayout = readU64LE(bytes, BYTE_OFFSETS.MAX_PAYOUT);
  const modes = bytes[BYTE_OFFSETS.MODES];
  const rules = unpackRules(maxFee, minRetained, maxPayout, modes);

  return {
    magic,
    abiVersion,
    program,
    state: [state0, state1],
    claimAuthority,
    recoveryAuthority,
    deadline,
    claimRecipient,
    recoveryRecipient,
    rules,
    activeInstructionCount: countActiveInstructions(program),
  };
}

/** Encode a DecodedOpening into its exact 699-byte NOIDOBJ3 lowercase hex string. */
export function encodeOpeningHex(opening: DecodedOpening): string {
  if (opening.magic !== OPENING_MAGIC) {
    throw new Error(`Invalid magic: expected "${OPENING_MAGIC}"`);
  }
  if (opening.abiVersion !== ABI_VERSION) {
    throw new Error(`Invalid ABI version: expected ${ABI_VERSION}`);
  }
  if (opening.program.length > PROGRAM_STEPS) {
    throw new Error(`Program exceeds ${PROGRAM_STEPS} instructions (got ${opening.program.length})`);
  }
  if ((opening.rules.modes & ~MODE_BITS.VALID_MODES) !== 0) {
    throw new Error(`Invalid mode byte: 0x${opening.rules.modes.toString(16)}`);
  }

  const out = new Uint8Array(OPENING_BYTES);
  for (let i = 0; i < 8; i++) {
    out[i] = OPENING_MAGIC.charCodeAt(i);
  }
  writeU16LE(out, BYTE_OFFSETS.VERSION, ABI_VERSION);

  for (let i = 0; i < PROGRAM_STEPS; i++) {
    const inst = opening.program[i] ?? NOOP_INSTRUCTION;
    const [desc, imm] = encodeInstructionFields(inst);
    const base = BYTE_OFFSETS.PROGRAM + i * 32;
    writeU128LE(out, base, desc);
    writeU128LE(out, base + 16, imm);
  }

  writeU64LE(out, BYTE_OFFSETS.STATE, opening.state[0]);
  writeU64LE(out, BYTE_OFFSETS.STATE + 8, opening.state[1]);

  out.set(decodeAddress(opening.claimAuthority), BYTE_OFFSETS.CLAIM_AUTHORITY);
  out.set(decodeAddress(opening.recoveryAuthority), BYTE_OFFSETS.RECOVERY_AUTHORITY);
  writeU64LE(out, BYTE_OFFSETS.DEADLINE, opening.deadline);
  out.set(decodeAddress(opening.claimRecipient), BYTE_OFFSETS.CLAIM_RECIPIENT);
  out.set(decodeAddress(opening.recoveryRecipient), BYTE_OFFSETS.RECOVERY_RECIPIENT);

  writeU64LE(out, BYTE_OFFSETS.MAX_FEE, opening.rules.maxFee);
  writeU64LE(out, BYTE_OFFSETS.MIN_RETAINED, opening.rules.minRetained);
  writeU64LE(out, BYTE_OFFSETS.MAX_PAYOUT, opening.rules.maxPayout);
  out[BYTE_OFFSETS.MODES] = opening.rules.modes;

  return bytesToHex(out);
}

/** Convert a `custom_program` JSON definition (from `pruv build`) into a DecodedOpening. */
export function openingFromDefinition(input: CustomProgramDefinition | Record<string, unknown>): DecodedOpening {
  const def = ('definition' in input && typeof input.definition === 'object' && input.definition !== null
    ? input.definition
    : input) as Record<string, unknown>;

  const toU64 = (v: unknown, label: string): bigint => {
    if (typeof v === 'string') return parseCanonicalU64(v);
    if (typeof v === 'number' && Number.isSafeInteger(v) && v >= 0) return BigInt(v);
    throw new Error(`Invalid u64 field ${label}: ${JSON.stringify(v)}`);
  };

  const rawProgram = Array.isArray(def.program) ? def.program : [];
  if (rawProgram.length > PROGRAM_STEPS) {
    throw new Error(`Program exceeds ${PROGRAM_STEPS} slots`);
  }
  const program: Instruction[] = [];
  for (let i = 0; i < PROGRAM_STEPS; i++) {
    const raw = rawProgram[i] as Record<string, unknown> | undefined;
    if (!raw) {
      program.push({ ...NOOP_INSTRUCTION, predicate: { ...NOOP_INSTRUCTION.predicate } });
      continue;
    }
    const pred = (raw.predicate ?? { source: 'always', inverted: false }) as {
      source: Instruction['predicate']['source'];
      inverted: boolean;
    };
    program.push({
      opcode: raw.opcode as Instruction['opcode'],
      destination: raw.destination as Instruction['destination'],
      left: raw.left as Instruction['left'],
      right: raw.right as Instruction['right'],
      predicate: { source: pred.source, inverted: Boolean(pred.inverted) },
      immediate: toU64(raw.immediate ?? '0', `program[${i}].immediate`),
    });
  }

  const rawState = Array.isArray(def.state) ? def.state : ['0', '0'];
  const state: [bigint, bigint] = [
    toU64(rawState[0] ?? '0', 'state[0]'),
    toU64(rawState[1] ?? '0', 'state[1]'),
  ];

  const rules = buildRules({
    maxFee: toU64(def.max_fee_micronoid, 'max_fee_micronoid'),
    minRetained: toU64(def.min_retained_micronoid, 'min_retained_micronoid'),
    maxPayout: toU64(def.max_payout_micronoid, 'max_payout_micronoid'),
    claimCanContinue: Boolean(def.claim_can_continue),
    claimCanClose: Boolean(def.claim_can_close),
    recoveryCanContinue: Boolean(def.recovery_can_continue),
    recoveryCanClose: Boolean(def.recovery_can_close),
    unrestrictedPayoutRecipient: Boolean(def.unrestricted_payout_recipient),
  });

  const claimAuthority = String(def.claim_authority);
  const recoveryAuthority = String(def.recovery_authority);
  const claimRecipient = String(def.claim_recipient);
  const recoveryRecipient = String(def.recovery_recipient);
  // Validate addresses eagerly
  decodeAddress(claimAuthority);
  decodeAddress(recoveryAuthority);
  decodeAddress(claimRecipient);
  decodeAddress(recoveryRecipient);

  return {
    magic: OPENING_MAGIC,
    abiVersion: ABI_VERSION,
    program,
    state,
    claimAuthority,
    recoveryAuthority,
    deadline: toU64(def.deadline_height, 'deadline_height'),
    claimRecipient,
    recoveryRecipient,
    rules,
    activeInstructionCount: countActiveInstructions(program),
  };
}

/** Convert a DecodedOpening into lossless canonical JSON `custom_program` definition. */
export function definitionFromOpening(opening: DecodedOpening): CustomProgramDefinition {
  const active = countActiveInstructions(opening.program);
  return {
    kind: 'custom_program',
    definition: {
      state: [formatCanonicalU64(opening.state[0]), formatCanonicalU64(opening.state[1])],
      program: opening.program.slice(0, active).map((inst) => ({
        opcode: inst.opcode,
        destination: inst.destination,
        left: inst.left,
        right: inst.right,
        predicate: { source: inst.predicate.source, inverted: inst.predicate.inverted },
        immediate: formatCanonicalU64(inst.immediate),
      })),
      claim_authority: opening.claimAuthority,
      recovery_authority: opening.recoveryAuthority,
      claim_recipient: opening.claimRecipient,
      recovery_recipient: opening.recoveryRecipient,
      deadline_height: formatCanonicalU64(opening.deadline),
      max_fee_micronoid: formatCanonicalU64(opening.rules.maxFee),
      max_payout_micronoid: formatCanonicalU64(opening.rules.maxPayout),
      min_retained_micronoid: formatCanonicalU64(opening.rules.minRetained),
      claim_can_continue: opening.rules.claimCanContinue,
      claim_can_close: opening.rules.claimCanClose,
      recovery_can_continue: opening.rules.recoveryCanContinue,
      recovery_can_close: opening.rules.recoveryCanClose,
      unrestricted_payout_recipient: opening.rules.unrestrictedPayoutRecipient,
    },
  };
}

function shortAddr(addr: string): string {
  return addr.length > 18 ? `${addr.slice(0, 10)}…${addr.slice(-6)}` : addr;
}

function describeActions(canContinue: boolean, canClose: boolean): string {
  if (canContinue && canClose) return 'continue (bounded call) or close the contract';
  if (canContinue) return 'make continuing calls only (cannot close)';
  if (canClose) return 'close the contract only (single withdrawal)';
  return 'perform NO calls (branch completely locked)';
}

/** Generate human-readable plain-English live rights summary for a decoded NOIDOBJ3 opening. */
export function summarizeLiveRights(opening: DecodedOpening): PlainEnglishSummary {
  const { rules, deadline, activeInstructionCount } = opening;
  const deadlineLabel = formatGroupedU64(deadline);

  const claimSummary = `Before height ${deadlineLabel}, claim authority (${shortAddr(opening.claimAuthority)}) may ${describeActions(rules.claimCanContinue, rules.claimCanClose)}.`;
  const recoverySummary = `At or after height ${deadlineLabel}, recovery authority (${shortAddr(opening.recoveryAuthority)}) may ${describeActions(rules.recoveryCanContinue, rules.recoveryCanClose)}.`;

  const capsSummary = `Per-call caps: fee ≤ ${formatGroupedU64(rules.maxFee)} μNOID (${formatMicroNoidAsNoid(rules.maxFee)} NOID), max continuing payout ≤ ${formatGroupedU64(rules.maxPayout)} μNOID (${formatMicroNoidAsNoid(rules.maxPayout)} NOID), min continuing reserve ≥ ${formatGroupedU64(rules.minRetained)} μNOID (${formatMicroNoidAsNoid(rules.minRetained)} NOID).`;

  const recipientSummary = rules.unrestrictedPayoutRecipient
    ? `Continuing payout recipient is unrestricted (ANY_PAYOUT_RECIPIENT bit set). Closing pays ${shortAddr(opening.claimRecipient)} before deadline or ${shortAddr(opening.recoveryRecipient)} at/after deadline.`
    : `Continuing payouts are locked to ${shortAddr(opening.claimRecipient)} (before deadline) or ${shortAddr(opening.recoveryRecipient)} (at/after deadline).`;

  const programNote =
    activeInstructionCount === 0
      ? 'No active program instructions (all 16 slots are canonical keep) — spending is governed purely by policy caps and deadline.'
      : `Executes ${activeInstructionCount}/16 native ABI 3 instruction${activeInstructionCount === 1 ? '' : 's'} with initial state [${formatGroupedU64(opening.state[0])}, ${formatGroupedU64(opening.state[1])}].`;

  let headline = 'Custom ABI 3 Contract';
  if (
    activeInstructionCount === 0 &&
    !rules.claimCanContinue &&
    !rules.claimCanClose &&
    !rules.recoveryCanContinue &&
    rules.recoveryCanClose
  ) {
    headline = `Timelocked Vault until height ${deadlineLabel}`;
  } else if (
    activeInstructionCount === 0 &&
    !rules.claimCanContinue &&
    rules.claimCanClose &&
    !rules.recoveryCanContinue &&
    rules.recoveryCanClose
  ) {
    headline = `Refundable Payment (expires at height ${deadlineLabel})`;
  } else if (rules.claimCanContinue && !rules.claimCanClose && rules.recoveryCanClose) {
    headline =
      activeInstructionCount === 0
        ? `Bounded Allowance Wallet (recovery at height ${deadlineLabel})`
        : `Stateful Spending Contract (${activeInstructionCount} ops, recovery at ${deadlineLabel})`;
  }

  return {
    headline,
    bullets: [claimSummary, recoverySummary, capsSummary, recipientSummary, programNote],
    claimSummary,
    recoverySummary,
    capsSummary,
    recipientSummary,
  };
}
