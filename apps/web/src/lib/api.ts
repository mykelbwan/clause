import type { CustomProgramDefinition, InstructionJson } from '@clause/abi3';

export interface ApiDiagnostic {
  line: number | null;
  column: number | null;
  message: string;
}

export interface HealthResponse {
  ok: boolean;
  pruvAvailable: boolean;
  z3Available: boolean;
  encoderAvailable?: boolean;
  pruvVersion: string | null;
  z3Version: string | null;
  abiVersion: number;
  localRpcProxyAvailable?: boolean;
}

export type CompileResponse =
  | {
      ok: true;
      definition: CustomProgramDefinition;
      instructions: InstructionJson[];
      state: [string, string];
      opCount: number;
      stateUsed: number;
      scratchUsed: number;
      postconditions: number;
      diagnostics: ApiDiagnostic[];
      durationMs: number;
      rawOutput: string;
      address?: string;
      opening_hex?: string;
      code_id?: string;
      state_hex?: string;
    }
  | {
      ok: false;
      error: string;
      diagnostics: ApiDiagnostic[];
      durationMs?: number;
      rawOutput?: string;
    };

export type EncodeResponse =
  | {
      ok: true;
      address: string;
      opening_hex: string;
      code_id: string;
      state_hex: string;
      durationMs: number;
    }
  | {
      ok: false;
      error: string;
      durationMs?: number;
    };

export type VerifyResponse =
  | {
      ok: true;
      feasible: boolean;
      verified: boolean;
      verdict: 'Verified' | 'Counterexample' | 'Infeasible';
      query1: string;
      query2: string;
      counterexample: Record<string, string> | null;
      rawModel: string | null;
      smt: string;
      durationMs: number;
      rawOutput: string;
    }
  | {
      ok: false;
      error: string;
      diagnostics: ApiDiagnostic[];
      durationMs?: number;
      rawOutput?: string;
    };

export type SmtResponse =
  | {
      ok: true;
      smt: string;
      durationMs: number;
    }
  | {
      ok: false;
      error: string;
      diagnostics: ApiDiagnostic[];
      durationMs?: number;
      rawOutput?: string;
    };

export const API_BASE_STORAGE_KEY = 'clause-api-base-url';
export const LOCAL_DOCKER_API_URL = 'http://127.0.0.1:8787';

export function validateApiBaseUrl(
  raw: string
): { ok: true; value: string } | { ok: false; error: string } {
  const trimmed = raw.trim();
  if (trimmed === '') {
    return { ok: true, value: '' };
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { ok: false, error: 'Enter a valid http:// or https:// URL (or leave blank for same-origin).' };
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return { ok: false, error: 'API URL must use http:// or https://.' };
  }
  if (parsed.search || parsed.hash) {
    return { ok: false, error: 'API base URL must not include query strings or hash fragments.' };
  }
  if (parsed.username || parsed.password) {
    return { ok: false, error: 'API base URL must not embed credentials.' };
  }
  const cleanPath = parsed.pathname.replace(/\/+$/, '');
  return { ok: true, value: `${parsed.origin}${cleanPath}` };
}

export function getDefaultApiBaseUrl(): string {
  const envRaw =
    (import.meta.env.VITE_API_BASE_URL as string | undefined) ||
    (import.meta.env.VITE_API_URL as string | undefined) ||
    '';
  const check = validateApiBaseUrl(envRaw);
  return check.ok ? check.value : '';
}

export function getApiBaseUrl(): string {
  if (typeof localStorage !== 'undefined') {
    try {
      const stored = localStorage.getItem(API_BASE_STORAGE_KEY);
      if (stored !== null) {
        const check = validateApiBaseUrl(stored);
        if (check.ok) return check.value;
      }
    } catch {
      // Ignore storage access errors
    }
  }
  return getDefaultApiBaseUrl();
}

export function setApiBaseUrl(
  raw: string
): { ok: true; value: string } | { ok: false; error: string } {
  const check = validateApiBaseUrl(raw);
  if (!check.ok) return check;
  if (typeof localStorage !== 'undefined') {
    try {
      if (check.value === '') {
        localStorage.removeItem(API_BASE_STORAGE_KEY);
      } else {
        localStorage.setItem(API_BASE_STORAGE_KEY, check.value);
      }
    } catch {
      // Ignore storage errors
    }
  }
  return check;
}

export function resetApiBaseUrl(): string {
  if (typeof localStorage !== 'undefined') {
    try {
      localStorage.removeItem(API_BASE_STORAGE_KEY);
    } catch {
      // Ignore storage errors
    }
  }
  return getDefaultApiBaseUrl();
}

async function fetchJson<T>(
  path: string,
  init?: RequestInit,
  timeoutMs = 15_000,
  baseOverride?: string
): Promise<T> {
  const base = baseOverride !== undefined ? baseOverride : getApiBaseUrl();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(`${base}${path}`, {
      ...init,
      signal: controller.signal,
      headers: {
        'Content-Type': 'application/json',
        ...(init?.headers ?? {})
      }
    });
    return (await res.json()) as T;
  } finally {
    clearTimeout(timer);
  }
}

export async function checkApiHealth(baseOverride?: string): Promise<HealthResponse | null> {
  let base = baseOverride !== undefined ? baseOverride : getApiBaseUrl();
  if (baseOverride !== undefined) {
    const check = validateApiBaseUrl(baseOverride);
    if (!check.ok) return null;
    base = check.value;
  }
  try {
    const data = await fetchJson<HealthResponse>('/api/health', { method: 'GET' }, 4000, base);
    return data && data.ok ? data : null;
  } catch {
    return null;
  }
}

export async function compileContract(
  source: string,
  params: Record<string, string | boolean>
): Promise<CompileResponse> {
  return fetchJson<CompileResponse>('/api/compile', {
    method: 'POST',
    body: JSON.stringify({ source, params })
  });
}

export async function verifyContract(
  source: string,
  params: Record<string, string | boolean>
): Promise<VerifyResponse> {
  return fetchJson<VerifyResponse>(
    '/api/verify',
    {
      method: 'POST',
      body: JSON.stringify({ source, params })
    },
    30_000
  );
}

export async function fetchSmt(
  source: string,
  params: Record<string, string | boolean>
): Promise<SmtResponse> {
  return fetchJson<SmtResponse>('/api/smt', {
    method: 'POST',
    body: JSON.stringify({ source, params })
  });
}

export async function encodeDefinition(
  definition: CustomProgramDefinition
): Promise<EncodeResponse> {
  return fetchJson<EncodeResponse>('/api/encode', {
    method: 'POST',
    body: JSON.stringify(definition)
  });
}
