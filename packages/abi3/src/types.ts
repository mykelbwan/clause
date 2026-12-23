export const ABI_VERSION = 3;
export const OPENING_MAGIC = 'NOIDOBJ3';
export const OPENING_MAGIC_HEX = '4e4f49444f424a33';
export const OPENING_BYTES = 699;
export const OPENING_HEX_CHARS = OPENING_BYTES * 2;
export const PROGRAM_STEPS = 16;
export const INSTRUCTION_BITS = 20;

export const OPCODE_NAMES = [
  'keep',
  'move',
  'add',
  'subtract',
  'min',
  'max',
  'less_than',
  'equal',
  'assert_equal',
  'assert_less_or_equal',
] as const;

export type OpcodeName = (typeof OPCODE_NAMES)[number];

export const OPCODE_ID: Record<OpcodeName, number> = {
  keep: 0,
  move: 1,
  add: 2,
  subtract: 3,
  min: 4,
  max: 5,
  less_than: 6,
  equal: 7,
  assert_equal: 8,
  assert_less_or_equal: 9,
};

export const REGISTER_NAMES = ['state0', 'state1', 'scratch0', 'scratch1'] as const;
export type RegisterName = (typeof REGISTER_NAMES)[number];

export const REGISTER_ID: Record<RegisterName, number> = {
  state0: 0,
  state1: 1,
  scratch0: 2,
  scratch1: 3,
};

export const OPERAND_NAMES = [
  'state0',
  'state1',
  'scratch0',
  'scratch1',
  'immediate',
  'height',
  'fee',
  'payout',
  'retained',
  'input_amount',
  'before_deadline',
  'terminal',
  'has_payout',
  'zero',
  'one',
  'after_deadline',
  'payout_owner0',
  'payout_owner1',
  'payout_owner2',
  'payout_owner3',
  'input_creation_id',
  'input_slot',
  'retained_slot',
  'payout_slot',
] as const;

export type OperandName = (typeof OPERAND_NAMES)[number];

export const OPERAND_ID: Record<OperandName, number> = Object.fromEntries(
  OPERAND_NAMES.map((name, i) => [name, i]),
) as Record<OperandName, number>;

export const PREDICATE_SOURCE_NAMES = [
  'always',
  'before_deadline',
  'terminal',
  'has_payout',
  'scratch0',
  'scratch1',
] as const;

export type PredicateSourceName = (typeof PREDICATE_SOURCE_NAMES)[number];

export const PREDICATE_SOURCE_ID: Record<PredicateSourceName, number> = {
  always: 0,
  before_deadline: 1,
  terminal: 2,
  has_payout: 3,
  scratch0: 4,
  scratch1: 5,
};

export const MODE_BITS = {
  CLAIM_CONTINUE: 1,
  CLAIM_CLOSE: 2,
  RECOVERY_CONTINUE: 4,
  RECOVERY_CLOSE: 8,
  ANY_PAYOUT_RECIPIENT: 16,
  VALID_MODES: 31,
} as const;

export interface Predicate {
  source: PredicateSourceName;
  inverted: boolean;
}

export interface Instruction {
  opcode: OpcodeName;
  destination: RegisterName;
  left: OperandName;
  right: OperandName;
  predicate: Predicate;
  immediate: bigint;
}

/** Same shape as Instruction but with canonical decimal string immediate for JSON serialization. */
export interface JsonInstruction {
  opcode: OpcodeName;
  destination: RegisterName;
  left: OperandName;
  right: OperandName;
  predicate: Predicate;
  immediate: string;
}

export type InstructionJson = JsonInstruction;

export interface ObjectRules {
  maxFee: bigint;
  minRetained: bigint;
  maxPayout: bigint;
  modes: number;
  claimCanContinue: boolean;
  claimCanClose: boolean;
  recoveryCanContinue: boolean;
  recoveryCanClose: boolean;
  unrestrictedPayoutRecipient: boolean;
}

export interface DecodedOpening {
  magic: string;
  abiVersion: number;
  program: Instruction[]; // Always length 16
  state: [bigint, bigint];
  claimAuthority: string; // canonical o1… bech32m
  recoveryAuthority: string; // canonical o1… bech32m
  deadline: bigint;
  claimRecipient: string; // canonical o1… bech32m
  recoveryRecipient: string; // canonical o1… bech32m
  rules: ObjectRules;
  activeInstructionCount: number;
}

