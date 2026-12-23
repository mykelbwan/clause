import { addressFromSeedByte } from './bech32m.js';
import { buildRules, countActiveInstructions } from './codec.js';
import {
  ABI_VERSION,
  NOOP_INSTRUCTION,
  OPENING_MAGIC,
  PROGRAM_STEPS,
  type ContractTemplate,
  type DecodedOpening,
  type Instruction,
  type OpcodeName,
  type OperandName,
  type PredicateSourceName,
  type RegisterName,
} from './types.js';

export const SAMPLE_ADDRESSES = {
  spending: addressFromSeedByte(11),
  recovery: addressFromSeedByte(22),
  recipient: addressFromSeedByte(33),
  beneficiary: addressFromSeedByte(44),
  payer: addressFromSeedByte(55),
  payee: addressFromSeedByte(66),
  owner: addressFromSeedByte(77),
} as const;

function makeInst(
  opcode: OpcodeName,
  destination: RegisterName,
  left: OperandName,
  right: OperandName,
  immediate = 0n,
  source: PredicateSourceName = 'always',
  inverted = false,
): Instruction {
  return {
    opcode,
    destination,
    left,
    right,
    predicate: { source, inverted },
    immediate,
  };
}

function padProgram(active: Instruction[]): Instruction[] {
  const out = active.slice(0, PROGRAM_STEPS);
  while (out.length < PROGRAM_STEPS) {
    out.push({ ...NOOP_INSTRUCTION, predicate: { ...NOOP_INSTRUCTION.predicate } });
  }
  return out;
}

function makeOpening(opts: {
  instructions: Instruction[];
  state: [bigint, bigint];
  claimAuthority: string;
  recoveryAuthority: string;
  claimRecipient: string;
  recoveryRecipient: string;
  deadline: bigint;
  maxFee: bigint;
  minRetained: bigint;
  maxPayout: bigint;
  claimCanContinue: boolean;
  claimCanClose: boolean;
  recoveryCanContinue: boolean;
  recoveryCanClose: boolean;
  unrestrictedPayoutRecipient: boolean;
}): DecodedOpening {
  const program = padProgram(opts.instructions);
  return {
    magic: OPENING_MAGIC,
    abiVersion: ABI_VERSION,
    program,
    state: opts.state,
    claimAuthority: opts.claimAuthority,
    recoveryAuthority: opts.recoveryAuthority,
    deadline: opts.deadline,
    claimRecipient: opts.claimRecipient,
    recoveryRecipient: opts.recoveryRecipient,
    rules: buildRules({
      maxFee: opts.maxFee,
      minRetained: opts.minRetained,
      maxPayout: opts.maxPayout,
      claimCanContinue: opts.claimCanContinue,
      claimCanClose: opts.claimCanClose,
      recoveryCanContinue: opts.recoveryCanContinue,
      recoveryCanClose: opts.recoveryCanClose,
      unrestrictedPayoutRecipient: opts.unrestrictedPayoutRecipient,
    }),
    activeInstructionCount: countActiveInstructions(program),
  };
}

// 1. Period Budget Wallet (authentic noid_pruv/examples/budget.pruv)
const budgetSource = `contract SpendingBudget {
    param spending_key: address;
    param recovery_key: address;
    param recipient: address;
    param recover_at: u64;
    param budget: u64;
    param max_fee: u64;
    param max_payment: u64;

    state remaining: u64 = budget;
    state calls: u64 = 0;

    policy {
        claim_authority = spending_key;
        recovery_authority = recovery_key;
        claim_recipient = recipient;
        recovery_recipient = recovery_key;
        deadline_height = recover_at;
        max_fee_micronoid = max_fee;
        max_payout_micronoid = max_payment;
        min_retained_micronoid = 0;
        claim_can_continue = true;
        claim_can_close = false;
        recovery_can_continue = false;
        recovery_can_close = true;
        unrestricted_payout_recipient = false;
    }

    call {
        when !terminal {
            remaining -= payout + fee;
            calls += 1;
        }
    }

    ensures remaining <= old(remaining);
    ensures calls >= old(calls);
}`;

