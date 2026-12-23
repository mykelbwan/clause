import { formatMicroNoidAsNoid, parseCanonicalU64 } from '@clause/abi3';

export interface SharePayload {
  v: 1;
  preset: string;
  source: string;
  params: Record<string, string | boolean>;
}

function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  const b64 = typeof btoa === 'function' ? btoa(binary) : Buffer.from(bytes).toString('base64');
  return b64.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function base64UrlToBytes(input: string): Uint8Array {
  const normalized = input.replace(/-/g, '+').replace(/_/g, '/');
  const padded = normalized + '='.repeat((4 - (normalized.length % 4)) % 4);
  if (typeof atob === 'function') {
    const binary = atob(padded);
    const out = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      out[i] = binary.charCodeAt(i);
    }
    return out;
  }
  return new Uint8Array(Buffer.from(padded, 'base64'));
}

async function pipeBytes(bytes: Uint8Array, stream: CompressionStream | DecompressionStream): Promise<Uint8Array> {
  const writer = stream.writable.getWriter();
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  void writer.write(copy).then(() => writer.close());
  const reader = stream.readable.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    total += value.byteLength;
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

/**
 * Compress `{ preset, source, params }` into a URL-safe `#s=...` hash fragment.
 * Uses `CompressionStream('deflate-raw')` when available, with a raw base64url fallback.
 */
export async function encodeShareHash(payload: SharePayload): Promise<string> {
  const jsonBytes = new TextEncoder().encode(JSON.stringify(payload));
  if (typeof CompressionStream !== 'undefined') {
    const compressed = await pipeBytes(jsonBytes, new CompressionStream('deflate-raw'));
    return `#s=z.${bytesToBase64Url(compressed)}`;
  }
  return `#s=r.${bytesToBase64Url(jsonBytes)}`;
}

/** Restore a `SharePayload` from a URL hash fragment (returns null if absent or invalid). */
export async function decodeShareHash(hash: string): Promise<SharePayload | null> {
  const trimmed = hash.startsWith('#') ? hash.slice(1) : hash;
  if (!trimmed.startsWith('s=')) return null;
  const raw = trimmed.slice(2);
  try {
    let jsonBytes: Uint8Array;
    if (raw.startsWith('z.') && typeof DecompressionStream !== 'undefined') {
      jsonBytes = await pipeBytes(base64UrlToBytes(raw.slice(2)), new DecompressionStream('deflate-raw'));
    } else if (raw.startsWith('r.')) {
      jsonBytes = base64UrlToBytes(raw.slice(2));
    } else {
      return null;
    }
    const parsed = JSON.parse(new TextDecoder().decode(jsonBytes)) as Partial<SharePayload>;
    if (
      parsed.v !== 1 ||
      typeof parsed.preset !== 'string' ||
      typeof parsed.source !== 'string' ||
      typeof parsed.params !== 'object' ||
      parsed.params === null
    ) {
      return null;
    }
    return parsed as SharePayload;
  } catch {
    return null;
  }
}

/** Convert canonical decimal μNOID string to exact NOID string for `parano1d-cli` flags. */
export function microNoidStringToNoidCli(rawMicroNoid: string): string {
  return formatMicroNoidAsNoid(parseCanonicalU64(rawMicroNoid));
}
