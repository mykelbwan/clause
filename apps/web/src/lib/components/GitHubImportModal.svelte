<script lang="ts">
  import {
    OFFICIAL_EXAMPLES_PRESET,
    fetchGitHubFileContent,
    fetchGitHubPreview,
    type GitHubPreviewResult,
    type ImportedGitHubFile
  } from '$lib/github';

  interface Props {
    open: boolean;
    initialQuery?: string;
    onclose: () => void;
    onimport: (files: ImportedGitHubFile[], label: string) => void;
  }

  let { open, initialQuery = '', onclose, onimport }: Props = $props();

  let repoInput = $state('');
  let patInput = $state(''); // Strictly in-memory only — never persisted!
  let loading = $state(false);
  let importing = $state(false);
  let errorMsg = $state<string | null>(null);
  let preview = $state<GitHubPreviewResult | null>(null);
  let selectedPaths = $state<Record<string, boolean>>({});
  let autoFetchedQuery = '';

  $effect(() => {
    if (open && initialQuery && initialQuery !== autoFetchedQuery) {
      autoFetchedQuery = initialQuery;
      repoInput = initialQuery;
      void fetchPreview(initialQuery);
    }
  });

  const selectedCount = $derived(
    preview ? preview.files.filter((f) => selectedPaths[f.path]).length : 0
  );

  function formatBytes(bytes: number): string {
    if (bytes < 1024) return `${bytes} B`;
    return `${(bytes / 1024).toFixed(1)} KiB`;
  }

  async function fetchPreview(queryOverride?: string) {
    const query = (queryOverride ?? repoInput).trim();
    if (!query) {
      errorMsg = 'Enter a GitHub URL or owner/repo shorthand.';
      return;
    }
    errorMsg = null;
    loading = true;
    preview = null;
    selectedPaths = {};
    try {
      const result = await fetchGitHubPreview(query, {
        token: patInput.trim() || undefined
      });
      preview = result;
      const initial: Record<string, boolean> = {};
      for (const f of result.files) {
        initial[f.path] = true;
      }
      selectedPaths = initial;
    } catch (err) {
      errorMsg = err instanceof Error ? err.message : 'Failed to fetch repository tree from GitHub.';
    } finally {
      loading = false;
    }
  }

  async function importSelected() {
    if (!preview) return;
    const chosen = preview.files.filter((f) => selectedPaths[f.path]);
    if (chosen.length === 0) return;

    errorMsg = null;
    importing = true;
    try {
      const token = patInput.trim() || undefined;
      const imported: ImportedGitHubFile[] = [];
      for (const f of chosen) {
        const content = await fetchGitHubFileContent(preview.owner, preview.repo, preview.ref, f.path, {
          token
        });
        imported.push({
          path: f.path,
          name: f.name,
          kind: f.kind,
          content
        });
      }
      onimport(imported, `${preview.owner}/${preview.repo}@${preview.ref}`);
      onclose();
    } catch (err) {
      errorMsg = err instanceof Error ? err.message : 'Failed to download selected files from GitHub.';
    } finally {
      importing = false;
    }
  }

  function setAllSelected(value: boolean) {
    if (!preview) return;
    const next: Record<string, boolean> = {};
    for (const f of preview.files) next[f.path] = value;
    selectedPaths = next;
  }
</script>

