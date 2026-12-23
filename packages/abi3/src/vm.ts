import { decodeAddress } from './bech32m.js';
import {
  MODE_BITS,
  PROGRAM_STEPS,
  type CallContext,
  type DecodedOpening,
  type ExecutionStep,
  type ExecutionTrace,
  type OperandName,
  type PolicyPreflight,
  type RegisterName,
  type RegisterSnapshot,
} from './types.js';
import { U32_MAX, U64_MAX, checkedAdd, checkedSub, readU64LE } from './u64.js';

function snapshot(regs: [bigint, bigint, bigint, bigint]): RegisterSnapshot {
  return {
    state0: regs[0],
    state1: regs[1],
    scratch0: regs[2],
    scratch1: regs[3],
  };
}

function regIndex(name: RegisterName): number {
  switch (name) {
    case 'state0':
      return 0;
    case 'state1':
      return 1;
    case 'scratch0':
      return 2;
    case 'scratch1':
      return 3;
  }
}

function payoutOwnerWords(addr: string | undefined): [bigint, bigint, bigint, bigint] {
  if (!addr) return [0n, 0n, 0n, 0n];
  try {
    const bytes = decodeAddress(addr);
    return [
      readU64LE(bytes, 0),
      readU64LE(bytes, 8),
      readU64LE(bytes, 16),
      readU64LE(bytes, 24),
    ];
  } catch {
    return [0n, 0n, 0n, 0n];
  }
}

function resolveOperand(
  name: OperandName,
  regs: [bigint, bigint, bigint, bigint],
  immediate: bigint,
  ctx: {
    height: bigint;
    fee: bigint;
    payout: bigint;
    retained: bigint;
    inputAmount: bigint;
    beforeDeadline: boolean;
    terminal: boolean;
    hasPayout: boolean;
    payoutOwner: [bigint, bigint, bigint, bigint];
    inputCreationId: bigint;
    inputSlot: bigint;
    retainedSlot: bigint;
    payoutSlot: bigint;
  },
): bigint {
  switch (name) {
    case 'state0':
      return regs[0];
    case 'state1':
      return regs[1];
    case 'scratch0':
      return regs[2];
    case 'scratch1':
      return regs[3];
    case 'immediate':
      return immediate;
    case 'height':
      return ctx.height;
    case 'fee':
      return ctx.fee;
    case 'payout':
      return ctx.payout;
    case 'retained':
      return ctx.retained;
    case 'input_amount':
      return ctx.inputAmount;
    case 'before_deadline':
      return ctx.beforeDeadline ? 1n : 0n;
    case 'terminal':
      return ctx.terminal ? 1n : 0n;
    case 'has_payout':
      return ctx.hasPayout ? 1n : 0n;
    case 'zero':
      return 0n;
    case 'one':
      return 1n;
    case 'after_deadline':
      return ctx.beforeDeadline ? 0n : 1n;
    case 'payout_owner0':
      return ctx.payoutOwner[0];
    case 'payout_owner1':
      return ctx.payoutOwner[1];
    case 'payout_owner2':
      return ctx.payoutOwner[2];
    case 'payout_owner3':
      return ctx.payoutOwner[3];
    case 'input_creation_id':
      return ctx.inputCreationId;
    case 'input_slot':
      return ctx.inputSlot;
    case 'retained_slot':
      return ctx.retainedSlot;
    case 'payout_slot':
      return ctx.payoutSlot;
  }
}

