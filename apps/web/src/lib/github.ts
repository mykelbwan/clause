import {
  addContractFile,
  saveOpeningArtifact,
  type WorkspaceState
} from './workspace';

export const OFFICIAL_EXAMPLES_PRESET = 'ignotusnemo/parano1d/noid_pruv/examples';
export const MAX_IMPORT_FILES = 25;
export const MAX_FILE_BYTES = 128 * 1024;

export interface GitHubTarget {
  owner: string;
  repo: string;
  ref?: string;
  subpath?: string;
  kind: 'repo' | 'tree' | 'blob';
}

export interface GitTreeEntry {
  path: string;
  mode?: string;
  type: string;
  sha?: string;
  size?: number;
}

export interface GitHubPreviewFile {
  path: string;
  name: string;
  kind: 'pruv' | 'params' | 'opening';
  size: number;
}

export interface GitHubPreviewResult {
  owner: string;
  repo: string;
  ref: string;
  subpath?: string;
  files: GitHubPreviewFile[];
  skippedOversized: number;
  truncatedCount: number;
}

export interface ImportedGitHubFile {
  path: string;
  name: string;
  kind: 'pruv' | 'params' | 'opening';
  content: string;
}

function assertSafeSegment(value: string, label: string): string {
  const trimmed = value.trim();
  if (!trimmed || !/^[A-Za-z0-9._-]+$/.test(trimmed) || trimmed === '.' || trimmed === '..') {
    throw new Error(`Invalid GitHub ${label}: "${value}"`);
  }
  return trimmed;
}

function normalizeSubpath(raw: string | undefined): string | undefined {
  if (!raw) return undefined;
  const cleaned = raw.replace(/^\/+|\/+$/g, '').trim();
  if (!cleaned) return undefined;
  const segments = cleaned.split('/');
  for (const seg of segments) {
    if (!seg || seg === '.' || seg === '..') {
      throw new Error(`Invalid path segment in "${raw}"`);
    }
  }
  return segments.join('/');
}

/**
 * Parse GitHub repository URLs, `/tree/<ref>/<path>`, `/blob/<ref>/<path>`,
 * and `owner/repo[/subpath][@ref]` shorthand.
 */
