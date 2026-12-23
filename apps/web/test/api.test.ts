import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  API_BASE_STORAGE_KEY,
  LOCAL_DOCKER_API_URL,
  checkApiHealth,
  getApiBaseUrl,
  resetApiBaseUrl,
  setApiBaseUrl,
  validateApiBaseUrl
} from '../src/lib/api.js';

function createMemoryStorage(): Storage {
  const map = new Map<string, string>();
  return {
    get length() {
      return map.size;
    },
    clear() {
      map.clear();
    },
    getItem(key: string) {
      return map.get(key) ?? null;
    },
    key(index: number) {
      return Array.from(map.keys())[index] ?? null;
    },
    removeItem(key: string) {
      map.delete(key);
    },
    setItem(key: string, value: string) {
      map.set(key, value);
    }
  };
}

describe('Custom API base URL handling', () => {
  const originalLocalStorage = globalThis.localStorage;
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    Object.defineProperty(globalThis, 'localStorage', {
      value: createMemoryStorage(),
      configurable: true
    });
  });

  afterEach(() => {
    Object.defineProperty(globalThis, 'localStorage', {
      value: originalLocalStorage,
      configurable: true
    });
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  it('validates http/https URLs strictly and rejects unsafe schemes', () => {
    expect(validateApiBaseUrl('')).toEqual({ ok: true, value: '' });
    expect(validateApiBaseUrl('   ')).toEqual({ ok: true, value: '' });
    expect(validateApiBaseUrl('http://127.0.0.1:8787/')).toEqual({
      ok: true,
      value: 'http://127.0.0.1:8787'
    });
    expect(validateApiBaseUrl('https://api.example.com/clause///')).toEqual({
      ok: true,
      value: 'https://api.example.com/clause'
    });

    expect(validateApiBaseUrl('javascript:alert(1)').ok).toBe(false);
    expect(validateApiBaseUrl('ftp://127.0.0.1:8787').ok).toBe(false);
    expect(validateApiBaseUrl('file:///etc/passwd').ok).toBe(false);
    expect(validateApiBaseUrl('http://127.0.0.1:8787?foo=bar').ok).toBe(false);
    expect(validateApiBaseUrl('http://user:pass@127.0.0.1:8787').ok).toBe(false);
    expect(validateApiBaseUrl('not-a-url').ok).toBe(false);
  });

  it('persists overrides in localStorage and resets cleanly', () => {
    expect(getApiBaseUrl()).toBe('');
    const saved = setApiBaseUrl(`${LOCAL_DOCKER_API_URL}/`);
    expect(saved).toEqual({ ok: true, value: LOCAL_DOCKER_API_URL });
    expect(localStorage.getItem(API_BASE_STORAGE_KEY)).toBe(LOCAL_DOCKER_API_URL);
    expect(getApiBaseUrl()).toBe(LOCAL_DOCKER_API_URL);

    expect(setApiBaseUrl('javascript:void(0)').ok).toBe(false);
    expect(getApiBaseUrl()).toBe(LOCAL_DOCKER_API_URL);

    expect(resetApiBaseUrl()).toBe('');
    expect(localStorage.getItem(API_BASE_STORAGE_KEY)).toBeNull();
  });

  it('queries <base>/api/health cleanly in checkApiHealth', async () => {
    const spy = vi.fn(async (url: string | URL | Request) => {
      expect(String(url)).toBe('http://127.0.0.1:8787/api/health');
      return new Response(
        JSON.stringify({
          ok: true,
          pruvAvailable: true,
          z3Available: true,
          encoderAvailable: true,
          pruvVersion: 'pruv 0.1',
          z3Version: 'Z3 4.12',
          abiVersion: 3
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    });
    globalThis.fetch = spy as unknown as typeof fetch;

    const health = await checkApiHealth('http://127.0.0.1:8787/');
    expect(health?.ok).toBe(true);
    expect(health?.pruvAvailable).toBe(true);
    expect(health?.z3Available).toBe(true);
    expect(health?.encoderAvailable).toBe(true);
    expect(spy).toHaveBeenCalledTimes(1);
  });
});
