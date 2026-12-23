import { definitionFromOpening, TEMPLATES } from '@clause/abi3';
import { describe, expect, it, vi } from 'vitest';
import {
  assertLocalOwnerRpcMethod,
  buildCallReviewGuards,
  buildFundObjectParams,
  buildPreviewObjectCallBody,
  callLocalOwnerRpc,
  callReadOnlyRpc,
  executeReviewedObjectCall,
  isLoopbackRpcUrl,
  rawU64,
  serializeJsonLossless,
  toCreateObjectRpcPayload,
  type CallPreviewResult
} from '../src/lib/rpc';

describe('V2-4 Local Owner Mode loopback guard & two-step call flow', () => {
  it('strictly allows only loopback URLs (127.0.0.1, localhost, [::1])', () => {
    expect(isLoopbackRpcUrl('http://127.0.0.1:9601')).toBe(true);
    expect(isLoopbackRpcUrl('http://localhost:9601/rpc')).toBe(true);
    expect(isLoopbackRpcUrl('http://[::1]:9601')).toBe(true);
    expect(isLoopbackRpcUrl('https://127.0.0.1:9601')).toBe(true);

    expect(isLoopbackRpcUrl('https://rpc.parano1d.org')).toBe(false);
    expect(isLoopbackRpcUrl('http://192.168.1.10:9601')).toBe(false);
    expect(isLoopbackRpcUrl('http://127.0.0.1.evil.com:9601')).toBe(false);
    expect(isLoopbackRpcUrl('http://evil.localhost.org:9601')).toBe(false);
    expect(isLoopbackRpcUrl('file:///etc/passwd')).toBe(false);
    expect(isLoopbackRpcUrl('not-a-url')).toBe(false);
  });

  it('blocks Local Owner RPC methods when disabled or targeting non-loopback hosts', () => {
    expect(() =>
      assertLocalOwnerRpcMethod('paranoid_walletFundObject', 'http://127.0.0.1:9601', false)
    ).toThrow('Local Owner Mode');

    expect(() =>
      assertLocalOwnerRpcMethod('paranoid_walletFundObject', 'https://rpc.parano1d.org', true)
    ).toThrow('not loopback');

    expect(() =>
      assertLocalOwnerRpcMethod('paranoid_sendRawTransaction', 'http://127.0.0.1:9601', true)
    ).toThrow('not in the Local Owner allowlist');
  });

  it('binds all 4 expected_* review guards on paranoid_walletCallObject (boolean recovery, raw u64 height)', () => {
    const preview: CallPreviewResult = {
      txid: 'abc123',
      call_height: '420000',
      authority: 'o1claim',
      recovery: false,
      fee: '100000',
      retained: '54900000',
      payout: '5000000',
      successor: { state: ['44900000', '1'] }
    };
    const guards = buildCallReviewGuards(preview);
    expect(guards.expected_txid).toBe('abc123');
    expect(guards.expected_call_height.decimal).toBe('420000');
    expect(guards.expected_authority).toBe('o1claim');
    expect(guards.expected_recovery).toBe(false);

    expect(() =>
      buildCallReviewGuards({ ...preview, recovery: '' })
    ).toThrow('missing required review guard field "recovery"');
  });

  it('serializes exact lossless wire JSON bodies for createObject, walletFundObject, and previewObjectCall (including u64 > 2^53-1)', async () => {
    const u64Max = '18446744073709551615';
    const def = definitionFromOpening(TEMPLATES[0]!.defaultOpening);
    def.definition.deadline_height = u64Max;
    def.definition.max_fee_micronoid = '1000000';
    def.definition.max_payout_micronoid = '10000000';
    def.definition.min_retained_micronoid = '0';

    const capturedBodies: string[] = [];
    const capturedTargets: Array<string | null> = [];
    const mockFetch = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      capturedBodies.push(String(init?.body));
      const headers = new Headers(init?.headers);
      capturedTargets.push(headers.get('X-Clause-Rpc-Target'));
      return new Response(JSON.stringify({ jsonrpc: '2.0', id: 1, result: { ok: true } }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' }
      });
    }) as unknown as typeof fetch;

    const endpoint = 'http://127.0.0.1:9601';

    // 1. paranoid_createObject: wrapper required by parano1d; state/immediate quoted strings; deadline/caps unquoted u64 ints
    await callReadOnlyRpc(
      endpoint,
      'paranoid_createObject',
      [toCreateObjectRpcPayload(def)],
      mockFetch,
      5000,
      { useProxy: true, proxyBaseUrl: '' }
    );
    const createBody = capturedBodies[0]!;
    expect(capturedTargets[0]).toBe(endpoint);
    expect(createBody).toContain('"kind":"custom_program"');
    expect(createBody).toContain('"state":["50000000","0"]');
    expect(createBody).toContain('"immediate":"0"');
    expect(createBody).toContain(`"deadline_height":${u64Max}`);
    expect(createBody).not.toContain(`"deadline_height":"${u64Max}"`);
    expect(createBody).toContain('"max_fee_micronoid":1000000');
    expect(createBody).toContain('"max_payout_micronoid":10000000');
    expect(createBody).toContain('"min_retained_micronoid":0');

    // 2. paranoid_walletFundObject: [opening_hex, deposit_u64, fee_u64] unquoted
    const fundParams = buildFundObjectParams('aa'.repeat(699), u64Max, '100000');
    await callLocalOwnerRpc(endpoint, 'paranoid_walletFundObject', fundParams, true, mockFetch);
    const fundBody = capturedBodies[1]!;
    expect(fundBody).toContain(`",${u64Max},100000]`);
    expect(fundBody).not.toContain(`"${u64Max}"`);
    expect(fundBody).not.toContain('"100000"');

    // 3. paranoid_previewObjectCall: slot_index, creation_id, fee_micronoid, payout.amount_micronoid unquoted
    const previewBodyObj = buildPreviewObjectCallBody({
      openingHex: 'bb'.repeat(699),
      slotIndex: '0',
      creationId: u64Max,
      terminal: false,
      payoutAddress: TEMPLATES[0]!.defaultOpening.claimRecipient,
      payoutStr: '5000000',
      feeStr: '100000'
    });
    await callLocalOwnerRpc(endpoint, 'paranoid_previewObjectCall', [previewBodyObj], true, mockFetch);
    const previewBody = capturedBodies[2]!;
    expect(previewBody).toContain('"slot_index":0');
    expect(previewBody).toContain(`"creation_id":${u64Max}`);
    expect(previewBody).toContain('"amount_micronoid":5000000');
    expect(previewBody).toContain('"fee_micronoid":100000');
    expect(previewBody).not.toContain('"payout_micronoid"');

    // Rejects invalid u64 strings
    expect(() => rawU64('01')).toThrow();
    expect(() => rawU64('18446744073709551616')).toThrow();
    expect(() => rawU64('-1')).toThrow();
    expect(serializeJsonLossless({ v: rawU64(u64Max) })).toBe(`{"v":${u64Max}}`);
  });

  it('executes full Create -> Watch -> Fund -> Preview -> Call lifecycle over mocked loopback RPC', async () => {
    const calls: Array<{ method: string; raw: string; params: unknown[] }> = [];
    const mockFetch = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      const raw = String(init?.body);
      const body = JSON.parse(raw) as { method: string; params: unknown[] };
      calls.push({ method: body.method, raw, params: body.params });

      let result: unknown = { ok: true };
      if (body.method === 'paranoid_createObject') {
        result = { object_id: 'obj_1', address: 'o1addr', opening_hex: 'aa'.repeat(699) };
      } else if (body.method === 'paranoid_walletFundObject') {
        result = { txid: 'fund_tx_1' };
      } else if (body.method === 'paranoid_previewObjectCall') {
        result = {
          txid: 'call_tx_preview',
          call_height: '420000',
          authority: 'o1claim',
          recovery: false,
          fee: '100000',
          retained: '54900000',
          payout: '5000000',
          successor: { state: ['44900000', '1'] }
        };
      } else if (body.method === 'paranoid_walletCallObject') {
        result = { txid: 'call_tx_final' };
      }

      return new Response(JSON.stringify({ jsonrpc: '2.0', id: 1, result }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' }
      });
    }) as unknown as typeof fetch;

    const url = 'http://127.0.0.1:9601';

    // 1. Create & Watch
    const created = await callReadOnlyRpc<{ opening_hex: string }>(
      url,
      'paranoid_createObject',
      [toCreateObjectRpcPayload(definitionFromOpening(TEMPLATES[0]!.defaultOpening))],
      mockFetch
    );
    await callLocalOwnerRpc(url, 'paranoid_walletWatchObject', [created.opening_hex], true, mockFetch);

    // 2. Fund
    await callLocalOwnerRpc(
      url,
      'paranoid_walletFundObject',
      buildFundObjectParams(created.opening_hex, '60000000', '100000'),
      true,
      mockFetch
    );

    // 3. Preview
    const reqBody = buildPreviewObjectCallBody({
      openingHex: created.opening_hex,
      slotIndex: '0',
      creationId: '1',
      terminal: false,
      payoutAddress: TEMPLATES[0]!.defaultOpening.claimRecipient,
      payoutStr: '5000000',
      feeStr: '100000'
    });
    const preview = await callLocalOwnerRpc<CallPreviewResult>(
      url,
      'paranoid_previewObjectCall',
      [reqBody],
      true,
      mockFetch
    );

    // 4. Call with all 4 expected_* review guards bound
    await executeReviewedObjectCall(url, reqBody, preview, true, mockFetch);

    expect(calls.map((c) => c.method)).toEqual([
      'paranoid_createObject',
      'paranoid_walletWatchObject',
      'paranoid_walletFundObject',
      'paranoid_previewObjectCall',
      'paranoid_walletCallObject'
    ]);

    const finalRaw = calls[4]!.raw;
    expect(finalRaw).toContain('"expected_txid":"call_tx_preview"');
    expect(finalRaw).toContain('"expected_call_height":420000');
    expect(finalRaw).toContain('"expected_authority":"o1claim"');
    expect(finalRaw).toContain('"expected_recovery":false');
    expect(finalRaw).toContain('"amount_micronoid":5000000');
    expect(finalRaw).toContain('"fee_micronoid":100000');
  });
});