export function parseGitHubTarget(rawInput: string): GitHubTarget {
  const trimmed = rawInput.trim();
  if (!trimmed) {
    throw new Error('Enter a GitHub URL or owner/repo shorthand.');
  }

  // Full URL form
  if (/^https?:\/\//i.test(trimmed)) {
    let url: URL;
    try {
      url = new URL(trimmed);
    } catch {
      throw new Error(`Invalid URL: "${trimmed}"`);
    }
    if (url.hostname !== 'github.com' && url.hostname !== 'www.github.com') {
      throw new Error('Only github.com URLs are supported.');
    }
    const rawPathOnly = trimmed.replace(/^https?:\/\/[^/?#]+/i, '').split(/[?#]/)[0] ?? '';
    const rawSegments = rawPathOnly.split('/').filter(Boolean);
    if (rawSegments.some((seg) => seg === '..' || decodeURIComponent(seg) === '..')) {
      throw new Error(`Invalid path segment in "${trimmed}"`);
    }
    const parts = url.pathname.split('/').filter(Boolean);
    if (parts.length < 2) {
      throw new Error('GitHub URL must include owner and repository.');
    }
    const owner = assertSafeSegment(parts[0]!, 'owner');
    const repo = assertSafeSegment(parts[1]!.replace(/\.git$/i, ''), 'repository');

    if (parts.length === 2) {
      return { owner, repo, kind: 'repo' };
    }

    const mode = parts[2];
    if (mode === 'tree' || mode === 'blob') {
      const ref = parts[3] ? decodeURIComponent(parts[3]) : undefined;
      if (ref !== undefined && (!ref || ref.includes('..'))) {
        throw new Error(`Invalid branch or commit ref: "${ref}"`);
      }
      const rest = parts.slice(4).map((p) => decodeURIComponent(p)).join('/');
      const subpath = normalizeSubpath(rest);
      return {
        owner,
        repo,
        ref,
        subpath,
        kind: mode === 'blob' ? 'blob' : 'tree'
      };
    }

    const subpath = normalizeSubpath(parts.slice(2).map((p) => decodeURIComponent(p)).join('/'));
    return { owner, repo, subpath, kind: subpath ? 'tree' : 'repo' };
  }

  // Shorthand form: <owner>/<repo>[/<subpath>][@<ref>]
  let pathPart = trimmed.replace(/^\/+|\/+$/g, '');
  let ref: string | undefined;
  const atIdx = pathPart.lastIndexOf('@');
  if (atIdx > 0) {
    ref = pathPart.slice(atIdx + 1).trim();
    if (!ref || ref.includes('..')) {
      throw new Error(`Invalid branch or commit ref: "${ref}"`);
    }
    pathPart = pathPart.slice(0, atIdx).replace(/\/+$/, '');
  }

  const parts = pathPart.split('/').filter(Boolean);
  if (parts.length < 2) {
    throw new Error('Use owner/repo[/subpath][@ref] or a full github.com URL.');
  }
  const owner = assertSafeSegment(parts[0]!, 'owner');
  const repo = assertSafeSegment(parts[1]!.replace(/\.git$/i, ''), 'repository');
  const subpath = parts.length > 2 ? normalizeSubpath(parts.slice(2).join('/')) : undefined;
  return {
    owner,
    repo,
    ref,
    subpath,
    kind: subpath ? 'tree' : 'repo'
  };
}

export function classifyGitHubFile(path: string): 'pruv' | 'params' | 'opening' | null {
  if (path.endsWith('.pruv')) return 'pruv';
  if (path.endsWith('.params.json')) return 'params';
  if (path.endsWith('.opening.json')) return 'opening';
  return null;
}

export function isAllowedGitHubFile(
  path: string,
  subpath?: string,
  kind: 'repo' | 'tree' | 'blob' = 'tree'
): boolean {
  const cleanPath = path.replace(/^\/+/, '');
  if (!cleanPath) return false;

  const segments = cleanPath.split('/');
  if (segments.some((seg) => !seg || seg.startsWith('.') || seg === '..')) {
    return false;
  }

  if (subpath) {
    const cleanSub = subpath.replace(/^\/+|\/+$/g, '');
    if (kind === 'blob') {
      if (cleanPath !== cleanSub) return false;
    } else if (cleanPath !== cleanSub && !cleanPath.startsWith(`${cleanSub}/`)) {
      return false;
    }
  }

  return classifyGitHubFile(cleanPath) !== null;
}

export function filterGitTreeEntries(
  entries: GitTreeEntry[],
  subpath?: string,
  kind: 'repo' | 'tree' | 'blob' = 'tree',
  maxFiles = MAX_IMPORT_FILES,
  maxBytes = MAX_FILE_BYTES
): { files: GitHubPreviewFile[]; skippedOversized: number; truncatedCount: number } {
  const matched: GitHubPreviewFile[] = [];
  let skippedOversized = 0;

  for (const entry of entries) {
    if (entry.type !== 'blob') continue;
    if (!isAllowedGitHubFile(entry.path, subpath, kind)) continue;
    const size = typeof entry.size === 'number' ? entry.size : 0;
    if (size > maxBytes) {
      skippedOversized += 1;
      continue;
    }
    const fileKind = classifyGitHubFile(entry.path);
    if (!fileKind) continue;
    const parts = entry.path.split('/');
    matched.push({
      path: entry.path,
      name: parts[parts.length - 1] ?? entry.path,
      kind: fileKind,
      size
    });
  }

  matched.sort((a, b) => a.path.localeCompare(b.path));
  const truncatedCount = matched.length > maxFiles ? matched.length - maxFiles : 0;
  return {
    files: matched.slice(0, maxFiles),
    skippedOversized,
    truncatedCount
  };
}

export function formatGitHubError(status: number, headers?: Headers | null, detail?: string): string {
  if (status === 404) {
    return 'GitHub returned 404: repository, branch/ref, or path was not found.';
  }
  if (status === 403 || status === 429) {
    const remaining = headers?.get('x-ratelimit-remaining');
    const reset = headers?.get('x-ratelimit-reset');
    if (status === 429 || remaining === '0' || (detail && /rate limit/i.test(detail))) {
      let resetNote = '';
      if (reset && /^\d+$/.test(reset)) {
        const dt = new Date(Number(reset) * 1000);
        resetNote = ` Resets around ${dt.toLocaleTimeString()}.`;
      }
      return `GitHub API rate limit exceeded (${status}).${resetNote} Add an optional in-memory GitHub PAT to raise your quota.`;
    }
    return `GitHub returned 403 Forbidden${detail ? `: ${detail}` : ''}. If this is a private repo or rate limit, provide an in-memory PAT.`;
  }
  return `GitHub API error (${status})${detail ? `: ${detail}` : ''}`;
}

function makeHeaders(token?: string): Record<string, string> {
  const headers: Record<string, string> = {
    Accept: 'application/vnd.github+json'
  };
  const trimmed = token?.trim();
  if (trimmed) {
    headers.Authorization = `Bearer ${trimmed}`;
  }
  return headers;
}

export async function fetchGitHubPreview(
  input: string | GitHubTarget,
  options: { token?: string; fetchFn?: typeof fetch } = {}
): Promise<GitHubPreviewResult> {
  const target = typeof input === 'string' ? parseGitHubTarget(input) : input;
  const doFetch = options.fetchFn ?? fetch;
  const headers = makeHeaders(options.token);

  let ref = target.ref;
  if (!ref) {
    const repoRes = await doFetch(
      `https://api.github.com/repos/${encodeURIComponent(target.owner)}/${encodeURIComponent(target.repo)}`,
      { headers }
    );
    if (!repoRes.ok) {
      let message = '';
      try {
        const errJson = (await repoRes.json()) as { message?: string };
        message = errJson.message ?? '';
      } catch {
        // ignore
      }
      throw new Error(formatGitHubError(repoRes.status, repoRes.headers, message));
    }
    const repoData = (await repoRes.json()) as { default_branch?: string };
    ref = repoData.default_branch || 'main';
  }

  const treeUrl = `https://api.github.com/repos/${encodeURIComponent(target.owner)}/${encodeURIComponent(target.repo)}/git/trees/${encodeURIComponent(ref)}?recursive=1`;
  const treeRes = await doFetch(treeUrl, { headers });
  if (!treeRes.ok) {
    let message = '';
    try {
      const errJson = (await treeRes.json()) as { message?: string };
      message = errJson.message ?? '';
    } catch {
      // ignore
    }
    throw new Error(formatGitHubError(treeRes.status, treeRes.headers, message));
  }

  const treeData = (await treeRes.json()) as { tree?: GitTreeEntry[] };
  const entries = Array.isArray(treeData.tree) ? treeData.tree : [];
  const filtered = filterGitTreeEntries(entries, target.subpath, target.kind);

  return {
    owner: target.owner,
    repo: target.repo,
    ref,
    subpath: target.subpath,
    files: filtered.files,
    skippedOversized: filtered.skippedOversized,
    truncatedCount: filtered.truncatedCount
  };
}

function decodeBase64Utf8(b64: string): string {
  const cleaned = b64.replace(/\s+/g, '');
  if (typeof atob === 'function') {
    const binary = atob(cleaned);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i);
    }
    return new TextDecoder().decode(bytes);
  }
  return Buffer.from(cleaned, 'base64').toString('utf8');
}

