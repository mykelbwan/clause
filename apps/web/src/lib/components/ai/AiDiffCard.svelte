<script lang="ts">
  import type { VerifyLoopProgress, VerifyLoopResult } from '$lib/ai';

  interface Props {
    result: VerifyLoopResult | null;
    progress?: VerifyLoopProgress | null;
    originalParams?: Record<string, string>;
    applied?: boolean;
    onApply?: () => void;
    onRevert?: () => void;
  }

  let {
    result,
    progress = null,
    originalParams = {},
    applied = false,
    onApply,
    onRevert
  }: Props = $props();

  let trailOpen = $state(false);

  const verification = $derived(result?.verification ?? null);
  const diff = $derived(result?.diff ?? null);
  const attempts = $derived(result?.attempts ?? []);

  const failCount = $derived(verification?.highAuditCount ?? 0);
  const warnCount = $derived(
    verification?.auditFindings.filter((f) => f.status === 'WARN').length ?? 0
  );
  const hasAuditFindings = $derived((verification?.auditFindings.length ?? 0) > 0);
  const isOffline = $derived(Boolean(verification?.offlineFallback || verification?.z3Status === 'offline'));

  const canApplyVerified = $derived(
    !applied &&
      result !== null &&
      result.status === 'verified' &&
      (result.proposedSource !== null ||
        (result.paramsPatch !== null && result.paramsPatchError === null))
  );

  const canApplyUnverified = $derived(
    !applied &&
      result !== null &&
      result.status === 'unverified' &&
      result.proposedSource !== null
  );

  const paramsPatchEntries = $derived(
    result?.paramsPatch ? Object.entries(result.paramsPatch) : []
  );

  const counterexampleEntries = $derived.by(() => {
    const cx = verification?.z3Counterexample;
    if (!cx || typeof cx !== 'object' || Array.isArray(cx)) return [];
    return Object.entries(cx as Record<string, unknown>)
      .slice(0, 8)
      .map(([k, v]) => [k, typeof v === 'string' ? v : JSON.stringify(v)] as const);
  });

  function z3Badge(): { label: string; cls: string } {
    const status = verification?.z3Status;
    if (isOffline || status === 'offline') {
      return {
        label: 'Unverified (API offline)',
        cls: 'bg-amberAccent/15 text-amberAccent border-amberAccent/40'
      };
    }
    if (status === 'proved') {
      return {
        label: 'Z3 Proved',
        cls: 'bg-emeraldOk/15 text-emeraldOk border-emeraldOk/35'
      };
    }
    if (status === 'counterexample') {
      return {
        label: 'Z3 Counterexample',
        cls: 'bg-crimsonErr/15 text-crimsonErr border-crimsonErr/40'
      };
    }
    if (status === 'infeasible') {
      return {
        label: 'Z3 Infeasible',
        cls: 'bg-amberAccent/15 text-amberAccent border-amberAccent/40'
      };
    }
    if (status === 'unknown') {
      return {
        label: 'Z3 Inconclusive',
        cls: 'bg-amberAccent/15 text-amberAccent border-amberAccent/40'
      };
    }
    return {
      label: 'Z3 Skipped',
      cls: 'bg-elevated text-[#94A3B8] border-hairline'
    };
  }

  function attemptLabel(idx: number, total: number): string {
    if (idx === 0) return 'Attempt 0 (initial)';
    return `Repair ${idx}/${Math.max(1, total - 1)}`;
  }
</script>