const budgetBuggySource = budgetSource.replace(
  'remaining -= payout + fee;',
  'remaining += payout + fee;',
);

// 2. Timelocked Vault
const vaultSource = `contract TimelockedVault {
    param owner: address;
    param unlock_height: u64;
    param max_fee: u64;

    policy {
        claim_authority = owner;
        recovery_authority = owner;
        claim_recipient = owner;
        recovery_recipient = owner;
        deadline_height = unlock_height;
        max_fee_micronoid = max_fee;
        max_payout_micronoid = 0;
        min_retained_micronoid = 0;
        claim_can_continue = false;
        claim_can_close = false;
        recovery_can_continue = false;
        recovery_can_close = true;
        unrestricted_payout_recipient = false;
    }

    call {
        require after_deadline;
        require terminal;
    }

    ensures height >= unlock_height;
}`;

const vaultBuggySource = vaultSource.replace(
  'ensures height >= unlock_height;',
  'ensures height < unlock_height;',
);

// 3. Refundable Payment (Escrow)
const refundableSource = `contract RefundablePayment {
    param payer: address;
    param payee: address;
    param expiry_height: u64;
    param max_fee: u64;

    policy {
        claim_authority = payee;
        recovery_authority = payer;
        claim_recipient = payee;
        recovery_recipient = payer;
        deadline_height = expiry_height;
        max_fee_micronoid = max_fee;
        max_payout_micronoid = 0;
        min_retained_micronoid = 0;
        claim_can_continue = false;
        claim_can_close = true;
        recovery_can_continue = false;
        recovery_can_close = true;
        unrestricted_payout_recipient = false;
    }

    call {
        require terminal;
        require fee <= max_fee;
    }

    ensures fee <= max_fee;
}`;

const refundableBuggySource = refundableSource.replace(
  'require fee <= max_fee;',
  'require fee <= max_fee + 1;',
);

// 4. Allowance Wallet
const allowanceSource = `contract AllowanceWallet {
    param spending_key: address;
    param recovery_key: address;
    param recover_at: u64;
    param max_fee: u64;
    param max_payout: u64;
    param min_retained: u64;

    state spent: u64 = 0;
    state calls: u64 = 0;

    policy {
        claim_authority = spending_key;
        recovery_authority = recovery_key;
        claim_recipient = spending_key;
        recovery_recipient = recovery_key;
        deadline_height = recover_at;
        max_fee_micronoid = max_fee;
        max_payout_micronoid = max_payout;
        min_retained_micronoid = min_retained;
        claim_can_continue = true;
        claim_can_close = false;
        recovery_can_continue = false;
        recovery_can_close = true;
        unrestricted_payout_recipient = true;
    }

    call {
        when !terminal {
            spent += payout;
            calls += 1;
        }
    }

    ensures spent >= old(spent);
    ensures calls >= old(calls);
}`;

const allowanceBuggySource = allowanceSource.replace(
  'ensures spent >= old(spent);',
  'ensures spent < old(spent);',
);

// 5. Recurring Payment
const recurringSource = `contract RecurringPayment {
    param payer: address;
    param payee: address;
    param first_due_height: u64;
    param period_blocks: u64;
    param payment: u64;
    param recover_at: u64;
    param max_fee: u64;

    state paid_count: u64 = 0;
    state next_due: u64 = first_due_height;

    policy {
        claim_authority = payee;
        recovery_authority = payer;
        claim_recipient = payee;
        recovery_recipient = payer;
        deadline_height = recover_at;
        max_fee_micronoid = max_fee;
        max_payout_micronoid = payment;
        min_retained_micronoid = max_fee;
        claim_can_continue = true;
        claim_can_close = false;
        recovery_can_continue = false;
        recovery_can_close = true;
        unrestricted_payout_recipient = false;
    }

    call {
        when before_deadline {
            require next_due <= height;
            require payout == payment;
            paid_count += 1;
            next_due = height + period_blocks;
        }
    }

    ensures paid_count >= old(paid_count);
}`;

const recurringBuggySource = recurringSource.replace(
  'paid_count += 1;',
  'paid_count = 0;',
);