export async function fetchGitHubFileContent(
  owner: string,
  repo: string,
  ref: string,
  filePath: string,
  options: { token?: string; fetchFn?: typeof fetch } = {}
): Promise<string> {
  const doFetch = options.fetchFn ?? fetch;
  const trimmedToken = options.token?.trim();

  if (trimmedToken) {
    const encodedPath = filePath.split('/').map(encodeURIComponent).join('/');
    const apiUrl = `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/contents/${encodedPath}?ref=${encodeURIComponent(ref)}`;
    const res = await doFetch(apiUrl, { headers: makeHeaders(trimmedToken) });
    if (!res.ok) {
      throw new Error(formatGitHubError(res.status, res.headers));
    }
    const data = (await res.json()) as { content?: string; encoding?: string; size?: number };
    if (typeof data.size === 'number' && data.size > MAX_FILE_BYTES) {
      throw new Error(`File "${filePath}" exceeds ${MAX_FILE_BYTES} bytes limit.`);
    }
    if (data.encoding === 'base64' && typeof data.content === 'string') {
      const text = decodeBase64Utf8(data.content);
      if (new TextEncoder().encode(text).byteLength > MAX_FILE_BYTES) {
        throw new Error(`File "${filePath}" exceeds ${MAX_FILE_BYTES} bytes limit.`);
      }
      return text;
    }
    throw new Error(`Unsupported GitHub contents response for "${filePath}".`);
  }

  const encodedPath = filePath.split('/').map(encodeURIComponent).join('/');
  const rawUrl = `https://raw.githubusercontent.com/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/${encodeURIComponent(ref)}/${encodedPath}`;
  const res = await doFetch(rawUrl);
  if (!res.ok) {
    throw new Error(formatGitHubError(res.status, res.headers));
  }
  const text = await res.text();
  if (new TextEncoder().encode(text).byteLength > MAX_FILE_BYTES) {
    throw new Error(`File "${filePath}" exceeds ${MAX_FILE_BYTES} bytes limit.`);
  }
  return text;
}