{#if result}
  <div
    data-testid="ai-diff-card"
    class="clause-card rounded-lg border overflow-hidden {result.status === 'verified'
      ? 'border-emeraldOk/35 bg-obsidian/90'
      : 'border-amberAccent/35 bg-obsidian/90'}"
  >
    <!-- Header & Verification Badges -->
    <div class="px-3 py-2 bg-[#10141C] border-b border-hairline flex flex-wrap items-center justify-between gap-2">
      <div class="flex flex-wrap items-center gap-1.5 min-w-0">
        {#if verification && !isOffline}
          <span
            data-testid="ai-badge-compile"
            class="inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-mono font-semibold border {verification.compileOk
              ? 'bg-emeraldOk/15 text-emeraldOk border-emeraldOk/35'
              : 'bg-crimsonErr/15 text-crimsonErr border-crimsonErr/40'}"
          >
            {verification.compileOk ? 'Compiled' : 'Compile Error'}
          </span>
        {/if}

        {#if verification}
          {@const zb = z3Badge()}
          <span
            data-testid="ai-badge-z3"
            class="inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-mono font-semibold border {zb.cls}"
          >
            {zb.label}
          </span>
        {/if}

        {#if verification && !isOffline && (verification.compileOk || hasAuditFindings)}
          {#if failCount === 0 && warnCount === 0}
            <span
              data-testid="ai-badge-audit"
              class="inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-mono font-semibold border {hasAuditFindings
                ? 'bg-emeraldOk/15 text-emeraldOk border-emeraldOk/35'
                : 'bg-elevated text-[#94A3B8] border-hairline'}"
            >
              {hasAuditFindings ? 'Audit Clean' : 'Audit N/A'}
            </span>
          {:else}
            <span
              data-testid="ai-badge-audit"
              class="inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-mono font-semibold border {failCount > 0
                ? 'bg-crimsonErr/15 text-crimsonErr border-crimsonErr/40'
                : 'bg-amberAccent/15 text-amberAccent border-amberAccent/40'}"
            >
              Audit: {failCount} FAIL · {warnCount} WARN
            </span>
          {/if}
        {/if}
      </div>

      {#if diff}
        <span class="text-[10px] font-mono tabular shrink-0 text-[#64748B]">
          <span class="text-emeraldOk">+{diff.addedCount}</span>
          <span class="mx-1">/</span>
          <span class="text-crimsonErr">-{diff.removedCount}</span>
        </span>
      {/if}
    </div>

    <div class="p-3 space-y-2.5">
      <!-- Explanation -->
      {#if result.explanation}
        <p class="text-[12px] text-[#E2E8F0] leading-relaxed whitespace-pre-wrap break-words">
          {result.explanation}
        </p>
      {/if}

      <!-- Offline / Compile / Z3 Error Summary -->
      {#if verification && (isOffline || (!verification.compileOk && verification.compileErrors.length > 0) || verification.z3Status === 'counterexample' || verification.z3Status === 'infeasible')}
        <div
          class="rounded-md border px-2.5 py-2 space-y-1 text-[10.5px] font-mono {isOffline || verification.z3Status === 'infeasible'
            ? 'border-amberAccent/35 bg-amberAccent/[0.06] text-amberAccent'
            : 'border-crimsonErr/35 bg-crimsonErr/[0.07] text-[#FCA5A5]'}"
        >
          {#if isOffline}
            <div>{verification.z3Summary ?? 'Verification API is offline; patch could not be compiled or verified by Z3.'}</div>
          {:else if !verification.compileOk}
            {#each verification.compileErrors as err}
              <div class="break-words">{err}</div>
            {/each}
          {:else if verification.z3Summary}
            <div>{verification.z3Summary}</div>
          {/if}
          {#if counterexampleEntries.length > 0}
            <div class="flex flex-wrap gap-1.5 pt-1">
              {#each counterexampleEntries as [k, v]}
                <span class="px-1.5 py-0.5 rounded bg-obsidian/80 border border-crimsonErr/25 text-[10px] tabular">
                  <span class="text-[#94A3B8]">{k}=</span><span class="text-[#F1F5F9]">{v}</span>
                </span>
              {/each}
            </div>
          {/if}
        </div>
      {/if}

      <!-- Fail-Closed Params Patch Error -->
      {#if result.paramsPatchError}
        <div
          data-testid="ai-params-error"
          class="rounded-md border border-crimsonErr/45 bg-crimsonErr/[0.08] px-2.5 py-2 text-[10.5px] font-mono text-[#FCA5A5] break-words"
        >
          <span class="font-semibold text-crimsonErr">Blocked invalid params patch:</span>
          {result.paramsPatchError}
        </div>
      {/if}

      <!-- Collapsible Verification Trail -->
      {#if attempts.length > 1}
        <div class="rounded-md border border-hairline bg-[#0B0E14] overflow-hidden">
          <button
            type="button"
            data-testid="btn-ai-toggle-trail"
            onclick={() => (trailOpen = !trailOpen)}
            aria-expanded={trailOpen}
            class="w-full px-2.5 py-1.5 flex items-center justify-between text-[10.5px] font-mono text-[#94A3B8] hover:text-[#E2E8F0] hover:bg-elevated/40 transition cursor-pointer"
          >
            <span>Verification Trail ({attempts.length} attempts)</span>
            <span>{trailOpen ? '▾' : '▸'}</span>
          </button>

          {#if trailOpen}
            <div class="border-t border-hairline divide-y divide-hairline/70">
              {#each attempts as att (att.attempt)}
                <div class="px-2.5 py-2 space-y-1 text-[10.5px] font-mono">
                  <div class="flex items-center justify-between gap-2">
                    <span class="text-[#CBD5E1] font-medium">
                      {attemptLabel(att.attempt, attempts.length)}
                    </span>
                    <span
                      class="px-1.5 py-0.5 rounded text-[9.5px] font-semibold border {att.passed
                        ? 'bg-emeraldOk/15 text-emeraldOk border-emeraldOk/35'
                        : 'bg-crimsonErr/15 text-crimsonErr border-crimsonErr/35'}"
                    >
                      {att.passed ? 'PASS' : 'FAILED'}
                    </span>
                  </div>
                  {#if att.failureReason}
                    <p class="text-[#FCA5A5] break-words leading-snug">{att.failureReason}</p>
                  {:else}
                    <p class="text-emeraldOk/90 leading-snug">
                      Compiled and proved by Z3{att.highAuditCount > 0 ? ` (${att.highAuditCount} audit FAIL)` : ''}.
                    </p>
                  {/if}
                </div>
              {/each}
            </div>
          {/if}
        </div>
      {/if}

      <!-- Unified Line Diff Viewer -->
      {#if diff && diff.lines.length > 0}
        <div
          data-testid="ai-line-diff"
          class="rounded-md border border-hairline bg-[#080B10] overflow-hidden"
        >
          <div class="px-2.5 py-1 bg-[#0E1219] border-b border-hairline flex items-center justify-between text-[10px] font-mono text-[#64748B]">
            <span>{diff.hasChanges ? 'Unified Diff (.pruv)' : 'No source changes'}</span>
            <span class="tabular">
              <span class="text-emeraldOk">+{diff.addedCount}</span>
              {' '}
              <span class="text-crimsonErr">-{diff.removedCount}</span>
            </span>
          </div>
          <div class="overflow-x-auto max-h-64 overflow-y-auto font-mono text-[11px] leading-[1.45] tabular">
            <table class="w-full border-collapse">
              <tbody>
                {#each diff.lines as line, i (i)}
                  <tr
                    class={line.type === 'added'
                      ? 'bg-emeraldOk/[0.11] text-[#D1FAE5]'
                      : line.type === 'removed'
                        ? 'bg-crimsonErr/[0.11] text-[#FECACA]'
                        : 'text-[#94A3B8]'}
                  >
                    <td class="select-none w-8 px-1.5 py-0 text-right text-[10px] text-[#4D586B] border-r border-hairline/50">
                      {line.oldLine ?? ''}
                    </td>
                    <td class="select-none w-8 px-1.5 py-0 text-right text-[10px] text-[#4D586B] border-r border-hairline/50">
                      {line.newLine ?? ''}
                    </td>
                    <td
                      class="select-none w-5 pl-1.5 pr-1 py-0 text-center font-semibold {line.type === 'added'
                        ? 'text-emeraldOk'
                        : line.type === 'removed'
                          ? 'text-crimsonErr'
                          : 'text-[#3F4859]'}"
                    >
                      {line.type === 'added' ? '+' : line.type === 'removed' ? '-' : ' '}
                    </td>
                    <td class="pr-3 py-0 whitespace-pre">{line.text || ' '}</td>
                  </tr>
                {/each}
              </tbody>
            </table>
          </div>
        </div>
      {/if}

      <!-- Canonical Params Patch Table -->
      {#if paramsPatchEntries.length > 0}
        <div
          data-testid="ai-params-patch"
          class="rounded-md border border-hairline bg-[#0B0E14] overflow-hidden"
        >
          <div class="px-2.5 py-1 bg-[#0E1219] border-b border-hairline text-[10px] font-mono text-[#64748B]">
            Parameter Patch (canonical decimal strings)
          </div>
          <div class="overflow-x-auto">
            <table class="w-full text-left border-collapse font-mono text-[10.5px] tabular">
              <thead class="text-[9.5px] uppercase tracking-wider text-[#5B677D] border-b border-hairline/60">
                <tr>
                  <th class="px-2.5 py-1">Param</th>
                  <th class="px-2.5 py-1">Old</th>
                  <th class="px-2.5 py-1">New</th>
                </tr>
              </thead>
              <tbody class="divide-y divide-hairline/50">
                {#each paramsPatchEntries as [key, newVal] (key)}
                  <tr>
                    <td class="px-2.5 py-1 text-cyanCtx">{key}</td>
                    <td class="px-2.5 py-1 text-[#64748B] truncate max-w-[160px]" title={originalParams[key] ?? '(unset)'}>
                      {originalParams[key] ?? '(unset)'}
                    </td>
                    <td class="px-2.5 py-1 text-emeraldOk truncate max-w-[180px]" title={newVal}>
                      {newVal}
                    </td>
                  </tr>
                {/each}
              </tbody>
            </table>
          </div>
        </div>
      {/if}

      <!-- Safe Apply / Revert Controls -->
      {#if applied || canApplyVerified || canApplyUnverified}
        <div class="pt-1 flex flex-wrap items-center justify-between gap-2 border-t border-hairline/70">
          {#if applied}
            <div class="flex items-center gap-2">
              <span
                data-testid="ai-applied-badge"
                class="inline-flex items-center px-2 py-0.5 rounded text-[10.5px] font-mono font-semibold bg-emeraldOk/15 text-emeraldOk border border-emeraldOk/35"
              >
                Applied
              </span>
              <span class="text-[10.5px] text-[#64748B]">Editor updated from this proposal.</span>
            </div>
            {#if onRevert}
              <button
                type="button"
                data-testid="btn-ai-revert-patch"
                onclick={onRevert}
                class="clause-btn-secondary px-2.5 py-1 rounded text-[11px] font-mono bg-elevated hover:bg-[#1B222F] text-[#E2E8F0] border border-hairline hover:border-hairlineHover cursor-pointer"
              >
                Revert
              </button>
            {/if}
          {:else if canApplyVerified && onApply}
            <span class="text-[10.5px] text-[#64748B]">
              Verified patch ready. Never auto-applied.
            </span>
            <button
              type="button"
              data-testid="btn-ai-apply-diff"
              onclick={onApply}
              class="clause-btn-primary px-3 py-1 rounded text-[11px] font-semibold text-[#090B0E] cursor-pointer"
            >
              Apply Diff
            </button>
          {:else if canApplyUnverified && onApply}
            <span class="text-[10.5px] font-mono text-amberAccent/90">
              {isOffline
                ? 'API offline — uncompiled & unverified.'
                : 'Did not pass compile/Z3 checks.'}
            </span>
            <button
              type="button"
              data-testid="btn-ai-apply-unverified"
              onclick={onApply}
              class="clause-btn-secondary px-2.5 py-1 rounded text-[11px] font-mono font-medium bg-amberAccent/15 hover:bg-amberAccent/25 text-amberAccent border border-amberAccent/50 cursor-pointer"
            >
              Apply Anyway (Unverified)
            </button>
          {/if}
        </div>
      {/if}
    </div>
  </div>
{:else if progress}
  <div class="rounded-md border border-hairline bg-obsidian/80 px-3 py-2 text-[11px] font-mono text-[#CBD5E1]">
    {progress.message}
  </div>
{/if}