export function evaluatePreflight(opening: DecodedOpening, call: CallContext): PolicyPreflight {
  const beforeDeadline = call.height < opening.deadline;
  const branch: 'claim' | 'recovery' = beforeDeadline ? 'claim' : 'recovery';
  const expectedAuthority = beforeDeadline ? opening.claimAuthority : opening.recoveryAuthority;
  const expectedRecipient = beforeDeadline ? opening.claimRecipient : opening.recoveryRecipient;
  // Physical output convention: closing call has no Output 1 (payout=0, has_payout=false).
  const effectivePayout = call.terminal ? 0n : call.payout;
  const hasPayout = !call.terminal && effectivePayout > 0n;

  const base = {
    branch,
    beforeDeadline,
    retained: 0n,
    effectivePayout,
    hasPayout,
    expectedAuthority,
    expectedRecipient,
  };

  if (
    call.height < 0n ||
    call.height > U64_MAX ||
    call.inputAmount < 0n ||
    call.inputAmount > U64_MAX ||
    call.payout < 0n ||
    call.payout > U64_MAX ||
    call.fee < 0n ||
    call.fee > U64_MAX
  ) {
    return {
      ...base,
      ok: false,
      code: 'INVALID_OPENING',
      message: 'Call context field out of u64 bounds.',
    };
  }

  // Value conservation: input_amount = retained + effectivePayout + fee
  const afterFee = checkedSub(call.inputAmount, call.fee);
  if (afterFee === null) {
    return {
      ...base,
      ok: false,
      code: 'BALANCE_UNDERFLOW',
      message: `Balance underflow: fee (${call.fee}) exceeds input_amount (${call.inputAmount}).`,
    };
  }
  const retained = checkedSub(afterFee, effectivePayout);
  if (retained === null) {
    return {
      ...base,
      ok: false,
      code: 'BALANCE_UNDERFLOW',
      message: `Balance underflow: payout (${effectivePayout}) + fee (${call.fee}) exceeds input_amount (${call.inputAmount}).`,
    };
  }

  const withRetained = { ...base, retained };

  // Authority check
  const allowedRole = beforeDeadline ? 'claim' : 'recovery';
  const sameKey = opening.claimAuthority === opening.recoveryAuthority;
  const roleAuthorized =
    call.authorityRole === allowedRole || (sameKey && call.authorityRole !== 'attacker');
  if (!roleAuthorized) {
    return {
      ...withRetained,
      ok: false,
      code: 'UNAUTHORIZED',
      message:
        call.authorityRole === 'attacker'
          ? `Unauthorized spender: attacker key cannot satisfy ${branch} authority.`
          : beforeDeadline
            ? `Recovery authority cannot call before deadline height ${opening.deadline} (current: ${call.height}).`
            : `Claim authority expired at deadline height ${opening.deadline} (current: ${call.height}).`,
    };
  }

  // Mode bit permission check (policy.rs::permits)
  const requiredBit = beforeDeadline
    ? call.terminal
      ? MODE_BITS.CLAIM_CLOSE
      : MODE_BITS.CLAIM_CONTINUE
    : call.terminal
      ? MODE_BITS.RECOVERY_CLOSE
      : MODE_BITS.RECOVERY_CONTINUE;
  if ((opening.rules.modes & requiredBit) === 0) {
    const action = call.terminal ? 'closing' : 'continuing';
    return {
      ...withRetained,
      ok: false,
      code: 'POLICY_BRANCH_DENIED',
      message: `Policy rejects ${action} calls on the ${branch} branch (${beforeDeadline ? 'before' : 'at/after'} deadline ${opening.deadline}).`,
    };
  }

  // Fee ceiling applies to ALL calls including terminal close.
  if (call.fee > opening.rules.maxFee) {
    return {
      ...withRetained,
      ok: false,
      code: 'FEE_LIMIT',
      message: `Fee limit exceeded: fee (${call.fee}) > max_fee_micronoid (${opening.rules.maxFee}).`,
    };
  }

  if (!call.terminal) {
    if (retained === 0n) {
      return {
        ...withRetained,
        ok: false,
        code: 'ZERO_RETAINED',
        message: 'Continuing call must leave retained > 0 μNOID in Output 0 (use terminal close to empty).',
      };
    }
    if (retained < opening.rules.minRetained) {
      return {
        ...withRetained,
        ok: false,
        code: 'RESERVE_LIMIT',
        message: `Reserve limit breached: retained (${retained}) < min_retained_micronoid (${opening.rules.minRetained}).`,
      };
    }
    if (effectivePayout > opening.rules.maxPayout) {
      return {
        ...withRetained,
        ok: false,
        code: 'PAYOUT_LIMIT',
        message: `Payout ceiling breached: payout (${effectivePayout}) > max_payout_micronoid (${opening.rules.maxPayout}).`,
      };
    }
    if (
      hasPayout &&
      !opening.rules.unrestrictedPayoutRecipient &&
      call.payoutRecipient &&
      call.payoutRecipient !== expectedRecipient
    ) {
      return {
        ...withRetained,
        ok: false,
        code: 'RECIPIENT_MISMATCH',
        message: `Recipient mismatch: payout must go to ${expectedRecipient} (ANY_PAYOUT_RECIPIENT bit is clear).`,
      };
    }
  } else if (retained === 0n) {
    return {
      ...withRetained,
      ok: false,
      code: 'BALANCE_UNDERFLOW',
      message: `Closing call requires input_amount (${call.inputAmount}) > fee (${call.fee}).`,
    };
  }

  return {
    ...withRetained,
    ok: true,
    code: 'OK',
    message: call.terminal
      ? `Policy preflight OK — ${branch} terminal close (Output 0 pays closing recipient ${retained} μNOID, Output 1 absent).`
      : `Policy preflight OK — ${branch} continuing call (Output 0 successor ${retained} μNOID, Output 1 payout ${effectivePayout} μNOID).`,
  };
}

