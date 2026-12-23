import type { AuthorityRole, DecodedOpening, ExecutionTrace } from './types.js';
import { checkedAdd } from './u64.js';
import { executeABI3 } from './vm.js';

export type LifecycleStepKind = 'fund' | 'call';

export interface LifecycleStepInput {
  id: string;
  label: string;
  kind: LifecycleStepKind;
  height: bigint;
  /** Amount added for `fund` steps (μNOID). Ignored for `call` steps. */
  amount?: bigint;
  /** Output 1 payout for `call` steps (μNOID). */
  payout?: bigint;
  /** Fee for `call` steps (μNOID). */
  fee?: bigint;
  authorityRole?: AuthorityRole;
  terminal?: boolean;
  payoutRecipient?: string;
}

export type LifecycleStepStatus = 'PASS' | 'FAILED' | 'SKIPPED';

export interface LifecycleStepResult {
  index: number;
  input: LifecycleStepInput;
  status: LifecycleStepStatus;
  beforeBalance: bigint;
  afterBalance: bigint;
  beforeState: [bigint, bigint];
  afterState: [bigint, bigint];
  closed: boolean;
  reason: string;
  trace: ExecutionTrace | null;
}

export interface LifecycleSimulationResult {
  ok: boolean;
  failedStepIndex: number | null;
  finalBalance: bigint;
  finalState: [bigint, bigint];
  closed: boolean;
  steps: LifecycleStepResult[];
}

/**
 * Deterministically executes an ordered lifecycle chain against an ABI 3 opening.
 * Each `fund` step adds balance (checked u64), and each `call` step feeds the live
 * `state0`, `state1`, and `balance` into `executeABI3`, propagating the resulting
 * `finalState` and `retained` balance into the next step.
 */
export function simulateLifecycle(
  opening: DecodedOpening,
  steps: LifecycleStepInput[],
  options: { initialBalance?: bigint } = {},
): LifecycleSimulationResult {
  let balance = options.initialBalance ?? 0n;
  let state: [bigint, bigint] = [opening.state[0], opening.state[1]];
  let closed = false;
  let failedStepIndex: number | null = null;
  const results: LifecycleStepResult[] = [];

  for (let i = 0; i < steps.length; i++) {
    const input = steps[i]!;
    const beforeBalance = balance;
    const beforeState: [bigint, bigint] = [state[0], state[1]];

    if (failedStepIndex !== null) {
      results.push({
        index: i,
        input,
        status: 'SKIPPED',
        beforeBalance,
        afterBalance: beforeBalance,
        beforeState,
        afterState: beforeState,
        closed,
        reason: `Skipped — chain halted at step #${failedStepIndex + 1} (${results[failedStepIndex]?.input.label ?? 'unknown'}).`,
        trace: null,
      });
      continue;
    }

    if (closed) {
      failedStepIndex = i;
      results.push({
        index: i,
        input,
        status: 'FAILED',
        beforeBalance,
        afterBalance: beforeBalance,
        beforeState,
        afterState: beforeState,
        closed: true,
        reason: 'Object is already permanently closed — no successor UTXO exists to spend or fund.',
        trace: null,
      });
      continue;
    }

    if (input.kind === 'fund') {
      const addAmount = input.amount ?? 0n;
      const next = checkedAdd(balance, addAmount);
      if (next === null) {
        failedStepIndex = i;
        results.push({
          index: i,
          input,
          status: 'FAILED',
          beforeBalance,
          afterBalance: beforeBalance,
          beforeState,
          afterState: beforeState,
          closed: false,
          reason: `u64 overflow while funding ${addAmount} μNOID onto ${balance} μNOID.`,
          trace: null,
        });
        continue;
      }
      balance = next;
      results.push({
        index: i,
        input,
        status: 'PASS',
        beforeBalance,
        afterBalance: balance,
        beforeState,
        afterState: beforeState,
        closed: false,
        reason: `Funded +${addAmount} μNOID at height ${input.height} (balance: ${balance} μNOID).`,
        trace: null,
      });
      continue;
    }

    const stepOpening: DecodedOpening = {
      ...opening,
      state: [state[0], state[1]],
    };
    const trace = executeABI3(stepOpening, {
      height: input.height,
      inputAmount: balance,
      payout: input.payout ?? 0n,
      fee: input.fee ?? 0n,
      authorityRole: input.authorityRole ?? (input.height < opening.deadline ? 'claim' : 'recovery'),
      terminal: Boolean(input.terminal),
      payoutRecipient: input.payoutRecipient,
    });

    if (!trace.valid) {
      failedStepIndex = i;
      results.push({
        index: i,
        input,
        status: 'FAILED',
        beforeBalance,
        afterBalance: beforeBalance,
        beforeState,
        afterState: beforeState,
        closed: false,
        reason: trace.failureReason ?? 'Call rejected.',
        trace,
      });
      continue;
    }

    if (input.terminal) {
      closed = true;
      balance = 0n;
      state = [trace.finalState[0], trace.finalState[1]];
      results.push({
        index: i,
        input,
        status: 'PASS',
        beforeBalance,
        afterBalance: 0n,
        beforeState,
        afterState: [state[0], state[1]],
        closed: true,
        reason: `Terminal close succeeded — paid ${trace.preflight.retained} μNOID to ${trace.preflight.branch} closing recipient (fee: ${input.fee ?? 0n}).`,
        trace,
      });
      continue;
    }

    balance = trace.preflight.retained;
    state = [trace.finalState[0], trace.finalState[1]];
    results.push({
      index: i,
      input,
      status: 'PASS',
      beforeBalance,
      afterBalance: balance,
      beforeState,
      afterState: [state[0], state[1]],
      closed: false,
      reason: `Continued on ${trace.preflight.branch} branch — payout ${trace.preflight.effectivePayout} μNOID, fee ${input.fee ?? 0n}, retained ${balance} μNOID.`,
      trace,
    });
  }

  return {
    ok: failedStepIndex === null,
    failedStepIndex,
    finalBalance: balance,
    finalState: state,
    closed,
    steps: results,
  };
}

