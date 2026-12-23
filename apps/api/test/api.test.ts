import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { SAMPLE_ADDRESSES } from '@clause/abi3';
import { describe, expect, it, vi } from 'vitest';
import { createApp, validateLoopbackProxyTarget } from '../src/routes.js';
import { PruvRunner, countScratchUsed, parsePruvDiagnostics, parseZ3Model } from '../src/runner.js';
import { MAX_BODY_BYTES, ValidationError, validateCompileRequest } from '../src/validation.js';

describe('API validation & helpers', () => {
  it('accepts canonical u64 strings, booleans, and o1 addresses', () => {
    const req = validateCompileRequest({
      source: 'contract Test {}',
      params: {
        budget: '10000000',
        zero: '0',
        max: '18446744073709551615',
        flag: true,
        owner: 'o1qqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqq2s9q4r',
      },
    });
    expect(req.params.budget).toBe('10000000');
  });

  it('rejects raw JS numbers, leading zeroes, signs, decimals, and oversized sources', () => {
    expect(() =>
      validateCompileRequest({ source: 'contract T {}', params: { budget: 100 } }),
    ).toThrow(ValidationError);
    expect(() =>
      validateCompileRequest({ source: 'contract T {}', params: { budget: '01' } }),
    ).toThrow(ValidationError);
    expect(() =>
      validateCompileRequest({ source: 'contract T {}', params: { budget: '-1' } }),
    ).toThrow(ValidationError);
    expect(() =>
      validateCompileRequest({ source: 'contract T {}', params: { budget: '1.5' } }),
    ).toThrow(ValidationError);
    expect(() =>
      validateCompileRequest({ source: 'contract T {}', params: { budget: '18446744073709551616' } }),
    ).toThrow(ValidationError);
    expect(() =>
      validateCompileRequest({ source: 'a'.repeat(MAX_BODY_BYTES + 1), params: {} }),
    ).toThrow(ValidationError);
  });

  it('parses Z3 SMT-LIB2 bitvector models losslessly', () => {
    const sampleModel = `(model
  (define-fun old_state0 () (_ BitVec 64) #xffffffffffffffff)
  (define-fun payout () (_ BitVec 64) #x00000000000f4240)
  (define-fun terminal () Bool false)
)`;
    expect(parseZ3Model(sampleModel)).toEqual({
      old_state0: '18446744073709551615',
      payout: '1000000',
      terminal: 'false',
    });
  });

  it('parses pruv diagnostic line/col errors', () => {
    const stderr = 'pruv: /tmp/clause-pruv-abc/contract.pruv:14:9: unknown name \'foo\'\n';
    expect(parsePruvDiagnostics(stderr)).toEqual([
      { line: 14, column: 9, message: "unknown name 'foo'" },
    ]);
  });

  it('counts unique scratch registers used', () => {
    expect(
      countScratchUsed([
        {
          opcode: 'add',
          destination: 'scratch0',
          left: 'fee',
          right: 'payout',
          predicate: { source: 'always', inverted: false },
          immediate: '0',
        },
        {
          opcode: 'subtract',
          destination: 'state0',
          left: 'state0',
          right: 'scratch0',
          predicate: { source: 'always', inverted: false },
          immediate: '0',
        },
      ]),
    ).toBe(1);
  });
});

describe('API HTTP routes', () => {
  it('responds to GET /api/health and rejects bad payloads with 400', async () => {
    const app = createApp();
    const healthRes = await app.request('/api/health');
    expect(healthRes.status).toBe(200);
    const health = (await healthRes.json()) as Record<string, unknown>;
    expect(health.ok).toBe(true);
    expect(health.abiVersion).toBe(3);

    const badRes = await app.request('/api/compile', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ source: 'contract X {}', params: { budget: 123 } }),
    });
    expect(badRes.status).toBe(400);

    const bigRes = await app.request('/api/verify', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ source: 'x'.repeat(MAX_BODY_BYTES + 100), params: {} }),
    });
    expect(bigRes.status).toBe(400);
  });

  it('runs rate limiting on POST endpoints', async () => {
    const app = createApp({ rateLimitPerMinute: 2 });
    const req = () =>
      app.request('/api/compile', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ source: 'contract X {}', params: { n: 1 } }),
      });
    expect((await req()).status).toBe(400);
    expect((await req()).status).toBe(400);
    expect((await req()).status).toBe(429);
  });
});

