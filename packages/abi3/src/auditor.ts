import type { CallContext, DecodedOpening } from './types.js';
import { U64_MAX } from './u64.js';
import { executeABI3 } from './vm.js';

export type AuditStatus = 'PASS' | 'WARN' | 'FAIL';

export interface AuditFinding {
  id: string;
  category:
    | 'Deadline Boundary'
    | 'Fee Ceiling'
    | 'Arithmetic Extremes'
    | 'Recovery Reachability'
    | 'Terminal Close Semantics';
  title: string;
  status: AuditStatus;
  summary: string;
  detail: string;
  debugContext?: CallContext;
}

export interface SecurityAuditReport {
  overall: AuditStatus;
  passed: number;
  warned: number;
  failed: number;
  findings: AuditFinding[];
}

function safeInputAmount(opening: DecodedOpening, payout: bigint, fee: bigint): bigint {
  const base = opening.rules.minRetained + opening.state[0] + payout + fee + 1_000_000n;
  return base > U64_MAX ? U64_MAX : base;
}

/**
 * Runs a deterministic Parano1d ABI 3 security & boundary audit suite
 * against any compiled opening.
 */
export function runSecurityAudit(opening: DecodedOpening): SecurityAuditReport {
  const findings: AuditFinding[] = [];
  const d = opening.deadline;
  const maxFee = opening.rules.maxFee;
  const maxPayout = opening.rules.maxPayout;
  const canClaimContinue = opening.rules.claimCanContinue;
  const canClaimClose = opening.rules.claimCanClose;
  const canRecoveryContinue = opening.rules.recoveryCanContinue;
  const canRecoveryClose = opening.rules.recoveryCanClose;

  // 1. Deadline Boundary: deadline - 1, deadline, deadline + 1
  if (d > 0n) {
    const claimH = d - 1n;
    const claimTerminal = !canClaimContinue && canClaimClose;
    const claimFee = maxFee > 0n ? (maxFee > 10_000n ? 10_000n : maxFee) : 0n;
    const claimCtx: CallContext = {
      height: claimH,
      inputAmount: safeInputAmount(opening, 0n, claimFee),
      payout: 0n,
      fee: claimFee,
      authorityRole: 'claim',
      terminal: claimTerminal,
    };
    const claimTrace = executeABI3(opening, claimCtx);
    const claimPermitted = canClaimContinue || canClaimClose;
    const claimOk = claimPermitted ? claimTrace.preflight.beforeDeadline : !claimTrace.valid;
    findings.push({
      id: 'deadline-minus-1',
      category: 'Deadline Boundary',
      title: 'Height deadline - 1 selects claim branch',
      status: claimOk ? 'PASS' : 'FAIL',
      summary: claimTrace.preflight.beforeDeadline
        ? `At height ${claimH}, before_deadline == true (claim branch active).`
        : `Unexpected branch at height ${claimH}.`,
      detail: claimTrace.valid
        ? 'Claim authority call accepted cleanly before deadline.'
        : (claimTrace.failureReason ?? 'Claim authority rejected.'),
      debugContext: claimCtx,
    });
  }

  for (const offset of [0n, 1n]) {
    const h = d + offset <= U64_MAX ? d + offset : U64_MAX;
    const recTerminal = canRecoveryClose || !canRecoveryContinue;
    const recFee = maxFee > 0n ? (maxFee > 10_000n ? 10_000n : maxFee) : 0n;
    const recCtx: CallContext = {
      height: h,
      inputAmount: safeInputAmount(opening, 0n, recFee),
      payout: 0n,
      fee: recFee,
      authorityRole: 'recovery',
      terminal: recTerminal,
    };
    const recTrace = executeABI3(opening, recCtx);
    const claimHijackCtx: CallContext = { ...recCtx, authorityRole: 'claim' };
    const claimHijackTrace = executeABI3(opening, claimHijackCtx);
    const sameKey = opening.claimAuthority === opening.recoveryAuthority;
    const expiredBlocked = sameKey || !claimHijackTrace.valid;

    findings.push({
      id: offset === 0n ? 'deadline-exact' : 'deadline-plus-1',
      category: 'Deadline Boundary',
      title:
        offset === 0n
          ? 'Height == deadline switches to recovery branch'
          : 'Height deadline + 1 stays on recovery branch',
      status: !recTrace.preflight.beforeDeadline && expiredBlocked ? 'PASS' : 'FAIL',
      summary: !recTrace.preflight.beforeDeadline
        ? `At height ${h}, before_deadline == false (recovery active${sameKey ? ', shared authority key' : ', claim blocked'}).`
        : `Claim branch unexpectedly stayed active at height ${h}.`,
      detail: expiredBlocked
        ? (recTrace.valid ? 'Recovery call executes on schedule.' : `Recovery preflight/VM note: ${recTrace.failureReason ?? 'rejected'}`)
        : 'Claim authority was able to act at or after deadline.',
      debugContext: !expiredBlocked ? claimHijackCtx : recCtx,
    });
  }

  // 2. Fee Ceiling & Lockout Check
  const feeTestHeight = canClaimContinue || canClaimClose ? (d > 0n ? d - 1n : 0n) : d;
  const feeTestRole = feeTestHeight < d ? 'claim' : 'recovery';
  const feeTestTerminal =
    feeTestHeight < d ? !canClaimContinue && canClaimClose : canRecoveryClose || !canRecoveryContinue;

  const exactFeeCtx: CallContext = {
    height: feeTestHeight,
    inputAmount: safeInputAmount(opening, 0n, maxFee),
    payout: 0n,
    fee: maxFee,
    authorityRole: feeTestRole,
    terminal: feeTestTerminal,
  };
  const exactFeeTrace = executeABI3(opening, exactFeeCtx);
  findings.push({
    id: 'fee-at-max',
    category: 'Fee Ceiling',
    title: 'fee == max_fee_micronoid allowed by preflight',
    status: exactFeeTrace.preflight.code !== 'FEE_LIMIT' ? 'PASS' : 'FAIL',
    summary:
      exactFeeTrace.preflight.code !== 'FEE_LIMIT'
        ? `Preflight permits fee == ${maxFee} μNOID.`
        : `Preflight unexpectedly rejected fee == max_fee (${maxFee}).`,
    detail: exactFeeTrace.preflight.message,
    debugContext: exactFeeCtx,
  });

  if (maxFee < U64_MAX) {
    const overFeeCtx: CallContext = {
      height: feeTestHeight,
      inputAmount: safeInputAmount(opening, 0n, maxFee + 1n),
      payout: 0n,
      fee: maxFee + 1n,
      authorityRole: feeTestRole,
      terminal: feeTestTerminal,
    };
    const overFeeTrace = executeABI3(opening, overFeeCtx);
    findings.push({
      id: 'fee-over-max',
      category: 'Fee Ceiling',
      title: 'fee == max_fee_micronoid + 1 rejected',
      status: !overFeeTrace.valid && overFeeTrace.preflight.code === 'FEE_LIMIT' ? 'PASS' : 'FAIL',
      summary:
        overFeeTrace.preflight.code === 'FEE_LIMIT'
          ? `Correctly rejected fee ${maxFee + 1n} μNOID with FEE_LIMIT.`
          : `Expected FEE_LIMIT, got ${overFeeTrace.preflight.code}.`,
      detail: overFeeTrace.preflight.message,
      debugContext: overFeeCtx,
    });
  }

  const lowBalanceInput = maxFee > 0n ? maxFee : 1n;
  const lowBalanceCtx: CallContext = {
    height: d,
    inputAmount: lowBalanceInput,
    payout: 0n,
    fee: maxFee > 0n ? maxFee : 0n,
    authorityRole: 'recovery',
    terminal: true,
  };
  const lowBalanceTrace = executeABI3(opening, lowBalanceCtx);
  findings.push({
    id: 'fee-low-balance-lockout',
    category: 'Fee Ceiling',
    title: 'Low-balance instance (input_amount <= max_fee) lockout check',
    status: lowBalanceTrace.valid ? 'PASS' : 'WARN',
    summary: lowBalanceTrace.valid
      ? 'Low-balance close succeeded cleanly.'
      : `Instance with balance ${lowBalanceInput} μNOID (<= max_fee) cannot close with max_fee (a lower fee or top-up is required).`,
    detail: lowBalanceTrace.failureReason ?? 'OK',
    debugContext: lowBalanceCtx,
  });

  // 3. Arithmetic Extremes: payout = 0, max_payout, max_payout + 1, u64::MAX overflow probe
  if (canClaimContinue || canRecoveryContinue) {
    const contHeight = canClaimContinue ? (d > 0n ? d - 1n : 0n) : d;
    const contRole = contHeight < d ? 'claim' : 'recovery';
    const contFee = maxFee > 10_000n ? 10_000n : maxFee;

    const zeroPayCtx: CallContext = {
      height: contHeight,
      inputAmount: safeInputAmount(opening, 0n, contFee),
      payout: 0n,
      fee: contFee,
      authorityRole: contRole,
      terminal: false,
    };
    const zeroPayTrace = executeABI3(opening, zeroPayCtx);
    findings.push({
      id: 'arith-payout-zero',
      category: 'Arithmetic Extremes',
      title: 'payout == 0 continuing call safety',
      status: zeroPayTrace.preflight.ok ? 'PASS' : 'WARN',
      summary: zeroPayTrace.valid
        ? 'Continuing call with payout = 0 passed cleanly.'
        : `payout = 0 rejected: ${zeroPayTrace.failureReason ?? zeroPayTrace.preflight.code}.`,
      detail: zeroPayTrace.preflight.message,
      debugContext: zeroPayCtx,
    });

    const maxPayCtx: CallContext = {
      height: contHeight,
      inputAmount: safeInputAmount(opening, maxPayout, contFee),
      payout: maxPayout,
      fee: contFee,
      authorityRole: contRole,
      terminal: false,
    };
    const maxPayTrace = executeABI3(opening, maxPayCtx);
    findings.push({
      id: 'arith-payout-max',
      category: 'Arithmetic Extremes',
      title: 'payout == max_payout_micronoid allowed by preflight',
      status: maxPayTrace.preflight.code !== 'PAYOUT_LIMIT' ? 'PASS' : 'FAIL',
      summary:
        maxPayTrace.preflight.code !== 'PAYOUT_LIMIT'
          ? `Preflight permits payout == ${maxPayout} μNOID.`
          : `Preflight rejected payout == max_payout (${maxPayout}).`,
      detail: maxPayTrace.failureReason ?? maxPayTrace.preflight.message,
      debugContext: maxPayCtx,
    });

    if (maxPayout < U64_MAX) {
      const overPayCtx: CallContext = {
        height: contHeight,
        inputAmount: safeInputAmount(opening, maxPayout + 1n, contFee),
        payout: maxPayout + 1n,
        fee: contFee,
        authorityRole: contRole,
        terminal: false,
      };
      const overPayTrace = executeABI3(opening, overPayCtx);
      findings.push({
        id: 'arith-payout-over-max',
        category: 'Arithmetic Extremes',
        title: 'payout == max_payout_micronoid + 1 rejected',
        status: !overPayTrace.valid && overPayTrace.preflight.code === 'PAYOUT_LIMIT' ? 'PASS' : 'FAIL',
        summary:
          overPayTrace.preflight.code === 'PAYOUT_LIMIT'
            ? `Correctly rejected payout ${maxPayout + 1n} μNOID with PAYOUT_LIMIT.`
            : `Expected PAYOUT_LIMIT, got ${overPayTrace.preflight.code}.`,
        detail: overPayTrace.preflight.message,
        debugContext: overPayCtx,
      });
    }

    const overflowCtx: CallContext = {
      height: contHeight,
      inputAmount: U64_MAX,
      payout: maxPayout,
      fee: maxFee,
      authorityRole: contRole,
      terminal: false,
    };
    const overflowTrace = executeABI3(opening, overflowCtx);
    const overflowedInVm = overflowTrace.failureReason?.includes('Overflow') ?? false;
    findings.push({
      id: 'arith-u64-max-probe',
      category: 'Arithmetic Extremes',
      title: 'u64::MAX input overflow probe',
      status: overflowedInVm ? 'WARN' : 'PASS',
      summary: overflowedInVm
        ? `VM halted with arithmetic overflow at slot ${overflowTrace.failedSlot} when input_amount == u64::MAX.`
        : 'Program completed without checked u64 overflow at input_amount == u64::MAX.',
      detail: overflowTrace.failureReason ?? 'No overflow triggered under u64::MAX balance.',
      debugContext: overflowCtx,
    });
  }

  // 4. Recovery Reachability (fund-lock trap check)
  const recoveryCtx: CallContext = {
    height: d,
    inputAmount: safeInputAmount(opening, 0n, maxFee > 10_000n ? 10_000n : maxFee),
    payout: 0n,
    fee: maxFee > 10_000n ? 10_000n : maxFee,
    authorityRole: 'recovery',
    terminal: true,
  };
  const recoveryTrace = executeABI3(opening, recoveryCtx);

  if (!canRecoveryClose && !canClaimClose) {
    findings.push({
      id: 'recovery-reachability',
      category: 'Recovery Reachability',
      title: 'Fund-lock trap: neither branch can close',
      status: 'FAIL',
      summary: 'Both claim_can_close and recovery_can_close are false — object can never be permanently closed.',
      detail: 'Enable recovery_can_close (recommended) or claim_can_close so funds cannot become permanently trapped.',
      debugContext: recoveryCtx,
    });
  } else if (!canRecoveryClose && canClaimClose) {
    findings.push({
      id: 'recovery-reachability',
      category: 'Recovery Reachability',
      title: 'Recovery cannot close after deadline',
      status: 'WARN',
      summary: 'claim_can_close is enabled, but recovery_can_close is false — funds cannot be closed after deadline.',
      detail: 'If claim authority key is lost before deadline, remaining balance is permanently uncloseable.',
      debugContext: recoveryCtx,
    });
  } else {
    findings.push({
      id: 'recovery-reachability',
      category: 'Recovery Reachability',
      title: 'Recovery close is reachable at height >= deadline',
      status: recoveryTrace.valid ? 'PASS' : 'FAIL',
      summary: recoveryTrace.valid
        ? `Recovery authority can cleanly close and sweep funds at height ${d}.`
        : `Recovery close is permitted by policy but rejected by VM: ${recoveryTrace.failureReason ?? 'unknown'}.`,
      detail: recoveryTrace.failureReason ?? recoveryTrace.preflight.message,
      debugContext: recoveryCtx,
    });
  }

  // 5. Terminal Close Semantics (payout == 0, retained == input_amount - fee)
  const termFee = maxFee > 10_000n ? 10_000n : maxFee;
  const termInput = safeInputAmount(opening, 0n, termFee);
  const termHeight = canRecoveryClose ? d : d > 0n ? d - 1n : 0n;
  const termRole = termHeight < d ? 'claim' : 'recovery';
  const termCtx: CallContext = {
    height: termHeight,
    inputAmount: termInput,
    payout: 123_456n, // Intentionally non-zero to verify physical convention forces payout=0 on terminal close
    fee: termFee,
    authorityRole: termRole,
    terminal: true,
  };
  const termTrace = executeABI3(opening, termCtx);
  const expectedRetained = termInput - termFee;
  const conventionsOk =
    termTrace.preflight.effectivePayout === 0n &&
    !termTrace.preflight.hasPayout &&
    termTrace.preflight.retained === expectedRetained;
  const closeEnabled = canRecoveryClose || canClaimClose;

  findings.push({
    id: 'terminal-close-semantics',
    category: 'Terminal Close Semantics',
    title: 'Terminal close enforces payout = 0 and retained = input_amount - fee',
    status: conventionsOk && (!closeEnabled || termTrace.valid) ? 'PASS' : 'FAIL',
    summary: conventionsOk
      ? closeEnabled && termTrace.valid
        ? `Output 1 absent (payout = 0), Output 0 pays ${expectedRetained} μNOID cleanly.`
        : closeEnabled
          ? `VM rejected terminal close: ${termTrace.failureReason ?? 'unknown'}.`
          : 'Terminal close convention holds, though policy disables closing.'
      : 'Terminal close output convention mismatch.',
    detail: termTrace.failureReason ?? termTrace.preflight.message,
    debugContext: termCtx,
  });

  const passed = findings.filter((f) => f.status === 'PASS').length;
  const warned = findings.filter((f) => f.status === 'WARN').length;
  const failed = findings.filter((f) => f.status === 'FAIL').length;
  const overall: AuditStatus = failed > 0 ? 'FAIL' : warned > 0 ? 'WARN' : 'PASS';

  return { overall, passed, warned, failed, findings };
}