export interface PlainEnglishSummary {
  headline: string;
  bullets: string[];
  claimSummary: string;
  recoverySummary: string;
  capsSummary: string;
  recipientSummary: string;
}

export type AuthorityRole = 'claim' | 'recovery' | 'attacker';

export interface CallContext {
  height: bigint;
  inputAmount: bigint;
  payout: bigint;
  fee: bigint;
  authorityRole: AuthorityRole;
  terminal: boolean;
  /** Optional explicit payout recipient (defaults to branch recipient when omitted). */
  payoutRecipient?: string;
  inputCreationId?: bigint;
  inputSlot?: number;
  retainedSlot?: number;
  payoutSlot?: number;
}

export type StepStatus = 'PASS' | 'SKIPPED' | 'REJECTED' | 'HALTED';

export interface RegisterSnapshot {
  state0: bigint;
  state1: bigint;
  scratch0: bigint;
  scratch1: bigint;
}

export interface ExecutionStep {
  slot: number;
  instruction: Instruction;
  predicateValue: bigint;
  predicateActive: boolean;
  status: StepStatus;
  reason: string;
  beforeRegs: RegisterSnapshot;
  afterRegs: RegisterSnapshot;
  mutated: RegisterName | null;
}

export interface PolicyPreflight {
  ok: boolean;
  code:
    | 'OK'
    | 'INVALID_OPENING'
    | 'POLICY_BRANCH_DENIED'
    | 'UNAUTHORIZED'
    | 'FEE_LIMIT'
    | 'BALANCE_UNDERFLOW'
    | 'ZERO_RETAINED'
    | 'RESERVE_LIMIT'
    | 'PAYOUT_LIMIT'
    | 'RECIPIENT_MISMATCH';
  message: string;
  branch: 'claim' | 'recovery';
  beforeDeadline: boolean;
  retained: bigint;
  effectivePayout: bigint;
  hasPayout: boolean;
  expectedAuthority: string;
  expectedRecipient: string;
}

export interface ExecutionTrace {
  valid: boolean;
  preflight: PolicyPreflight;
  steps: ExecutionStep[];
  finalState: [bigint, bigint];
  initialState: [bigint, bigint];
  failedSlot: number | null;
  failureReason: string | null;
}

export type ScenarioId = 'valid' | 'underflow' | 'expired' | 'fee_breach' | 'terminal_close';

export interface TemplateParamDef {
  name: string;
  label: string;
  type: 'u64' | 'bool' | 'address';
  unit?: 'μNOID' | 'block' | 'flag' | 'address';
  description?: string;
}

export interface ContractTemplate {
  id: string;
  kind:
    | 'period_budget_wallet'
    | 'timelocked_vault'
    | 'refundable_payment'
    | 'allowance_wallet'
    | 'recurring_payment'
    | 'tranche_vesting';
  filename: string;
  name: string;
  shortLabel: string;
  description: string;
  source: string;
  /** Source with an intentionally broken invariant for the Inject Bug toggle. */
  buggySource: string;
  paramDefs: TemplateParamDef[];
  defaultParams: Record<string, string | boolean>;
  /** 1-indexed source line -> compiled ABI 3 instruction slot indices for Godbolt linking. */
  lineToSlots: Record<number, number[]>;
  /** Precompiled opening matching defaultParams for zero-API Local Simulator Mode. */
  defaultOpening: DecodedOpening;
  /** Precomputed default Z3 invariant explanation for offline display. */
  invariantNote: string;
  /** Default scenarios for Tab 2 Attack Lab. */
  scenarios: Record<ScenarioId, { label: string; description: string; context: CallContext }>;
}

/** Canonical JSON shape emitted by `custom_program` definition (with lossless decimal strings). */
export interface CustomProgramDefinition {
  kind: 'custom_program';
  definition: {
    state: [string, string];
    program: JsonInstruction[];
    claim_authority: string;
    recovery_authority: string;
    claim_recipient: string;
    recovery_recipient: string;
    deadline_height: string;
    max_fee_micronoid: string;
    max_payout_micronoid: string;
    min_retained_micronoid: string;
    claim_can_continue: boolean;
    claim_can_close: boolean;
    recovery_can_continue: boolean;
    recovery_can_close: boolean;
    unrestricted_payout_recipient: boolean;
  };
}

export const NOOP_INSTRUCTION: Instruction = {
  opcode: 'keep',
  destination: 'state0',
  left: 'state0',
  right: 'state0',
  predicate: { source: 'always', inverted: false },
  immediate: 0n,
};
