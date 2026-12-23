import { describe, expect, it } from 'vitest';
import { decodeShareHash, encodeShareHash, microNoidStringToNoidCli } from '../src/lib/permalink.js';
import {
  ALLOWED_RPC_METHODS,
  MAX_CONTRACT_RECEIPT_BYTES,
  MAX_PAYMENT_RECEIPT_BYTES,
  assertAllowedRpcMethod,
  callReadOnlyRpc,
  validateReceiptBounds
} from '../src/lib/rpc.js';

describe('permalink & unit conversion', () => {
  it('round-trips contract state through URL hash compression', async () => {
    const payload = {
      v: 1 as const,
      preset: 'budget',
      source: 'contract SpendingBudget { state remaining: u64 = 100; }',
      params: {
        budget: '18446744073709551615',
        recover_at: '450000'
      }
    };
    const hash = await encodeShareHash(payload);
    expect(hash.startsWith('#s=')).toBe(true);
    const decoded = await decodeShareHash(hash);
    expect(decoded).toEqual(payload);
  });

  it('returns null for malformed hashes', async () => {
    expect(await decodeShareHash('')).toBeNull();
    expect(await decodeShareHash('#other=123')).toBeNull();
    expect(await decodeShareHash('#s=z.not-valid-deflate')).toBeNull();
  });

  it('formats μNOID strings as exact decimal NOID CLI values', () => {
    expect(microNoidStringToNoidCli('0')).toBe('0');
    expect(microNoidStringToNoidCli('1000000')).toBe('1');
    expect(microNoidStringToNoidCli('5100500')).toBe('5.1005');
    expect(() => microNoidStringToNoidCli('01')).toThrow();
    expect(() => microNoidStringToNoidCli('-5')).toThrow();
  });
});

describe('BYO-RPC read-only allowlist & receipt bounds', () => {
  it('allows only read-only/verify methods and blocks wallet spend methods', () => {
    for (const method of ALLOWED_RPC_METHODS) {
      expect(() => assertAllowedRpcMethod(method)).not.toThrow();
    }
    expect(() => assertAllowedRpcMethod('paranoid_walletFundObject')).toThrow(/blocked/);
    expect(() => assertAllowedRpcMethod('paranoid_walletCallObject')).toThrow(/blocked/);
    expect(() => assertAllowedRpcMethod('eth_sendTransaction')).toThrow(/blocked/);
  });

  it('calls mocked JSON-RPC 2.0 endpoint cleanly', async () => {
    const mockFetch = (async (_url: string | URL | Request, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body)) as { method: string };
      expect(body.method).toBe('paranoid_getContractProtocol');
      return new Response(JSON.stringify({ jsonrpc: '2.0', id: 1, result: { abi_version: 3 } }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' }
      });
    }) as typeof fetch;

    const result = await callReadOnlyRpc('http://127.0.0.1:9601', 'paranoid_getContractProtocol', [], mockFetch);
    expect(result).toEqual({ abi_version: 3 });
  });

  it('strictly validates receipt schema, hex lengths, missing proofs, tampered payloads, and size bounds', () => {
    expect(validateReceiptBounds('').ok).toBe(false);

    // Exact tampered payload from QA report must fail closed with field-level errors
    const tampered = validateReceiptBounds(
      '{"version":1,"type":"contract_call","txid":"0000000000000000000000000000000000000000000000000000000000000000","amount":999999,"tampered":true}'
    );
    expect(tampered.ok).toBe(false);
    expect(tampered.error).toContain('tampered');
    expect(tampered.error).toContain('claimed_height');
    expect(tampered.error).toContain('merkle_proof');

    // Minimal bogus JSON fails
    expect(validateReceiptBounds('{"txid":"abc"}').ok).toBe(false);

    // Truncated hex receipt fails
    expect(validateReceiptBounds('deadbeef').ok).toBe(false);
    expect(validateReceiptBounds('a'.repeat(31 * 2)).ok).toBe(false);

    // Missing proof fails
    const noProof = validateReceiptBounds(
      JSON.stringify({
        kind: 'payment',
        txid: '9c4a81f2d6b03e4a18f92045c112ab49e7710023c4a12098fe1122334477e0b3',
        claimed_height: '420482'
      })
    );
    expect(noProof.ok).toBe(false);
    expect(noProof.error).toContain('merkle_proof');

    // Invalid header_hex length fails
    const badHeader = validateReceiptBounds(
      JSON.stringify({
        kind: 'payment',
        txid: '9c4a81f2d6b03e4a18f92045c112ab49e7710023c4a12098fe1122334477e0b3',
        claimed_height: '420482',
        merkle_proof: ['a1b2c3d4'],
        header_hex: 'aabb'
      })
    );
    expect(badHeader.ok).toBe(false);
    expect(badHeader.error).toContain('header_hex');

    // Valid structural contract receipt fixture passes
    const validContract = validateReceiptBounds(
      JSON.stringify({
        kind: 'contract',
        object_id: 'obj_4e4f4944',
        txid: '9c4a81f2d6b03e4a18f92045c112ab49e7710023c4a12098fe1122334477e0b3',
        claimed_height: '420482',
        merkle_proof: ['a1b2c3d4', 'e5f60718']
      })
    );
    expect(validContract.ok).toBe(true);
    expect(validContract.kind).toBe('contract');

    // Raw hex bounds still enforced
    expect(validateReceiptBounds('aa'.repeat(64)).ok).toBe(true);
    expect(validateReceiptBounds('a'.repeat(MAX_PAYMENT_RECEIPT_BYTES * 2 + 2), 'payment').ok).toBe(false);
    expect(validateReceiptBounds('a'.repeat(MAX_CONTRACT_RECEIPT_BYTES * 2 + 2), 'contract').ok).toBe(false);
  });
});
