import { describe, expect, it } from 'vitest';
import { buildDefaultLifecycle, getTemplateById, simulateLifecycle } from '../src/index.js';

describe('V2-2 multi-step lifecycle simulator', () => {
  it('propagates state0, state1, and retained balance across Fund -> Claim -> Claim -> Recovery Close', () => {
    const budget = getTemplateById('budget');
    const opening = budget.defaultOpening; // state0=50_000_000, state1=0, deadline=450_000, maxFee=1_000_000, maxPayout=10_000_000

    const result = simulateLifecycle(opening, [
      { id: '1', label: 'Fund 60 NOID', kind: 'fund', height: 400_000n, amount: 60_000_000n },
      {
        id: '2',
        label: 'Claim 1',
        kind: 'call',
        height: 405_000n,
        payout: 5_000_000n,
        fee: 100_000n,
        authorityRole: 'claim',
        terminal: false,
      },
      {
        id: '3',
        label: 'Claim 2',
        kind: 'call',
        height: 410_000n,
        payout: 4_000_000n,
        fee: 100_000n,
        authorityRole: 'claim',
        terminal: false,
      },
      {
        id: '4',
        label: 'Recovery Close',
        kind: 'call',
        height: 450_000n,
        payout: 0n,
        fee: 100_000n,
        authorityRole: 'recovery',
        terminal: true,
      },
    ]);

    expect(result.ok).toBe(true);
    expect(result.failedStepIndex).toBeNull();
    expect(result.closed).toBe(true);
    expect(result.finalBalance).toBe(0n);

    // After Fund
    expect(result.steps[0]?.afterBalance).toBe(60_000_000n);
    // After Claim 1: balance = 60M - 5M - 100k = 54.9M, state0 = 50M - 5.1M = 44.9M, state1 = 1
    expect(result.steps[1]?.afterBalance).toBe(54_900_000n);
    expect(result.steps[1]?.afterState).toEqual([44_900_000n, 1n]);
    // After Claim 2: balance = 54.9M - 4M - 100k = 50.8M, state0 = 44.9M - 4.1M = 40.8M, state1 = 2
    expect(result.steps[2]?.beforeBalance).toBe(54_900_000n);
    expect(result.steps[2]?.beforeState).toEqual([44_900_000n, 1n]);
    expect(result.steps[2]?.afterBalance).toBe(50_800_000n);
    expect(result.steps[2]?.afterState).toEqual([40_800_000n, 2n]);
    // After Recovery Close: closed terminally, state preserved (terminal guard)
    expect(result.steps[3]?.status).toBe('PASS');
    expect(result.steps[3]?.closed).toBe(true);
    expect(result.steps[3]?.afterState).toEqual([40_800_000n, 2n]);
  });

  it('halts and skips subsequent steps when an intermediate step fails', () => {
    const budget = getTemplateById('budget');
    const result = simulateLifecycle(budget.defaultOpening, [
      { id: '1', label: 'Fund', kind: 'fund', height: 400_000n, amount: 60_000_000n },
      {
        id: '2',
        label: 'Over-limit Fee',
        kind: 'call',
        height: 405_000n,
        payout: 1_000_000n,
        fee: 9_000_000n, // exceeds maxFee 1_000_000
        authorityRole: 'claim',
        terminal: false,
      },
      {
        id: '3',
        label: 'Recovery Close',
        kind: 'call',
        height: 450_000n,
        payout: 0n,
        fee: 100_000n,
        authorityRole: 'recovery',
        terminal: true,
      },
    ]);

    expect(result.ok).toBe(false);
    expect(result.failedStepIndex).toBe(1);
    expect(result.steps[0]?.status).toBe('PASS');
    expect(result.steps[1]?.status).toBe('FAILED');
    expect(result.steps[1]?.reason).toContain('Fee limit exceeded');
    expect(result.steps[2]?.status).toBe('SKIPPED');
    expect(result.steps[2]?.reason).toContain('step #2');
  });

  it('builds a valid default lifecycle for every standard template', () => {
    for (const id of ['budget', 'recurring_payment', 'escrow', 'timelocked_vault', 'savings_vault', 'allowance_sweep']) {
      const tpl = getTemplateById(id);
      const chain = buildDefaultLifecycle(tpl.defaultOpening);
      expect(chain.length).toBeGreaterThanOrEqual(2);
      const sim = simulateLifecycle(tpl.defaultOpening, chain);
      expect(sim.steps[0]?.status).toBe('PASS');
    }
  });
});
