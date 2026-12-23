<script lang="ts">
  import type { AuditStatus, CallContext, SecurityAuditReport } from '@clause/abi3';

  interface Props {
    open: boolean;
    report: SecurityAuditReport | null;
    sourceLabel: string;
    onclose: () => void;
    onopendebugger: (ctx: CallContext) => void;
  }

  let { open, report, sourceLabel, onclose, onopendebugger }: Props = $props();

  function badgeClass(status: AuditStatus): string {
    if (status === 'PASS') return 'bg-emeraldOk/15 text-emeraldOk border-emeraldOk/35';
    if (status === 'WARN') return 'bg-amberAccent/15 text-amberAccent border-amberAccent/40';
    return 'bg-crimsonErr/15 text-crimsonErr border-crimsonErr/40';
  }
</script>

{#if open && report}
  <div
    class="fixed inset-0 z-50 bg-black/60 backdrop-blur-xs flex justify-end"
    role="dialog"
    aria-modal="true"
    aria-label="Security & Boundary Audit Report"
  >
    <div
      data-testid="security-audit-drawer"
      class="clause-card w-full max-w-xl h-full bg-panel border-l border-hairlineHover shadow-[0_0_60px_rgba(0,0,0,0.6)] flex flex-col overflow-hidden"
    >
      <div class="shrink-0 px-4 py-3 bg-elevated border-b border-hairline flex items-center justify-between gap-2">
        <div class="min-w-0">
          <div class="flex items-center gap-2">
            <h2 class="text-sm font-semibold text-[#F3F4F6]">Security &amp; Boundary Audit</h2>
            <span
              data-testid="audit-overall-badge"
              class="text-[10px] font-mono font-semibold px-2 py-0.5 rounded border {badgeClass(report.overall)}"
            >
              {report.overall}
            </span>
          </div>
          <p class="text-[11px] font-mono text-[#64748B] truncate mt-0.5">
            {sourceLabel} · {report.passed} PASS · {report.warned} WARN · {report.failed} FAIL
          </p>
        </div>
        <button
          type="button"
          data-testid="btn-close-audit"
          onclick={onclose}
          class="px-2 py-1 rounded text-xs font-mono text-[#9CA3AF] hover:text-[#F3F4F6] hover:bg-obsidian border border-transparent hover:border-hairline transition cursor-pointer"
        >
          Close ✕
        </button>
      </div>

      <div class="flex-1 overflow-auto p-4 space-y-2.5">
        {#each report.findings as finding (finding.id)}
          <div
            data-testid={`audit-finding-${finding.id}`}
            class="clause-card rounded-lg border p-3.5 space-y-1.5 {finding.status === 'FAIL'
              ? 'border-crimsonErr/45 bg-crimsonErr/[0.08]'
              : finding.status === 'WARN'
                ? 'border-amberAccent/35 bg-amberAccent/[0.05]'
                : 'border-hairline bg-obsidian/80'}"
          >
            <div class="flex items-start justify-between gap-2">
              <div class="min-w-0">
                <span class="text-[9.5px] font-mono uppercase tracking-wider text-[#64748B] block">
                  {finding.category}
                </span>
                <span class="text-xs font-semibold text-[#F3F4F6]">{finding.title}</span>
              </div>
              <span class="shrink-0 text-[10px] font-mono font-semibold px-1.5 py-0.5 rounded border {badgeClass(finding.status)}">
                {finding.status}
              </span>
            </div>
            <p class="text-[11.5px] text-[#D1D5DB] leading-relaxed">{finding.summary}</p>
            <div class="flex flex-wrap items-center justify-between gap-2 pt-1">
              <span class="text-[10.5px] font-mono text-[#64748B] truncate max-w-[340px]" title={finding.detail}>
                {finding.detail}
              </span>
              {#if finding.debugContext}
                <button
                  type="button"
                  data-testid={`btn-audit-debug-${finding.id}`}
                  onclick={() => {
                    onopendebugger(finding.debugContext!);
                    onclose();
                  }}
                  class="text-[10.5px] font-mono text-amberAccent hover:text-amber-300 transition cursor-pointer shrink-0"
                >
                  Open Case in Debugger →
                </button>
              {/if}
            </div>
          </div>
        {/each}
      </div>
    </div>
  </div>
{/if}