/**
 * Deterministic 16-instruction ABI 3 VM faithfully matching
 * `noid_tx::experimental_object::integer_program::execute` and `ObjectOpening::check_call`.
 */
export function executeABI3(opening: DecodedOpening, call: CallContext): ExecutionTrace {
  const preflight = evaluatePreflight(opening, call);
  const initialState: [bigint, bigint] = [opening.state[0], opening.state[1]];
  const regs: [bigint, bigint, bigint, bigint] = [opening.state[0], opening.state[1], 0n, 0n];

  const resolvedPayoutAddr = preflight.hasPayout
    ? (call.payoutRecipient ?? preflight.expectedRecipient)
    : undefined;

  const execCtx = {
    height: call.height,
    fee: call.fee,
    payout: preflight.effectivePayout,
    retained: preflight.retained,
    inputAmount: call.inputAmount,
    beforeDeadline: preflight.beforeDeadline,
    terminal: call.terminal,
    hasPayout: preflight.hasPayout,
    payoutOwner: payoutOwnerWords(resolvedPayoutAddr),
    inputCreationId: call.inputCreationId ?? 0n,
    inputSlot: BigInt(call.inputSlot ?? 0) & U32_MAX,
    retainedSlot: BigInt(call.retainedSlot ?? 0) & U32_MAX,
    payoutSlot: BigInt(call.payoutSlot ?? 0) & U32_MAX,
  };

  const steps: ExecutionStep[] = [];
  let halted = false;
  let failedSlot: number | null = null;
  let failureReason: string | null = null;

  for (let slot = 0; slot < PROGRAM_STEPS; slot++) {
    const inst = opening.program[slot];
    const before = snapshot(regs);

    if (halted) {
      steps.push({
        slot,
        instruction: inst,
        predicateValue: 0n,
        predicateActive: false,
        status: 'HALTED',
        reason: `Skipped — execution halted at slot ${failedSlot}.`,
        beforeRegs: before,
        afterRegs: before,
        mutated: null,
      });
      continue;
    }

    // Evaluate predicate source
    let predicateValue: bigint;
    switch (inst.predicate.source) {
      case 'always':
        predicateValue = 1n;
        break;
      case 'before_deadline':
        predicateValue = execCtx.beforeDeadline ? 1n : 0n;
        break;
      case 'terminal':
        predicateValue = execCtx.terminal ? 1n : 0n;
        break;
      case 'has_payout':
        predicateValue = execCtx.hasPayout ? 1n : 0n;
        break;
      case 'scratch0':
        predicateValue = regs[2];
        break;
      case 'scratch1':
        predicateValue = regs[3];
        break;
    }

    if (predicateValue > 1n) {
      halted = true;
      failedSlot = slot;
      failureReason = `NonBooleanPredicate at slot ${slot}: ${inst.predicate.source} = ${predicateValue} (expected 0 or 1).`;
      steps.push({
        slot,
        instruction: inst,
        predicateValue,
        predicateActive: false,
        status: 'REJECTED',
        reason: failureReason,
        beforeRegs: before,
        afterRegs: before,
        mutated: null,
      });
      continue;
    }

    const predicateActive = (predicateValue === 1n) !== inst.predicate.inverted;
    if (!predicateActive) {
      steps.push({
        slot,
        instruction: inst,
        predicateValue,
        predicateActive: false,
        status: 'SKIPPED',
        reason: `Guard inactive (${inst.predicate.inverted ? '!' : ''}${inst.predicate.source} == false).`,
        beforeRegs: before,
        afterRegs: before,
        mutated: null,
      });
      continue;
    }

    const left = resolveOperand(inst.left, regs, inst.immediate, execCtx);
    const right = resolveOperand(inst.right, regs, inst.immediate, execCtx);
    const destIdx = regIndex(inst.destination);
    const prevVal = regs[destIdx];
    let nextVal = prevVal;
    let reason = '';
    let error: string | null = null;

    switch (inst.opcode) {
      case 'keep':
        reason = 'No-op (keep).';
        break;
      case 'move':
        nextVal = left;
        reason = `${inst.destination} = ${left}`;
        break;
      case 'add': {
        const sum = checkedAdd(left, right);
        if (sum === null) {
          error = `Overflow at slot ${slot}: ${left} + ${right} > u64::MAX.`;
        } else {
          nextVal = sum;
          reason = `${inst.destination} = ${left} + ${right} = ${sum}`;
        }
        break;
      }
      case 'subtract': {
        const diff = checkedSub(left, right);
        if (diff === null) {
          error = `Underflow at slot ${slot}: ${left} - ${right} < 0.`;
        } else {
          nextVal = diff;
          reason = `${inst.destination} = ${left} - ${right} = ${diff}`;
        }
        break;
      }
      case 'min':
        nextVal = left < right ? left : right;
        reason = `${inst.destination} = min(${left}, ${right}) = ${nextVal}`;
        break;
      case 'max':
        nextVal = left > right ? left : right;
        reason = `${inst.destination} = max(${left}, ${right}) = ${nextVal}`;
        break;
      case 'less_than':
        nextVal = left < right ? 1n : 0n;
        reason = `${inst.destination} = (${left} < ${right}) = ${nextVal}`;
        break;
      case 'equal':
        nextVal = left === right ? 1n : 0n;
        reason = `${inst.destination} = (${left} == ${right}) = ${nextVal}`;
        break;
      case 'assert_equal':
        if (left !== right) {
          error = `Assertion failed at slot ${slot}: ${left} != ${right}.`;
        } else {
          reason = `assert ${left} == ${right} passed`;
        }
        break;
      case 'assert_less_or_equal':
        if (left > right) {
          error = `Assertion failed at slot ${slot}: ${left} > ${right}.`;
        } else {
          reason = `assert ${left} <= ${right} passed`;
        }
        break;
    }

    if (error !== null) {
      halted = true;
      failedSlot = slot;
      failureReason = error;
      steps.push({
        slot,
        instruction: inst,
        predicateValue,
        predicateActive: true,
        status: 'REJECTED',
        reason: error,
        beforeRegs: before,
        afterRegs: before,
        mutated: null,
      });
      continue;
    }

    regs[destIdx] = nextVal;
    const after = snapshot(regs);
    const mutated: RegisterName | null = nextVal !== prevVal ? inst.destination : null;

    steps.push({
      slot,
      instruction: inst,
      predicateValue,
      predicateActive: true,
      status: 'PASS',
      reason,
      beforeRegs: before,
      afterRegs: after,
      mutated,
    });
  }

  const valid = preflight.ok && failedSlot === null;
  const finalFailure = failedSlot !== null ? failureReason : preflight.ok ? null : preflight.message;

  return {
    valid,
    preflight,
    steps,
    initialState,
    finalState: [regs[0], regs[1]],
    failedSlot,
    failureReason: finalFailure,
  };
}