function parseParamsJson(raw: string): Record<string, string | boolean> {
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const out: Record<string, string | boolean> = {};
    for (const [k, v] of Object.entries(parsed)) {
      if (typeof v === 'string' || typeof v === 'boolean') {
        out[k] = v;
      } else if (typeof v === 'number' && Number.isSafeInteger(v)) {
        out[k] = String(v);
      }
    }
    return out;
  } catch {
    return {};
  }
}

export function importGitHubFilesIntoWorkspace(
  ws: WorkspaceState,
  files: ImportedGitHubFile[]
): { workspace: WorkspaceState; importedPruv: number; importedOpenings: number; lastFileId: string | null } {
  let next = ws;
  let importedPruv = 0;
  let importedOpenings = 0;
  let lastFileId: string | null = null;

  const paramsByStem = new Map<string, Record<string, string | boolean>>();
  for (const f of files) {
    if (f.kind === 'params') {
      const stem = f.name.replace(/\.params\.json$/, '');
      paramsByStem.set(stem, parseParamsJson(f.content));
    }
  }

  for (const f of files) {
    if (f.kind === 'pruv') {
      const stem = f.name.replace(/\.pruv$/, '');
      const matchedParams = paramsByStem.get(stem) ?? {};
      const added = addContractFile(next, f.name, f.content, 'budget', matchedParams);
      next = added.workspace;
      lastFileId = added.fileId;
      importedPruv += 1;
    } else if (f.kind === 'opening') {
      try {
        const parsed = JSON.parse(f.content) as Record<string, unknown>;
        if (typeof parsed.opening_hex === 'string') {
          next = saveOpeningArtifact(next, f.name, parsed.opening_hex, {
            address: typeof parsed.address === 'string' ? parsed.address : undefined,
            codeId: typeof parsed.code_id === 'string' ? parsed.code_id : undefined
          });
          importedOpenings += 1;
        }
      } catch {
        // Ignore unparseable opening json files
      }
    }
  }

  return { workspace: next, importedPruv, importedOpenings, lastFileId };
}
