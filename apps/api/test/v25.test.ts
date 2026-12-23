import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createApp, parseCorsAllowlist } from '../src/routes.js';
import {
  DEFAULT_MAX_CONCURRENT_JOBS,
  DEFAULT_MAX_Z3_JOBS,
  PruvRunner,
  Semaphore
} from '../src/runner.js';

describe('V2.5 API CORS, static serving & concurrency limits', () => {
  const tempDirs: string[] = [];

  afterEach(async () => {
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop()!;
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('parses CLAUSE_CORS_ORIGIN allowlists and enforces origins', async () => {
    expect(parseCorsAllowlist(undefined)).toBe('*');
    expect(parseCorsAllowlist('')).toBe('*');
    expect(parseCorsAllowlist('https://a.pages.dev, https://b.example.com/')).toEqual([
      'https://a.pages.dev',
      'https://b.example.com'
    ]);

    const app = createApp({ corsOrigin: 'https://clause.pages.dev, http://127.0.0.1:4173' });

    const allowedRes = await app.request('/api/health', {
      headers: { Origin: 'https://clause.pages.dev' }
    });
    expect(allowedRes.status).toBe(200);
    expect(allowedRes.headers.get('access-control-allow-origin')).toBe('https://clause.pages.dev');

    const deniedRes = await app.request('/api/health', {
      headers: { Origin: 'https://evil.example.org' }
    });
    expect(deniedRes.status).toBe(200);
    expect(deniedRes.headers.get('access-control-allow-origin')).toBeNull();
  });

  it('serves static files with SPA fallback and blocks path traversal when CLAUSE_STATIC_DIR is set', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'clause-static-'));
    tempDirs.push(dir);
    await mkdir(join(dir, '_app', 'immutable'), { recursive: true });
    await writeFile(join(dir, '404.html'), '<!doctype html><html><body>Clause SPA</body></html>');
    await writeFile(join(dir, '_app', 'immutable', 'app.js'), 'console.log("ok");');

    const app = createApp({ staticDir: dir });

    const rootRes = await app.request('/');
    expect(rootRes.status).toBe(200);
    expect(rootRes.headers.get('content-type')).toContain('text/html');
    expect(await rootRes.text()).toContain('Clause SPA');

    const spaRes = await app.request('/some/client/route');
    expect(spaRes.status).toBe(200);
    expect(await spaRes.text()).toContain('Clause SPA');

    const assetRes = await app.request('/_app/immutable/app.js');
    expect(assetRes.status).toBe(200);
    expect(assetRes.headers.get('content-type')).toContain('javascript');
    expect(assetRes.headers.get('cache-control')).toContain('immutable');

    const missingAssetRes = await app.request('/does-not-exist.js');
    expect(missingAssetRes.status).toBe(404);

    const traversalRes = await app.request('/..%2F..%2Fetc%2Fpasswd');
    expect(traversalRes.status).toBe(404);

    const apiMissRes = await app.request('/api/nonexistent');
    expect(apiMissRes.status).toBe(404);
  });

  it('uses 512 MB-safe default concurrency limits and bounds parallel execution', async () => {
    const runner = new PruvRunner();
    const limits = runner.getLimits();
    expect(limits.maxConcurrentJobs).toBe(DEFAULT_MAX_CONCURRENT_JOBS);
    expect(limits.maxConcurrentJobs).toBe(2);
    expect(limits.maxZ3Jobs).toBe(DEFAULT_MAX_Z3_JOBS);
    expect(limits.maxZ3Jobs).toBe(1);

    const sem = new Semaphore(2);
    const delay = (ms: number) => new Promise((r) => setTimeout(r, ms));
    await Promise.all(
      Array.from({ length: 6 }, async () => {
        const release = await sem.acquire();
        try {
          expect(sem.activeCount).toBeLessThanOrEqual(2);
          await delay(10);
        } finally {
          release();
        }
      })
    );
    expect(sem.activeCount).toBe(0);
    expect(sem.peakActive).toBe(2);

    const z3Sem = new Semaphore(1);
    await Promise.all(
      Array.from({ length: 4 }, async () => {
        const release = await z3Sem.acquire();
        try {
          expect(z3Sem.activeCount).toBeLessThanOrEqual(1);
          await delay(8);
        } finally {
          release();
        }
      })
    );
    expect(z3Sem.activeCount).toBe(0);
    expect(z3Sem.peakActive).toBe(1);
  });
});