/**
 * Generates a sensible 4-step default lifecycle for any ABI 3 opening:
 * Fund → Claim 1 → Claim 2 → Recovery Close (or Claim Close if recovery close is disabled).
 */
export function buildDefaultLifecycle(opening: DecodedOpening): LifecycleStepInput[] {
  const claimHeight1 = opening.deadline > 10_000n ? opening.deadline - 10_000n : 1n;
  const claimHeight2 = opening.deadline > 5_000n ? opening.deadline - 5_000n : claimHeight1 + 1n;
  const recoveryHeight = opening.deadline;
  const basePayout =
    opening.rules.maxPayout > 0n
      ? opening.rules.maxPayout / 2n > 0n
        ? opening.rules.maxPayout / 2n
        : opening.rules.maxPayout
      : 1_000_000n;
  const safeFee =
    opening.rules.maxFee >= 100_000n
      ? 100_000n
      : opening.rules.maxFee > 0n
        ? opening.rules.maxFee
        : 0n;
  const initialFund =
    opening.state[0] > 0n
      ? opening.state[0] + safeFee * 4n + basePayout * 2n
      : opening.rules.minRetained + basePayout * 3n + safeFee * 4n;

  if (opening.rules.claimCanContinue) {
    const closeRole: AuthorityRole = opening.rules.recoveryCanClose ? 'recovery' : 'claim';
    const closeHeight = opening.rules.recoveryCanClose ? recoveryHeight : claimHeight2 + 1n;
    const closeAllowed = opening.rules.recoveryCanClose || opening.rules.claimCanClose;
    return [
      {
        id: 'step-fund',
        label: 'Fund Instance',
        kind: 'fund',
        height: claimHeight1 > 5_000n ? claimHeight1 - 5_000n : 1n,
        amount: initialFund,
      },
      {
        id: 'step-claim-1',
        label: 'Claim 1',
        kind: 'call',
        height: claimHeight1,
        payout: basePayout,
        fee: safeFee,
        authorityRole: 'claim',
        terminal: false,
      },
      {
        id: 'step-claim-2',
        label: 'Claim 2',
        kind: 'call',
        height: claimHeight2,
        payout: basePayout,
        fee: safeFee,
        authorityRole: 'claim',
        terminal: false,
      },
      {
        id: 'step-close',
        label: closeRole === 'recovery' ? 'Recovery Close' : 'Claim Close',
        kind: 'call',
        height: closeHeight,
        payout: 0n,
        fee: safeFee,
        authorityRole: closeRole,
        terminal: closeAllowed,
      },
    ];
  }

  return [
    {
      id: 'step-fund',
      label: 'Fund Instance',
      kind: 'fund',
      height: claimHeight1 > 5_000n ? claimHeight1 - 5_000n : 1n,
      amount: initialFund,
    },
    {
      id: 'step-close',
      label: opening.rules.recoveryCanClose ? 'Recovery Close' : 'Claim Close',
      kind: 'call',
      height: opening.rules.recoveryCanClose ? recoveryHeight : claimHeight1,
      payout: 0n,
      fee: safeFee,
      authorityRole: opening.rules.recoveryCanClose ? 'recovery' : 'claim',
      terminal: true,
    },
  ];
}