describe('Opt-in loopback-only POST /api/rpc-proxy', () => {
  it('is disabled by default and advertised as false in /api/health', async () => {
    const prev = process.env.CLAUSE_ENABLE_LOCAL_RPC_PROXY;
    delete process.env.CLAUSE_ENABLE_LOCAL_RPC_PROXY;
    try {
      const app = createApp();
      const health = (await (await app.request('/api/health')).json()) as Record<string, unknown>;
      expect(health.localRpcProxyAvailable).toBe(false);

      const res = await app.request('/api/rpc-proxy', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Clause-Rpc-Target': 'http://127.0.0.1:9601',
        },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'paranoid_getContractProtocol', params: [] }),
      });
      expect(res.status).toBe(403);
    } finally {
      if (prev !== undefined) process.env.CLAUSE_ENABLE_LOCAL_RPC_PROXY = prev;
    }
  });

  it('validates loopback targets strictly and rejects SSRF attempts', () => {
    expect(validateLoopbackProxyTarget('http://127.0.0.1:9601')).toEqual({ ok: true, url: 'http://127.0.0.1:9601' });
    expect(validateLoopbackProxyTarget('http://localhost:9601/')).toEqual({ ok: true, url: 'http://localhost:9601' });
    expect(validateLoopbackProxyTarget('http://[::1]:9601')).toEqual({ ok: true, url: 'http://[::1]:9601' });

    expect(validateLoopbackProxyTarget('http://example.com:9601').ok).toBe(false);
    expect(validateLoopbackProxyTarget('http://169.254.169.254:80').ok).toBe(false);
    expect(validateLoopbackProxyTarget('http://127.0.0.1:9601/secret').ok).toBe(false);
    expect(validateLoopbackProxyTarget('http://127.0.0.1:9601?x=1').ok).toBe(false);
    expect(validateLoopbackProxyTarget('http://user:pass@127.0.0.1:9601').ok).toBe(false);
    expect(validateLoopbackProxyTarget('http://127.0.0.1').ok).toBe(false);
    expect(validateLoopbackProxyTarget('file:///etc/passwd').ok).toBe(false);
  });

  it('enforces method allowlist, rejects redirects, and preserves raw u64 integer tokens verbatim', async () => {
    const seenBodies: string[] = [];
    const seenRedirects: Array<RequestRedirect | undefined> = [];
    const mockRpcFetch = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      seenBodies.push(String(init?.body));
      seenRedirects.push(init?.redirect);
      return new Response('{"jsonrpc":"2.0","id":1,"result":{"max":18446744073709551615}}', {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }) as unknown as typeof fetch;

    const app = createApp({ enableLocalRpcProxy: true, rpcFetchImpl: mockRpcFetch });
    const health = (await (await app.request('/api/health')).json()) as Record<string, unknown>;
    expect(health.localRpcProxyAvailable).toBe(true);

    // Reject non-loopback target
    const badHost = await app.request('/api/rpc-proxy', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Clause-Rpc-Target': 'https://rpc.parano1d.org:443',
      },
      body: '{"jsonrpc":"2.0","id":1,"method":"paranoid_getContractProtocol","params":[]}',
    });
    expect(badHost.status).toBe(400);

    // Reject non-allowlisted method
    const badMethod = await app.request('/api/rpc-proxy', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Clause-Rpc-Target': 'http://127.0.0.1:9601',
      },
      body: '{"jsonrpc":"2.0","id":1,"method":"paranoid_stop","params":[]}',
    });
    expect(badMethod.status).toBe(403);

    // Reject JSON-RPC batch arrays
    const batch = await app.request('/api/rpc-proxy', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Clause-Rpc-Target': 'http://127.0.0.1:9601',
      },
      body: '[{"jsonrpc":"2.0","id":1,"method":"paranoid_getContractProtocol","params":[]}]',
    });
    expect(batch.status).toBe(400);

    // Forward raw u64 > 2^53 - 1 untouched
    const rawPayload = '{"jsonrpc":"2.0","id":1,"method":"paranoid_walletFundObject","params":["00",18446744073709551615,100000]}';
    const okRes = await app.request('/api/rpc-proxy', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Clause-Rpc-Target': 'http://127.0.0.1:9601',
      },
      body: rawPayload,
    });
    expect(okRes.status).toBe(200);
    expect(seenBodies[0]).toBe(rawPayload);
    expect(seenRedirects[0]).toBe('manual');
    const respText = await okRes.text();
    expect(respText).toContain('18446744073709551615');

    // Reject 3xx redirect from upstream
    const redirectApp = createApp({
      enableLocalRpcProxy: true,
      rpcFetchImpl: vi.fn(async () => new Response('', { status: 302, headers: { Location: 'http://evil.example/' } })) as unknown as typeof fetch,
    });
    const redirRes = await redirectApp.request('/api/rpc-proxy', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Clause-Rpc-Target': 'http://127.0.0.1:9601',
      },
      body: '{"jsonrpc":"2.0","id":1,"method":"paranoid_getContractProtocol","params":[]}',
    });
    expect(redirRes.status).toBe(502);
  });
});