{#if open}
  <div
    class="fixed inset-0 z-50 bg-black/65 backdrop-blur-xs flex items-center justify-center p-3 sm:p-4"
    role="dialog"
    aria-modal="true"
    aria-label="Import from GitHub"
    onclick={(e) => {
      if (e.target === e.currentTarget) onclose();
    }}
    onkeydown={(e) => {
      if (e.key === 'Escape') onclose();
    }}
    tabindex="-1"
  >
    <div
      data-testid="github-import-modal"
      class="clause-card w-full max-w-xl max-h-[90vh] rounded-xl bg-panel border border-hairlineHover shadow-[0_24px_60px_rgba(0,0,0,0.68)] flex flex-col overflow-hidden text-[#F1F5F9]"
    >
      <div class="shrink-0 px-4 py-3 bg-elevated border-b border-hairline flex items-center justify-between gap-2">
        <div class="min-w-0">
          <h2 class="text-sm font-semibold tracking-tight">Import from GitHub</h2>
          <p class="text-[11px] font-mono text-[#64748B] truncate">
            Direct browser fetch — never proxied through the compiler API
          </p>
        </div>
        <button
          type="button"
          data-testid="btn-close-gh-modal"
          onclick={onclose}
          class="px-2 py-1 rounded text-xs font-mono text-[#9CA3AF] hover:text-[#F3F4F6] hover:bg-obsidian transition cursor-pointer"
        >
          Close ✕
        </button>
      </div>

      <div class="flex-1 overflow-auto p-4 space-y-3 text-xs">
        <form
          onsubmit={(e) => {
            e.preventDefault();
            void fetchPreview();
          }}
          class="space-y-2"
        >
          <label for="gh-repo-input" class="block text-[10.5px] font-mono uppercase tracking-wider text-[#9CA3AF]">
            GitHub URL or Shorthand
          </label>
          <div class="flex flex-col sm:flex-row gap-2">
            <input
              id="gh-repo-input"
              data-testid="gh-repo-input"
              type="text"
              bind:value={repoInput}
              placeholder="owner/repo[/path][@ref] or https://github.com/..."
              class="flex-1 min-w-0 bg-obsidian border border-hairline focus:border-amberAccent rounded-md px-2.5 py-2 text-xs font-mono text-[#F3F4F6] focus:outline-none"
            />
            <button
              type="submit"
              data-testid="btn-gh-fetch"
              disabled={loading}
              class="clause-btn-primary px-3 py-2 rounded-md text-xs font-mono font-semibold disabled:opacity-60 text-[#090B0E] cursor-pointer shrink-0"
            >
              {loading ? 'Fetching…' : 'Fetch Files'}
            </button>
          </div>
          <button
            type="button"
            data-testid="btn-gh-official-preset"
            onclick={() => {
              repoInput = OFFICIAL_EXAMPLES_PRESET;
              void fetchPreview(OFFICIAL_EXAMPLES_PRESET);
            }}
            class="w-full sm:w-auto px-2.5 py-1.5 rounded-md text-[11px] font-mono bg-elevated hover:bg-[#1E242E] text-cyanCtx border border-cyanCtx/30 transition cursor-pointer text-left"
          >
            Load Official ignotusnemo/parano1d Examples
          </button>
        </form>

        <div class="space-y-1">
          <label for="gh-pat-input" class="block text-[10.5px] font-mono uppercase tracking-wider text-[#9CA3AF]">
            Optional GitHub PAT <span class="text-[#64748B] normal-case">(in-memory only — never saved)</span>
          </label>
          <input
            id="gh-pat-input"
            data-testid="gh-pat-input"
            type="password"
            autocomplete="off"
            bind:value={patInput}
            placeholder="ghp_... (optional, raises rate limit from 60 to 5,000 req/hr)"
            class="w-full bg-obsidian border border-hairline focus:border-cyanCtx rounded-md px-2.5 py-1.5 text-xs font-mono text-[#F3F4F6] focus:outline-none"
          />
        </div>

        {#if errorMsg}
          <div
            data-testid="gh-error"
            class="p-2.5 rounded-md bg-crimsonErr/15 border border-crimsonErr/40 font-mono text-[11px] text-crimsonErr"
          >
            {errorMsg}
          </div>
        {/if}

        {#if preview}
          <div data-testid="gh-preview-box" class="rounded-lg border border-hairline bg-obsidian overflow-hidden">
            <div class="px-3 py-2 bg-elevated/80 border-b border-hairline flex flex-wrap items-center justify-between gap-2">
              <span class="font-mono text-[11px] text-[#D1D5DB] truncate">
                {preview.owner}/{preview.repo} <span class="text-cyanCtx">@{preview.ref}</span>
                {#if preview.subpath}
                  <span class="text-[#64748B]">/{preview.subpath}</span>
                {/if}
              </span>
              <div class="flex items-center gap-2 font-mono text-[10.5px]">
                <button
                  type="button"
                  onclick={() => setAllSelected(true)}
                  class="text-amberAccent hover:underline cursor-pointer"
                >
                  All
                </button>
                <button
                  type="button"
                  onclick={() => setAllSelected(false)}
                  class="text-[#9CA3AF] hover:underline cursor-pointer"
                >
                  None
                </button>
              </div>
            </div>

            {#if preview.files.length === 0}
              <div class="p-4 text-center font-mono text-[11px] text-[#64748B]">
                No matching .pruv, *.params.json, or *.opening.json files found.
              </div>
            {:else}
              <div class="max-h-56 overflow-auto divide-y divide-hairline/50">
                {#each preview.files as file (file.path)}
                  <label class="flex items-center justify-between gap-2 px-3 py-2 hover:bg-elevated/50 cursor-pointer">
                    <span class="flex items-center gap-2 min-w-0">
                      <input
                        type="checkbox"
                        data-testid={`gh-check-${file.name}`}
                        bind:checked={selectedPaths[file.path]}
                        class="accent-amber-500 cursor-pointer shrink-0"
                      />
                      <span class="font-mono text-[11px] text-[#F3F4F6] truncate" title={file.path}>
                        {file.path}
                      </span>
                    </span>
                    <span class="flex items-center gap-2 shrink-0 font-mono text-[10px]">
                      <span
                        class="px-1.5 py-0.5 rounded border {file.kind === 'pruv'
                          ? 'bg-amberAccent/10 text-amberAccent border-amberAccent/30'
                          : file.kind === 'params'
                            ? 'bg-cyanCtx/10 text-cyanCtx border-cyanCtx/30'
                            : 'bg-emeraldOk/10 text-emeraldOk border-emeraldOk/30'}"
                      >
                        {file.kind}
                      </span>
                      <span class="text-[#64748B] tabular">{formatBytes(file.size)}</span>
                    </span>
                  </label>
                {/each}
              </div>
            {/if}

            {#if preview.skippedOversized > 0 || preview.truncatedCount > 0}
              <div class="px-3 py-1.5 bg-amberAccent/10 border-t border-amberAccent/25 font-mono text-[10px] text-amberAccent">
                {#if preview.skippedOversized > 0}
                  Skipped {preview.skippedOversized} file(s) &gt; 128 KiB.
                {/if}
                {#if preview.truncatedCount > 0}
                  Showing first 25 files ({preview.truncatedCount} additional match(es) omitted).
                {/if}
              </div>
            {/if}
          </div>
        {/if}
      </div>

      <div class="shrink-0 px-4 py-3 bg-elevated border-t border-hairline flex items-center justify-between gap-2">
        <span class="text-[10.5px] font-mono text-[#64748B]">
          Max 25 files · 128 KiB/file · Hidden dirs skipped
        </span>
        <button
          type="button"
          data-testid="btn-gh-import-selected"
          disabled={importing || !preview || selectedCount === 0}
          onclick={() => void importSelected()}
          class="px-3.5 py-1.5 rounded-md text-xs font-mono font-semibold bg-emeraldOk hover:bg-emerald-400 disabled:opacity-40 disabled:cursor-not-allowed text-[#0B0D10] transition cursor-pointer shrink-0"
        >
          {importing ? 'Importing…' : `Import Selected (${selectedCount})`}
        </button>
      </div>
    </div>
  </div>
{/if}
