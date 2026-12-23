import { describe, expect, it } from 'vitest';
import {
  MAX_FILE_BYTES,
  MAX_IMPORT_FILES,
  fetchGitHubFileContent,
  fetchGitHubPreview,
  filterGitTreeEntries,
  formatGitHubError,
  importGitHubFilesIntoWorkspace,
  isAllowedGitHubFile,
  parseGitHubTarget
} from '../src/lib/github.js';
import { createDefaultWorkspace } from '../src/lib/workspace.js';

describe('GitHub URL parsing & filtering', () => {
  it('parses full repo, tree, blob URLs and owner/repo shorthand', () => {
    expect(parseGitHubTarget('https://github.com/ignotusnemo/parano1d')).toEqual({
      owner: 'ignotusnemo',
      repo: 'parano1d',
      kind: 'repo'
    });
    expect(
      parseGitHubTarget('https://github.com/ignotusnemo/parano1d/tree/main/noid_pruv/examples')
    ).toEqual({
      owner: 'ignotusnemo',
      repo: 'parano1d',
      ref: 'main',
      subpath: 'noid_pruv/examples',
      kind: 'tree'
    });
    expect(
      parseGitHubTarget('https://github.com/ignotusnemo/parano1d/blob/dev/noid_pruv/examples/budget.pruv')
    ).toEqual({
      owner: 'ignotusnemo',
      repo: 'parano1d',
      ref: 'dev',
      subpath: 'noid_pruv/examples/budget.pruv',
      kind: 'blob'
    });
    expect(parseGitHubTarget('ignotusnemo/parano1d/noid_pruv/examples@6a483f5')).toEqual({
      owner: 'ignotusnemo',
      repo: 'parano1d',
      ref: '6a483f5',
      subpath: 'noid_pruv/examples',
      kind: 'tree'
    });
    expect(parseGitHubTarget('ignotusnemo/parano1d')).toEqual({
      owner: 'ignotusnemo',
      repo: 'parano1d',
      ref: undefined,
      subpath: undefined,
      kind: 'repo'
    });
  });

  it('rejects non-github hosts, malformed inputs, and path traversal', () => {
    expect(() => parseGitHubTarget('https://evil.com/owner/repo')).toThrow(/github\.com/);
    expect(() => parseGitHubTarget('owner')).toThrow();
    expect(() => parseGitHubTarget('owner/repo/../secret')).toThrow(/Invalid path segment/);
    expect(() => parseGitHubTarget('https://github.com/owner/repo/tree/main/../../etc')).toThrow();
  });

  it('filters strictly to .pruv, *.params.json, *.opening.json and skips hidden dirs', () => {
    expect(isAllowedGitHubFile('noid_pruv/examples/budget.pruv', 'noid_pruv/examples')).toBe(true);
    expect(isAllowedGitHubFile('noid_pruv/examples/budget.params.json', 'noid_pruv/examples')).toBe(true);
    expect(isAllowedGitHubFile('noid_pruv/examples/budget.opening.json', 'noid_pruv/examples')).toBe(true);
    expect(isAllowedGitHubFile('noid_pruv/examples/README.md', 'noid_pruv/examples')).toBe(false);
    expect(isAllowedGitHubFile('.git/budget.pruv')).toBe(false);
    expect(isAllowedGitHubFile('noid_pruv/.hidden/test.pruv')).toBe(false);
    expect(isAllowedGitHubFile('other/budget.pruv', 'noid_pruv/examples')).toBe(false);
    expect(
      isAllowedGitHubFile('noid_pruv/examples/budget.pruv', 'noid_pruv/examples/budget.pruv', 'blob')
    ).toBe(true);
    expect(
      isAllowedGitHubFile('noid_pruv/examples/other.pruv', 'noid_pruv/examples/budget.pruv', 'blob')
    ).toBe(false);
  });

  it('enforces max 25 files and max 128 KiB per file', () => {
    const entries = Array.from({ length: MAX_IMPORT_FILES + 5 }, (_, i) => ({
      path: `contracts/c${String(i).padStart(2, '0')}.pruv`,
      type: 'blob',
      size: 100
    }));
    entries.push({ path: 'contracts/huge.pruv', type: 'blob', size: MAX_FILE_BYTES + 1 });
    entries.push({ path: 'contracts/dir', type: 'tree', size: 0 });
    entries.push({ path: '.github/ignore.pruv', type: 'blob', size: 50 });

    const filtered = filterGitTreeEntries(entries, 'contracts');
    expect(filtered.files).toHaveLength(MAX_IMPORT_FILES);
    expect(filtered.skippedOversized).toBe(1);
    expect(filtered.truncatedCount).toBe(5);
  });

  it('formats 403/429 rate-limit and 404 errors clearly', () => {
    const headers403 = new Headers({
      'x-ratelimit-remaining': '0',
      'x-ratelimit-reset': '1800000000'
    });
    expect(formatGitHubError(403, headers403)).toMatch(/rate limit exceeded/i);
    expect(formatGitHubError(429, new Headers())).toMatch(/rate limit exceeded/i);
    expect(formatGitHubError(404)).toMatch(/404.*not found/i);
  });

  it('resolves default branch, fetches single recursive tree, and imports into workspace', async () => {
    const calls: string[] = [];
    const mockFetch = (async (url: string | URL | Request, init?: RequestInit) => {
      const u = String(url);
      calls.push(u);
      const auth = (init?.headers as Record<string, string> | undefined)?.Authorization;
      expect(auth).toBe('Bearer test_pat_memory_only');

      if (u === 'https://api.github.com/repos/ignotusnemo/parano1d') {
        return new Response(JSON.stringify({ default_branch: 'main' }), { status: 200 });
      }
      if (u.includes('/git/trees/main?recursive=1')) {
        return new Response(
          JSON.stringify({
            tree: [
              { path: 'noid_pruv/examples/budget.pruv', type: 'blob', size: 300 },
              { path: 'noid_pruv/examples/budget.params.json', type: 'blob', size: 60 },
              { path: 'noid_pruv/examples/README.md', type: 'blob', size: 50 }
            ]
          }),
          { status: 200 }
        );
      }
      if (u.includes('/contents/noid_pruv/examples/budget.pruv')) {
        const content = Buffer.from('contract Budget {}').toString('base64');
        return new Response(JSON.stringify({ encoding: 'base64', content, size: 18 }), {
          status: 200
        });
      }
      return new Response('not found', { status: 404 });
    }) as typeof fetch;

    const preview = await fetchGitHubPreview('ignotusnemo/parano1d/noid_pruv/examples', {
      token: 'test_pat_memory_only',
      fetchFn: mockFetch
    });
    expect(preview.ref).toBe('main');
    expect(preview.files.map((f) => f.name)).toEqual(['budget.params.json', 'budget.pruv']);
    expect(calls).toHaveLength(2);

    const fileText = await fetchGitHubFileContent(
      preview.owner,
      preview.repo,
      preview.ref,
      'noid_pruv/examples/budget.pruv',
      { token: 'test_pat_memory_only', fetchFn: mockFetch }
    );
    expect(fileText).toBe('contract Budget {}');

    const ws = createDefaultWorkspace();
    const res = importGitHubFilesIntoWorkspace(ws, [
      {
        path: 'noid_pruv/examples/demo.pruv',
        name: 'demo.pruv',
        kind: 'pruv',
        content: 'contract Demo {}'
      },
      {
        path: 'noid_pruv/examples/demo.params.json',
        name: 'demo.params.json',
        kind: 'params',
        content: JSON.stringify({ budget: '10000000' })
      }
    ]);
    expect(res.importedPruv).toBe(1);
    const added = res.workspace.files.find((f) => f.name === 'demo.pruv');
    expect(added).toBeTruthy();
    const prof = res.workspace.profiles.find((p) => p.id === added?.activeProfileId);
    expect(prof?.params.budget).toBe('10000000');
  });
});