describe('Live pruv + z3 integration (when installed)', () => {
  const upstreamDir = join(homedir(), '.cache', 'parano1d-upstream');
  const budgetPath = join(upstreamDir, 'noid_pruv', 'examples', 'budget.pruv');
  const instrPath = join(upstreamDir, 'noid_pruv', 'examples', 'instructions.pruv');

  it('compiles and verifies real budget.pruv and detects a counterexample when mutated', async () => {
    const runner = new PruvRunner();
    const status = await runner.getStatus(true);
    if (!status.pruvAvailable || !status.z3Available || !existsSync(budgetPath)) {
      console.log('Skipping live integration: waiting for pruv/z3 toolchain build');
      return;
    }

    const params = {
      spending_key: SAMPLE_ADDRESSES.spending,
      recovery_key: SAMPLE_ADDRESSES.recovery,
      recipient: SAMPLE_ADDRESSES.recipient,
      recover_at: '5000',
      budget: '10000000',
      max_fee: '1000000',
      max_payment: '2000000',
    };

    const budgetSrc = readFileSync(budgetPath, 'utf8');
    const app = createApp({ runner });

    const compileRes = await app.request('/api/compile', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ source: budgetSrc, params }),
    });
    expect(compileRes.status).toBe(200);
    const compiled = (await compileRes.json()) as {
      ok: boolean;
      opCount: number;
      stateUsed: number;
      instructions: unknown[];
    };
    expect(compiled.ok).toBe(true);
    expect(compiled.opCount).toBe(3);
    expect(compiled.stateUsed).toBe(2);

    const verifyRes = await app.request('/api/verify', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ source: budgetSrc, params }),
    });
    expect(verifyRes.status).toBe(200);
    const verified = (await verifyRes.json()) as {
      ok: boolean;
      verdict: string;
      feasible: boolean;
      verified: boolean;
    };
    expect(verified.ok).toBe(true);
    expect(verified.verdict).toBe('Verified');
    expect(verified.feasible).toBe(true);
    expect(verified.verified).toBe(true);

    // Mutate `-=` to `+=` to verify Z3 returns a REAL counterexample model!
    const buggySrc = budgetSrc.replace('remaining -= payout + fee;', 'remaining += payout + fee;');
    const buggyRes = await app.request('/api/verify', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ source: buggySrc, params }),
    });
    expect(buggyRes.status).toBe(200);
    const buggy = (await buggyRes.json()) as {
      ok: boolean;
      verdict: string;
      counterexample: Record<string, string> | null;
    };
    expect(buggy.ok).toBe(true);
    expect(buggy.verdict).toBe('Counterexample');
    expect(buggy.counterexample).toBeTruthy();

    // Also compile instructions.pruv (13 instructions exercising all 10 opcodes)
    const instrSrc = readFileSync(instrPath, 'utf8');
    const instrCompile = await runner.compile(instrSrc, params);
    expect(instrCompile.ok).toBe(true);
    if (instrCompile.ok) {
      expect(instrCompile.opCount).toBe(13);
    }
  });
});
