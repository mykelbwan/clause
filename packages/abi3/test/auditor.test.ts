import { describe, expect, it } from 'vitest';
import { MODE_BITS, getTemplateById, runSecurityAudit, type DecodedOpening } from '../src/index.js';

describe('V2-5 security & boundary auditor', () => {
  it('passes all 6 standard templates cleanly with zero FAIL findings', () => {
    const ids = [
      'budget',
      'recurring_payment',
      'escrow',
      'timelocked_vault',
      'savings_vault',
      'allowance_sweep',
    ];
    for (const id of ids) {
      const tpl = getTemplateById(id);
      const report = runSecurityAudit(tpl.defaultOpening);
      expect(report.failed, `template ${id} failed: ${JSON.stringify(report.findings.filter((f) => f.status === 'FAIL'))}`).toBe(0);
      expect(report.passed).toBeGreaterThanOrEqual(5);
      expect(report.findings.some((f) => f.category === 'Deadline Boundary')).toBe(true);
      expect(report.findings.some((f) => f.category === 'Fee Ceiling')).toBe(true);
      expect(report.findings.some((f) => f.category === 'Recovery Reachability')).toBe(true);
      expect(report.findings.some((f) => f.category === 'Terminal Close Semantics')).toBe(true);
    }
  });

  it('catches a deliberately locked contract (no close permissions) as FAIL', () => {
    const base = getTemplateById('budget').defaultOpening;
    const locked: DecodedOpening = {
      ...base,
      rules: {
        ...base.rules,
        claimCanClose: false,
        recoveryCanClose: false,
        modes: MODE_BITS.CLAIM_CONTINUE, // remove CLAIM_CLOSE and RECOVERY_CLOSE
      },
    };
    const report = runSecurityAudit(locked);
    expect(report.overall).toBe('FAIL');
    expect(report.failed).toBeGreaterThanOrEqual(1);
    const trap = report.findings.find((f) => f.id === 'recovery-reachability');
    expect(trap?.status).toBe('FAIL');
    expect(trap?.title).toContain('Fund-lock trap');
    expect(trap?.debugContext).toBeDefined();
  });

  it('warns when only claim_can_close is enabled without recovery_can_close', () => {
    const base = getTemplateById('budget').defaultOpening;
    const noRecoveryClose: DecodedOpening = {
      ...base,
      rules: {
        ...base.rules,
        claimCanClose: true,
        recoveryCanClose: false,
        modes: MODE_BITS.CLAIM_CONTINUE | MODE_BITS.CLAIM_CLOSE,
      },
    };
    const report = runSecurityAudit(noRecoveryClose);
    const trap = report.findings.find((f) => f.id === 'recovery-reachability');
    expect(trap?.status).toBe('WARN');
  });
});