// 6. Tranche Vesting
const vestingSource = `contract TrancheVesting {
    param beneficiary: address;
    param first_unlock_height: u64;
    param period_blocks: u64;
    param tranche_amount: u64;
    param mature_at: u64;
    param max_fee: u64;

    state vested: u64 = 0;
    state next_unlock: u64 = first_unlock_height;

    policy {
        claim_authority = beneficiary;
        recovery_authority = beneficiary;
        claim_recipient = beneficiary;
        recovery_recipient = beneficiary;
        deadline_height = mature_at;
        max_fee_micronoid = max_fee;
        max_payout_micronoid = tranche_amount;
        min_retained_micronoid = max_fee;
        claim_can_continue = true;
        claim_can_close = false;
        recovery_can_continue = false;
        recovery_can_close = true;
        unrestricted_payout_recipient = false;
    }

    call {
        when before_deadline {
            require next_unlock <= height;
            require payout == tranche_amount;
            vested += payout;
            next_unlock += period_blocks;
        }
    }

    ensures vested >= old(vested);
    ensures next_unlock >= old(next_unlock);
}`;

const vestingBuggySource = vestingSource.replace(
  'next_unlock += period_blocks;',
  'next_unlock -= period_blocks;',
);

export const TEMPLATES: ContractTemplate[] = [
  {
    id: 'budget',
    kind: 'period_budget_wallet',
    filename: 'budget.pruv',
    name: 'Spending Budget',
    shortLabel: 'Period Budget',
    description: 'Decrements a committed u64 budget by payout + fee on every non-terminal call and counts calls.',
    source: budgetSource,
    buggySource: budgetBuggySource,
    paramDefs: [
      { name: 'spending_key', label: 'Spending Key', type: 'address', unit: 'address' },
      { name: 'recovery_key', label: 'Recovery Key', type: 'address', unit: 'address' },
      { name: 'recipient', label: 'Recipient', type: 'address', unit: 'address' },
      { name: 'recover_at', label: 'Recover At', type: 'u64', unit: 'block' },
      { name: 'budget', label: 'Budget', type: 'u64', unit: 'μNOID' },
      { name: 'max_fee', label: 'Max Fee', type: 'u64', unit: 'μNOID' },
      { name: 'max_payment', label: 'Max Payment', type: 'u64', unit: 'μNOID' },
    ],
    defaultParams: {
      spending_key: SAMPLE_ADDRESSES.spending,
      recovery_key: SAMPLE_ADDRESSES.recovery,
      recipient: SAMPLE_ADDRESSES.recipient,
      recover_at: '450000',
      budget: '50000000',
      max_fee: '1000000',
      max_payment: '10000000',
    },
    lineToSlots: {
      31: [0, 1],
      32: [2],
    },
    defaultOpening: makeOpening({
      instructions: [
        makeInst('add', 'scratch0', 'payout', 'fee', 0n, 'terminal', true),
        makeInst('subtract', 'state0', 'state0', 'scratch0', 0n, 'terminal', true),
        makeInst('add', 'state1', 'state1', 'one', 0n, 'terminal', true),
      ],
      state: [50_000_000n, 0n],
      claimAuthority: SAMPLE_ADDRESSES.spending,
      recoveryAuthority: SAMPLE_ADDRESSES.recovery,
      claimRecipient: SAMPLE_ADDRESSES.recipient,
      recoveryRecipient: SAMPLE_ADDRESSES.recovery,
      deadline: 450_000n,
      maxFee: 1_000_000n,
      minRetained: 0n,
      maxPayout: 10_000_000n,
      claimCanContinue: true,
      claimCanClose: false,
      recoveryCanContinue: false,
      recoveryCanClose: true,
      unrestrictedPayoutRecipient: false,
    }),
    invariantNote: 'Proves remaining <= old(remaining) and calls >= old(calls) for every valid ABI 3 execution.',
    scenarios: {
      valid: {
        label: 'Valid Continuing Claim',
        description: 'Spends 5 NOID + 0.1 NOID fee before deadline.',
        context: { height: 420_000n, inputAmount: 60_000_000n, payout: 5_000_000n, fee: 100_000n, authorityRole: 'claim', terminal: false },
      },
      underflow: {
        label: 'Attack: Exceed Budget / Underflow',
        description: 'Payout + fee exceeds remaining state0 (triggers checked u64 underflow at slot 1).',
        context: { height: 420_000n, inputAmount: 60_000_000n, payout: 50_000_000n, fee: 500_000n, authorityRole: 'claim', terminal: false },
      },
      expired: {
        label: 'Attack: Claim After Deadline',
        description: 'Claim authority attempts a call at deadline height 450,000.',
        context: { height: 450_000n, inputAmount: 60_000_000n, payout: 1_000_000n, fee: 100_000n, authorityRole: 'claim', terminal: false },
      },
      fee_breach: {
        label: 'Attack: Fee Ceiling Breach',
        description: 'Fee of 2,000,000 μNOID breaches max_fee_micronoid (1,000,000).',
        context: { height: 420_000n, inputAmount: 60_000_000n, payout: 1_000_000n, fee: 2_000_000n, authorityRole: 'claim', terminal: false },
      },
      terminal_close: {
        label: 'Terminal Close (Output 0 Swap)',
        description: 'Recovery authority closes at height 450,000 — Output 0 pays recovery_recipient.',
        context: { height: 450_000n, inputAmount: 60_000_000n, payout: 0n, fee: 100_000n, authorityRole: 'recovery', terminal: true },
      },
    },
  },
  {
    id: 'timelocked_vault',
    kind: 'timelocked_vault',
    filename: 'timelocked_vault.pruv',
    name: 'Timelocked Vault',
    shortLabel: 'Vault',
    description: 'Locks funds until unlock_height; only closing withdrawal is permitted at or after unlock.',
    source: vaultSource,
    buggySource: vaultBuggySource,
    paramDefs: [
      { name: 'owner', label: 'Owner', type: 'address', unit: 'address' },
      { name: 'unlock_height', label: 'Unlock Height', type: 'u64', unit: 'block' },
      { name: 'max_fee', label: 'Max Fee', type: 'u64', unit: 'μNOID' },
    ],
    defaultParams: {
      owner: SAMPLE_ADDRESSES.owner,
      unlock_height: '500000',
      max_fee: '1000000',
    },
    lineToSlots: {
      23: [0],
      24: [1],
    },
    defaultOpening: makeOpening({
      instructions: [
        makeInst('assert_equal', 'state0', 'after_deadline', 'one'),
        makeInst('assert_equal', 'state0', 'terminal', 'one'),
      ],
      state: [0n, 0n],
      claimAuthority: SAMPLE_ADDRESSES.owner,
      recoveryAuthority: SAMPLE_ADDRESSES.owner,
      claimRecipient: SAMPLE_ADDRESSES.owner,
      recoveryRecipient: SAMPLE_ADDRESSES.owner,
      deadline: 500_000n,
      maxFee: 1_000_000n,
      minRetained: 0n,
      maxPayout: 0n,
      claimCanContinue: false,
      claimCanClose: false,
      recoveryCanContinue: false,
      recoveryCanClose: true,
      unrestrictedPayoutRecipient: false,
    }),
    invariantNote: 'Proves vault cannot be unlocked before height >= unlock_height.',
    scenarios: {
      valid: {
        label: 'Valid Unlock Close',
        description: 'Owner closes vault at unlock height 500,000.',
        context: { height: 500_000n, inputAmount: 100_000_000n, payout: 0n, fee: 100_000n, authorityRole: 'recovery', terminal: true },
      },
      underflow: {
        label: 'Attack: Fee Exceeds Balance',
        description: 'Fee exceeds vault balance.',
        context: { height: 500_000n, inputAmount: 50_000n, payout: 0n, fee: 100_000n, authorityRole: 'recovery', terminal: true },
      },
      expired: {
        label: 'Attack: Early Unlock',
        description: 'Owner attempts close before unlock_height 500,000.',
        context: { height: 499_999n, inputAmount: 100_000_000n, payout: 0n, fee: 100_000n, authorityRole: 'claim', terminal: true },
      },
      fee_breach: {
        label: 'Attack: Fee Ceiling Breach',
        description: 'Fee exceeds max_fee_micronoid.',
        context: { height: 500_000n, inputAmount: 100_000_000n, payout: 0n, fee: 1_500_000n, authorityRole: 'recovery', terminal: true },
      },
      terminal_close: {
        label: 'Terminal Close (Output 0 Swap)',
        description: 'Withdraws full vault balance minus fee to owner.',
        context: { height: 505_000n, inputAmount: 100_000_000n, payout: 0n, fee: 200_000n, authorityRole: 'recovery', terminal: true },
      },
    },
  },
  {
    id: 'refundable_payment',
    kind: 'refundable_payment',
    filename: 'refundable_payment.pruv',
    name: 'Refundable Payment',
    shortLabel: 'Escrow',
    description: 'Payee collects before expiry_height; payer reclaims full balance at or after expiry.',
    source: refundableSource,
    buggySource: refundableBuggySource,
    paramDefs: [
      { name: 'payer', label: 'Payer', type: 'address', unit: 'address' },
      { name: 'payee', label: 'Payee', type: 'address', unit: 'address' },
      { name: 'expiry_height', label: 'Expiry Height', type: 'u64', unit: 'block' },
      { name: 'max_fee', label: 'Max Fee', type: 'u64', unit: 'μNOID' },
    ],
    defaultParams: {
      payer: SAMPLE_ADDRESSES.payer,
      payee: SAMPLE_ADDRESSES.payee,
      expiry_height: '460000',
      max_fee: '1000000',
    },
    lineToSlots: {
      24: [0],
      25: [1],
    },
    defaultOpening: makeOpening({
      instructions: [
        makeInst('assert_equal', 'state0', 'terminal', 'one'),
        makeInst('assert_less_or_equal', 'state0', 'fee', 'immediate', 1_000_000n),
      ],
      state: [0n, 0n],
      claimAuthority: SAMPLE_ADDRESSES.payee,
      recoveryAuthority: SAMPLE_ADDRESSES.payer,
      claimRecipient: SAMPLE_ADDRESSES.payee,
      recoveryRecipient: SAMPLE_ADDRESSES.payer,
      deadline: 460_000n,
      maxFee: 1_000_000n,
      minRetained: 0n,
      maxPayout: 0n,
      claimCanContinue: false,
      claimCanClose: true,
      recoveryCanContinue: false,
      recoveryCanClose: true,
      unrestrictedPayoutRecipient: false,
    }),
    invariantNote: 'Proves every successful execution obeys fee <= max_fee.',
    scenarios: {
      valid: {
        label: 'Valid Payee Claim',
        description: 'Payee closes escrow before expiry_height.',
        context: { height: 455_000n, inputAmount: 25_000_000n, payout: 0n, fee: 100_000n, authorityRole: 'claim', terminal: true },
      },
      underflow: {
        label: 'Attack: Non-Terminal Drain',
        description: 'Payee attempts continuing call (blocked by policy & assert).',
        context: { height: 455_000n, inputAmount: 25_000_000n, payout: 5_000_000n, fee: 100_000n, authorityRole: 'claim', terminal: false },
      },
      expired: {
        label: 'Attack: Payee After Expiry',
        description: 'Payee tries to claim at height 460,000.',
        context: { height: 460_000n, inputAmount: 25_000_000n, payout: 0n, fee: 100_000n, authorityRole: 'claim', terminal: true },
      },
      fee_breach: {
        label: 'Attack: Fee Ceiling Breach',
        description: 'Fee of 1,500,000 μNOID exceeds cap.',
        context: { height: 455_000n, inputAmount: 25_000_000n, payout: 0n, fee: 1_500_000n, authorityRole: 'claim', terminal: true },
      },
      terminal_close: {
        label: 'Terminal Close (Payer Refund)',
        description: 'Payer reclaims escrow balance at expiry height 460,000.',
        context: { height: 460_000n, inputAmount: 25_000_000n, payout: 0n, fee: 100_000n, authorityRole: 'recovery', terminal: true },
      },
    },
  },
  {
    id: 'allowance_wallet',
    kind: 'allowance_wallet',
    filename: 'allowance_wallet.pruv',
    name: 'Allowance Wallet',
    shortLabel: 'Allowance',
    description: 'Bounded per-call payouts with unrestricted recipient and reserve floor until recovery.',
    source: allowanceSource,
    buggySource: allowanceBuggySource,
    paramDefs: [
      { name: 'spending_key', label: 'Spending Key', type: 'address', unit: 'address' },
      { name: 'recovery_key', label: 'Recovery Key', type: 'address', unit: 'address' },
      { name: 'recover_at', label: 'Recover At', type: 'u64', unit: 'block' },
      { name: 'max_fee', label: 'Max Fee', type: 'u64', unit: 'μNOID' },
      { name: 'max_payout', label: 'Max Payout', type: 'u64', unit: 'μNOID' },
      { name: 'min_retained', label: 'Min Reserve', type: 'u64', unit: 'μNOID' },
    ],
    defaultParams: {
      spending_key: SAMPLE_ADDRESSES.spending,
      recovery_key: SAMPLE_ADDRESSES.recovery,
      recover_at: '480000',
      max_fee: '1000000',
      max_payout: '5000000',
      min_retained: '1000000',
    },
    lineToSlots: {
      30: [0],
      31: [1],
    },
    defaultOpening: makeOpening({
      instructions: [
        makeInst('add', 'state0', 'state0', 'payout', 0n, 'terminal', true),
        makeInst('add', 'state1', 'state1', 'one', 0n, 'terminal', true),
      ],
      state: [0n, 0n],
      claimAuthority: SAMPLE_ADDRESSES.spending,
      recoveryAuthority: SAMPLE_ADDRESSES.recovery,
      claimRecipient: SAMPLE_ADDRESSES.spending,
      recoveryRecipient: SAMPLE_ADDRESSES.recovery,
      deadline: 480_000n,
      maxFee: 1_000_000n,
      minRetained: 1_000_000n,
      maxPayout: 5_000_000n,
      claimCanContinue: true,
      claimCanClose: false,
      recoveryCanContinue: false,
      recoveryCanClose: true,
      unrestrictedPayoutRecipient: true,
    }),
    invariantNote: 'Proves cumulative spent and call counter are monotonically non-decreasing.',
    scenarios: {
      valid: {
        label: 'Valid Allowance Payout',
        description: 'Pays 3 NOID while keeping >= 1 NOID reserve.',
        context: { height: 420_000n, inputAmount: 20_000_000n, payout: 3_000_000n, fee: 100_000n, authorityRole: 'claim', terminal: false },
      },
      underflow: {
        label: 'Attack: Exceed Max Payout',
        description: 'Requests 8 NOID (> 5 NOID per-call ceiling).',
        context: { height: 420_000n, inputAmount: 20_000_000n, payout: 8_000_000n, fee: 100_000n, authorityRole: 'claim', terminal: false },
      },
      expired: {
        label: 'Attack: Claim After Deadline',
        description: 'Spending key calls at height 480,000.',
        context: { height: 480_000n, inputAmount: 20_000_000n, payout: 1_000_000n, fee: 100_000n, authorityRole: 'claim', terminal: false },
      },
      fee_breach: {
        label: 'Attack: Fee Ceiling Breach',
        description: 'Fee breaches 1 NOID cap.',
        context: { height: 420_000n, inputAmount: 20_000_000n, payout: 1_000_000n, fee: 1_200_000n, authorityRole: 'claim', terminal: false },
      },
      terminal_close: {
        label: 'Terminal Close (Recovery)',
        description: 'Recovery closes remaining funds at deadline 480,000.',
        context: { height: 480_000n, inputAmount: 20_000_000n, payout: 0n, fee: 100_000n, authorityRole: 'recovery', terminal: true },
      },
    },
  },
  {
    id: 'recurring_payment',
    kind: 'recurring_payment',
    filename: 'recurring_payment.pruv',
    name: 'Recurring Payment',
    shortLabel: 'Recurring',
    description: 'Payee collects a fixed payment once per period; next due height advances from inclusion height.',
    source: recurringSource,
    buggySource: recurringBuggySource,
    paramDefs: [
      { name: 'payer', label: 'Payer', type: 'address', unit: 'address' },
      { name: 'payee', label: 'Payee', type: 'address', unit: 'address' },
      { name: 'first_due_height', label: 'First Due Height', type: 'u64', unit: 'block' },
      { name: 'period_blocks', label: 'Period (Blocks)', type: 'u64', unit: 'block' },
      { name: 'payment', label: 'Payment', type: 'u64', unit: 'μNOID' },
      { name: 'recover_at', label: 'Recover At', type: 'u64', unit: 'block' },
      { name: 'max_fee', label: 'Max Fee', type: 'u64', unit: 'μNOID' },
    ],
    defaultParams: {
      payer: SAMPLE_ADDRESSES.payer,
      payee: SAMPLE_ADDRESSES.payee,
      first_due_height: '410000',
      period_blocks: '1440',
      payment: '2000000',
      recover_at: '500000',
      max_fee: '1000000',
    },
    lineToSlots: {
      31: [0],
      32: [1],
      33: [2],
      34: [3],
    },
    defaultOpening: makeOpening({
      instructions: [
        makeInst('assert_less_or_equal', 'state0', 'state1', 'height', 0n, 'before_deadline'),
        makeInst('assert_equal', 'state0', 'payout', 'immediate', 2_000_000n, 'before_deadline'),
        makeInst('add', 'state0', 'state0', 'one', 0n, 'before_deadline'),
        makeInst('add', 'state1', 'height', 'immediate', 1_440n, 'before_deadline'),
      ],
      state: [0n, 410_000n],
      claimAuthority: SAMPLE_ADDRESSES.payee,
      recoveryAuthority: SAMPLE_ADDRESSES.payer,
      claimRecipient: SAMPLE_ADDRESSES.payee,
      recoveryRecipient: SAMPLE_ADDRESSES.payer,
      deadline: 500_000n,
      maxFee: 1_000_000n,
      minRetained: 1_000_000n,
      maxPayout: 2_000_000n,
      claimCanContinue: true,
      claimCanClose: false,
      recoveryCanContinue: false,
      recoveryCanClose: true,
      unrestrictedPayoutRecipient: false,
    }),
    invariantNote: 'Proves paid_count never decreases across valid transitions.',
    scenarios: {
      valid: {
        label: 'Valid Recurring Pull',
        description: 'Payee pulls exact 2 NOID payment at due height 410,000.',
        context: { height: 410_000n, inputAmount: 30_000_000n, payout: 2_000_000n, fee: 100_000n, authorityRole: 'claim', terminal: false },
      },
      underflow: {
        label: 'Attack: Early Pull Before Due',
        description: 'Height 409,999 < next_due (410,000) fails assertion at slot 0.',
        context: { height: 409_999n, inputAmount: 30_000_000n, payout: 2_000_000n, fee: 100_000n, authorityRole: 'claim', terminal: false },
      },
      expired: {
        label: 'Attack: Claim After Recover Height',
        description: 'Payee tries to pull at height 500,000.',
        context: { height: 500_000n, inputAmount: 30_000_000n, payout: 2_000_000n, fee: 100_000n, authorityRole: 'claim', terminal: false },
      },
      fee_breach: {
        label: 'Attack: Fee Ceiling Breach',
        description: 'Fee breaches 1 NOID cap.',
        context: { height: 410_000n, inputAmount: 30_000_000n, payout: 2_000_000n, fee: 1_500_000n, authorityRole: 'claim', terminal: false },
      },
      terminal_close: {
        label: 'Terminal Close (Payer Recovery)',
        description: 'Payer closes contract at height 500,000.',
        context: { height: 500_000n, inputAmount: 30_000_000n, payout: 0n, fee: 100_000n, authorityRole: 'recovery', terminal: true },
      },
    },
  },
  {
    id: 'tranche_vesting',
    kind: 'tranche_vesting',
    filename: 'tranche_vesting.pruv',
    name: 'Tranche Vesting',
    shortLabel: 'Vesting',
    description: 'Releases discrete fixed tranches on an anchored block schedule; missed tranches stay claimable.',
    source: vestingSource,
    buggySource: vestingBuggySource,
    paramDefs: [
      { name: 'beneficiary', label: 'Beneficiary', type: 'address', unit: 'address' },
      { name: 'first_unlock_height', label: 'First Unlock', type: 'u64', unit: 'block' },
      { name: 'period_blocks', label: 'Period (Blocks)', type: 'u64', unit: 'block' },
      { name: 'tranche_amount', label: 'Tranche Amount', type: 'u64', unit: 'μNOID' },
      { name: 'mature_at', label: 'Mature At', type: 'u64', unit: 'block' },
      { name: 'max_fee', label: 'Max Fee', type: 'u64', unit: 'μNOID' },
    ],
    defaultParams: {
      beneficiary: SAMPLE_ADDRESSES.beneficiary,
      first_unlock_height: '410000',
      period_blocks: '1440',
      tranche_amount: '4000000',
      mature_at: '520000',
      max_fee: '1000000',
    },
    lineToSlots: {
      30: [0],
      31: [1],
      32: [2],
      33: [3],
    },
    defaultOpening: makeOpening({
      instructions: [
        makeInst('assert_less_or_equal', 'state0', 'state1', 'height', 0n, 'before_deadline'),
        makeInst('assert_equal', 'state0', 'payout', 'immediate', 4_000_000n, 'before_deadline'),
        makeInst('add', 'state0', 'state0', 'payout', 0n, 'before_deadline'),
        makeInst('add', 'state1', 'state1', 'immediate', 1_440n, 'before_deadline'),
      ],
      state: [0n, 410_000n],
      claimAuthority: SAMPLE_ADDRESSES.beneficiary,
      recoveryAuthority: SAMPLE_ADDRESSES.beneficiary,
      claimRecipient: SAMPLE_ADDRESSES.beneficiary,
      recoveryRecipient: SAMPLE_ADDRESSES.beneficiary,
      deadline: 520_000n,
      maxFee: 1_000_000n,
      minRetained: 1_000_000n,
      maxPayout: 4_000_000n,
      claimCanContinue: true,
      claimCanClose: false,
      recoveryCanContinue: false,
      recoveryCanClose: true,
      unrestrictedPayoutRecipient: false,
    }),
    invariantNote: 'Proves vested amount and next_unlock height are monotonically non-decreasing.',
    scenarios: {
      valid: {
        label: 'Valid Tranche Claim',
        description: 'Beneficiary unlocks 4 NOID tranche at height 410,000.',
        context: { height: 410_000n, inputAmount: 40_000_000n, payout: 4_000_000n, fee: 100_000n, authorityRole: 'claim', terminal: false },
      },
      underflow: {
        label: 'Attack: Wrong Tranche Amount',
        description: 'Requests 3 NOID instead of exact tranche 4 NOID (slot 1 assert fails).',
        context: { height: 410_000n, inputAmount: 40_000_000n, payout: 3_000_000n, fee: 100_000n, authorityRole: 'claim', terminal: false },
      },
      expired: {
        label: 'Attack: Unlock Before Schedule',
        description: 'Attempts unlock at height 405,000 (< 410,000).',
        context: { height: 405_000n, inputAmount: 40_000_000n, payout: 4_000_000n, fee: 100_000n, authorityRole: 'claim', terminal: false },
      },
      fee_breach: {
        label: 'Attack: Fee Ceiling Breach',
        description: 'Fee breaches 1 NOID cap.',
        context: { height: 410_000n, inputAmount: 40_000_000n, payout: 4_000_000n, fee: 1_500_000n, authorityRole: 'claim', terminal: false },
      },
      terminal_close: {
        label: 'Terminal Close (Matured)',
        description: 'Beneficiary withdraws full remaining balance at maturity height 520,000.',
        context: { height: 520_000n, inputAmount: 40_000_000n, payout: 0n, fee: 100_000n, authorityRole: 'recovery', terminal: true },
      },
    },
  },
];

export function getTemplateById(id: string): ContractTemplate {
  return TEMPLATES.find((t) => t.id === id) ?? TEMPLATES[0];
}
