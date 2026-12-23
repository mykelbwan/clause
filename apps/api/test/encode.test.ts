import { decodeOpeningHex, encodeOpeningHex, getTemplateById, definitionFromOpening } from '@clause/abi3';
import { describe, expect, it } from 'vitest';
import { createApp } from '../src/routes.js';
import { PruvRunner } from '../src/runner.js';

describe('V2-3 offline NOIDOBJ3 clause-encoder & POST /api/encode', () => {
  it('exposes encoderAvailable in GET /api/health', async () => {
    const app = createApp();
    const res = await app.request('/api/health');
    expect(res.status).toBe(200);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body.encoderAvailable).toBe(true);
  });

  it('round-trips opening_hex bit-for-bit against @clause/abi3 for all 6 templates', async () => {
    const runner = new PruvRunner();
    const app = createApp({ runner });
    const templateIds = [
      'budget',
      'recurring_payment',
      'escrow',
      'timelocked_vault',
      'savings_vault',
      'allowance_sweep'
    ];

    for (const id of templateIds) {
      const tpl = getTemplateById(id);
      const def = definitionFromOpening(tpl.defaultOpening);
      const res = await app.request('/api/encode', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(def)
      });
      expect(res.status).toBe(200);
      const body = (await res.json()) as {
        ok: boolean;
        address: string;
        opening_hex: string;
        code_id: string;
        state_hex: string;
      };
      expect(body.ok).toBe(true);
      expect(body.address).toMatch(/^o1[023456789acdefghjklmnpqrstuvwxyz]+$/);
      expect(body.opening_hex).toHaveLength(699 * 2);
      expect(body.code_id).toHaveLength(64);
      expect(body.state_hex).toHaveLength(32);

      // Differential byte-for-byte check against @clause/abi3 codec
      const decoded = decodeOpeningHex(body.opening_hex);
      expect(encodeOpeningHex(decoded)).toBe(body.opening_hex);
      expect(encodeOpeningHex(tpl.defaultOpening)).toBe(body.opening_hex);
    }
  });

  it('rejects malformed definitions and raw JS numeric u64 fields', async () => {
    const app = createApp();

    const emptyRes = await app.request('/api/encode', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({})
    });
    expect(emptyRes.status).toBe(400);

    const budgetDef = definitionFromOpening(getTemplateById('budget').defaultOpening);
    const badNumberRes = await app.request('/api/encode', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        kind: 'custom_program',
        definition: {
          ...budgetDef.definition,
          deadline_height: 450000 // JS number must be rejected
        }
      })
    });
    expect(badNumberRes.status).toBe(400);
    const badBody = (await badNumberRes.json()) as { error: string };
    expect(badBody.error).toContain('canonical decimal u64 string');
  });

  it('attaches real address and opening_hex to POST /api/compile responses', async () => {
    const app = createApp();
    const tpl = getTemplateById('budget');
    const res = await app.request('/api/compile', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ source: tpl.source, params: tpl.defaultParams })
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      ok: boolean;
      address?: string;
      opening_hex?: string;
      code_id?: string;
    };
    expect(body.ok).toBe(true);
    expect(body.address).toMatch(/^o1/);
    expect(body.opening_hex).toHaveLength(699 * 2);
    expect(body.code_id).toHaveLength(64);
  });
});