/** Execute only the 16-instruction integer program without policy preflight (matches `integer_program::execute`). */
export function executeIntegerProgramOnly(
  opening: DecodedOpening,
  ctx: {
    height?: bigint;
    fee?: bigint;
    payout?: bigint;
    retained?: bigint;
    inputAmount?: bigint;
    beforeDeadline?: boolean;
    terminal?: boolean;
    hasPayout?: boolean;
    payoutOwner?: [bigint, bigint, bigint, bigint];
    inputCreationId?: bigint;
    inputSlot?: number;
    retainedSlot?: number;
    payoutSlot?: number;
  },
): { ok: true; state: [bigint, bigint] } | { ok: false; error: string; step: number } {
  const regs: [bigint, bigint, bigint, bigint] = [opening.state[0], opening.state[1], 0n, 0n];
  const fullCtx = {
    height: ctx.height ?? 0n,
    fee: ctx.fee ?? 0n,
    payout: ctx.payout ?? 0n,
    retained: ctx.retained ?? 0n,
    inputAmount: ctx.inputAmount ?? 0n,
    beforeDeadline: ctx.beforeDeadline ?? false,
    terminal: ctx.terminal ?? false,
    hasPayout: ctx.hasPayout ?? false,
    payoutOwner: ctx.payoutOwner ?? ([0n, 0n, 0n, 0n] as [bigint, bigint, bigint, bigint]),
    inputCreationId: ctx.inputCreationId ?? 0n,
    inputSlot: BigInt(ctx.inputSlot ?? 0) & U32_MAX,
    retainedSlot: BigInt(ctx.retainedSlot ?? 0) & U32_MAX,
    payoutSlot: BigInt(ctx.payoutSlot ?? 0) & U32_MAX,
  };

  for (let slot = 0; slot < PROGRAM_STEPS; slot++) {
    const inst = opening.program[slot];
    let predVal: bigint;
    switch (inst.predicate.source) {
      case 'always':
        predVal = 1n;
        break;
      case 'before_deadline':
        predVal = fullCtx.beforeDeadline ? 1n : 0n;
        break;
      case 'terminal':
        predVal = fullCtx.terminal ? 1n : 0n;
        break;
      case 'has_payout':
        predVal = fullCtx.hasPayout ? 1n : 0n;
        break;
      case 'scratch0':
        predVal = regs[2];
        break;
      case 'scratch1':
        predVal = regs[3];
        break;
    }
    if (predVal > 1n) {
      return { ok: false, error: 'NonBooleanPredicate', step: slot };
    }
    if ((predVal === 1n) === inst.predicate.inverted) {
      continue;
    }
    const left = resolveOperand(inst.left, regs, inst.immediate, fullCtx);
    const right = resolveOperand(inst.right, regs, inst.immediate, fullCtx);
    const d = regIndex(inst.destination);
    switch (inst.opcode) {
      case 'keep':
        break;
      case 'move':
        regs[d] = left;
        break;
      case 'add': {
        const v = checkedAdd(left, right);
        if (v === null) return { ok: false, error: 'Overflow', step: slot };
        regs[d] = v;
        break;
      }
      case 'subtract': {
        const v = checkedSub(left, right);
        if (v === null) return { ok: false, error: 'Underflow', step: slot };
        regs[d] = v;
        break;
      }
      case 'min':
        regs[d] = left < right ? left : right;
        break;
      case 'max':
        regs[d] = left > right ? left : right;
        break;
      case 'less_than':
        regs[d] = left < right ? 1n : 0n;
        break;
      case 'equal':
        regs[d] = left === right ? 1n : 0n;
        break;
      case 'assert_equal':
        if (left !== right) return { ok: false, error: 'Assertion', step: slot };
        break;
      case 'assert_less_or_equal':
        if (left > right) return { ok: false, error: 'Assertion', step: slot };
        break;
    }
  }
  return { ok: true, state: [regs[0], regs[1]] };
}
