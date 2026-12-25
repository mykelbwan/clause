<script lang="ts">
  import { TEMPLATES } from '@clause/abi3';

  interface Props {
    selectedPresetId: string;
    customFileLabel?: string | null;
    opCount: number;
    stateUsed: number;
    scratchUsed: number;
    compiling: boolean;
    apiMode: 'online' | 'offline';
    rpcConnected: boolean;
    rpcUrl: string;
    aiOpen?: boolean;
    onselectpreset: (id: string) => void;
    oncompile: () => void;
    onshare: () => void;
    onopenexport: () => void;
    onopenapipopover: () => void;
    onopenworkspace?: () => void;
    onopenai?: () => void;
    ontryattack: () => void;
  }

  let {
    selectedPresetId,
    customFileLabel = null,
    opCount,
    stateUsed,
    scratchUsed,
    compiling,
    apiMode,
    rpcConnected,
    rpcUrl,
    aiOpen = false,
    onselectpreset,
    oncompile,
    onshare,
    onopenexport,
    onopenapipopover,
    onopenworkspace,
    onopenai,
    ontryattack
  }: Props = $props();

  const opsLabel = $derived(`${String(opCount).padStart(2, '0')} / 16`);

  const CUSTOM_OPTION_VALUE = '__custom__';
  const selectValue = $derived(customFileLabel ? CUSTOM_OPTION_VALUE : selectedPresetId);

  const TEMPLATE_SHORT_LABEL_OVERRIDES: Readonly<Record<string, string>> = {
    budget: 'Spending Budget'
  };

  function getTemplateShortLabel(id: string, fallback: string): string {
    return TEMPLATE_SHORT_LABEL_OVERRIDES[id] ?? fallback;
  }
</script>

<header class="h-[52px] shrink-0 bg-panel border-b border-hairline shadow-[inset_0_-1px_0_rgba(255,255,255,0.02)] px-2 xl:px-3 flex items-center justify-between gap-1.5 sm:gap-2 xl:gap-3 z-20 min-w-0 max-w-full overflow-hidden">
  <!-- Left: Mobile Files Toggle + Brand + Preset Selector -->
  <div class="flex items-center gap-1.5 sm:gap-2 xl:gap-3 min-w-0 shrink">
    {#if onopenworkspace}
      <button
        type="button"
        data-testid="btn-mobile-workspace"
        onclick={onopenworkspace}
        aria-label="Open workspace files"
        class="lg:hidden inline-flex items-center justify-center w-9 h-9 rounded-md bg-elevated hover:bg-[#1E242E] text-[#D1D5DB] border border-hairline transition cursor-pointer shrink-0"
      >
        <svg class="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <path d="M4 20h16a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.93a2 2 0 0 1-1.66-.9l-.82-1.2A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13c0 1.1.9 2 2 2Z" />
        </svg>
      </button>
    {/if}

    <div class="flex items-center gap-1.5 sm:gap-2 shrink-0">
      <svg width="24" height="24" viewBox="0 0 32 32" fill="none" xmlns="http://www.w3.org/2000/svg" aria-label="Clause Logo" class="shrink-0 xl:w-[26px] xl:h-[26px]">
        <rect x="1" y="1" width="30" height="30" rx="7" fill="#0B0D10" stroke="#2C3444" stroke-width="1.5" />
        <path d="M21 9H12L9 12V20L12 23H21" stroke="#F59E0B" stroke-width="2.4" stroke-linecap="square" />
        <path d="M15 16H22" stroke="#F59E0B" stroke-width="2.2" stroke-linecap="square" />
        <rect x="14" y="12.5" width="3" height="3" fill="#F3F4F6" />
      </svg>
      <div class="hidden sm:flex items-center gap-1.5 xl:gap-2">
        <span class="font-semibold tracking-tight text-[14px] xl:text-[15px] text-[#F3F4F6] whitespace-nowrap">Clause</span>
        <span class="hidden xl:inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-mono font-medium bg-elevated text-[#9CA3AF] border border-hairline whitespace-nowrap">ABI 3 · v1</span>
      </div>
    </div>

    <div class="h-5 w-px bg-hairline hidden xl:block shrink-0"></div>

    <div class="flex items-center min-w-0">
      <label for="preset-select" class="sr-only">Contract Template</label>
      <select
        id="preset-select"
        data-testid="preset-select"
        value={selectValue}
        onchange={(e) => {
          const nextId = (e.currentTarget as HTMLSelectElement).value;
          if (nextId !== CUSTOM_OPTION_VALUE) onselectpreset(nextId);
        }}
        class="clause-btn-secondary bg-elevated hover:bg-[#1A212E] border border-hairline hover:border-hairlineHover rounded-md px-1.5 xl:px-2.5 py-1.5 sm:py-1 text-[11px] xl:text-xs font-mono text-[#F1F5F9] focus:outline-none focus:border-amberAccent cursor-pointer min-w-[84px] max-w-[132px] sm:max-w-[180px] lg:max-w-[156px] xl:max-w-[260px] 2xl:max-w-[290px] truncate"
      >
        {#if customFileLabel}
          <option value={CUSTOM_OPTION_VALUE} disabled>{customFileLabel}</option>
        {/if}
        {#each TEMPLATES as tpl}
          <option value={tpl.id}>{tpl.filename} — {getTemplateShortLabel(tpl.id, tpl.shortLabel)}</option>
        {/each}
      </select>
    </div>

    {#if apiMode === 'offline'}
      <span
        data-testid="simulator-mode-badge"
        class="hidden 2xl:inline-flex items-center gap-1.5 px-2 py-0.5 rounded text-[10px] font-mono bg-amberAccent/10 text-amberAccent border border-amberAccent/30 whitespace-nowrap shrink-0"
        title="Backend pruv/z3 API unreachable — running offline with @clause/abi3 local VM and codec"
      >
        <span class="w-1.5 h-1.5 rounded-full bg-amberAccent"></span>
        Local Simulator Mode
      </span>
    {/if}
  </div>

  <!-- Center: Live Consensus Budget Meters -->
  <div class="hidden lg:flex items-center gap-2.5 xl:gap-4 px-2.5 xl:px-3 py-1 rounded-md bg-obsidian/90 border border-hairline shadow-[inset_0_1px_2px_rgba(0,0,0,0.35)] shrink-0 whitespace-nowrap">
    <div class="flex items-center gap-1.5 xl:gap-2" title="ABI 3 allows at most 16 native instructions per contract">
      <span class="text-[10px] xl:text-[11px] font-mono text-[#64748B]">OPS</span>
      <span data-testid="meter-ops" class="text-[10.5px] xl:text-[11px] font-mono font-semibold text-amberAccent tabular">{opsLabel}</span>
      <div class="hidden xl:flex items-center gap-[2px]" aria-hidden="true">
        {#each Array(16) as _, i}
          <span
            class="w-[3px] h-3 rounded-[1px] {i < opCount
              ? opCount > 13
                ? 'bg-crimsonErr'
                : 'bg-amberAccent'
              : 'bg-hairline'}"
          ></span>
        {/each}
      </div>
    </div>
    <div class="h-3.5 w-px bg-hairline"></div>
    <div
      class="flex items-center gap-1 xl:gap-1.5 {stateUsed > 2 ? 'text-crimsonErr' : ''}"
      title={stateUsed > 2
        ? `Exceeds ABI 3 limit: ${stateUsed} state declarations (max 2: state0, state1)`
        : '2 persistent u64 registers (state0, state1)'}
    >
      <span class="text-[10px] xl:text-[11px] font-mono {stateUsed > 2 ? 'text-crimsonErr' : 'text-[#64748B]'}">STATE</span>
      <span
        data-testid="meter-state"
        class="text-[10.5px] xl:text-[11px] font-mono font-semibold tabular {stateUsed > 2 ? 'text-crimsonErr' : 'text-cyanCtx'}"
      >{stateUsed} / 2</span>
      <span class="text-[9.5px] xl:text-[10px] font-mono {stateUsed > 2 ? 'text-crimsonErr/80' : 'text-[#64748B]'}">u64</span>
    </div>
    <div class="h-3.5 w-px bg-hairline"></div>
    <div class="flex items-center gap-1 xl:gap-1.5" title="2 zero-initialized scratch u64 registers (scratch0, scratch1)">
      <span class="text-[10px] xl:text-[11px] font-mono text-[#64748B]">SCRATCH</span>
      <span data-testid="meter-scratch" class="text-[10.5px] xl:text-[11px] font-mono font-semibold text-[#F3F4F6] tabular">{scratchUsed} / 2</span>
      <span class="text-[9.5px] xl:text-[10px] font-mono text-[#64748B]">u64</span>
    </div>
  </div>

  <!-- Right: Actions -->
  <div class="flex items-center gap-1 sm:gap-1.5 xl:gap-2 shrink-0 whitespace-nowrap">
    <button
      type="button"
      onclick={ontryattack}
      class="clause-btn-secondary hidden lg:inline-flex items-center gap-1 px-2 xl:px-2.5 py-1.5 rounded-md text-[11px] xl:text-xs font-medium bg-crimsonErr/[0.08] hover:bg-crimsonErr/15 text-crimsonErr border border-crimsonErr/30 hover:border-crimsonErr/50 cursor-pointer shrink-0"
      title="Jump to Step Debugger Attack Lab"
    >
      <span class="hidden xl:inline">Try Attack Sim</span>
      <span class="xl:hidden">Attack</span>
    </button>

    <button
      id="btn-compile-verify"
      data-testid="btn-compile-verify"
      type="button"
      disabled={compiling}
      onclick={oncompile}
      class="clause-btn-primary inline-flex items-center gap-1 sm:gap-1.5 px-2 sm:px-2.5 xl:px-3 py-1.5 rounded-md text-[11px] xl:text-xs font-semibold disabled:opacity-60 text-[#090B0E] cursor-pointer shrink-0 min-h-[34px] sm:min-h-0"
    >
      {#if compiling}
        <span class="w-3 h-3 rounded-full border-2 border-[#0B0D10]/30 border-t-[#0B0D10] animate-spin"></span>
        <span class="hidden sm:inline">Verifying…</span>
      {:else}
        <svg class="w-3.5 h-3.5 shrink-0" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <polygon points="6 3 20 12 6 21 6 3" />
        </svg>
        <span class="hidden xl:inline">Compile &amp; Verify</span>
        <span class="xl:hidden">Verify</span>
      {/if}
    </button>

    <button
      id="btn-share"
      data-testid="btn-share"
      type="button"
      onclick={onshare}
      class="clause-btn-secondary hidden md:inline-flex items-center gap-1.5 px-2 xl:px-2.5 py-1.5 rounded-md text-[11px] xl:text-xs font-medium bg-elevated hover:bg-[#1B222F] text-[#E2E8F0] border border-hairline hover:border-hairlineHover cursor-pointer shrink-0"
    >
      <svg class="w-3.5 h-3.5 text-[#94A3B8] shrink-0" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
        <path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71" />
        <path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71" />
      </svg>
      <span>Share</span>
    </button>

    <!-- Optional BYOK AI Assistant Drawer Toggle -->
    {#if onopenai}
      <button
        id="btn-ai-toggle"
        data-testid="btn-ai-toggle"
        type="button"
        onclick={onopenai}
        aria-pressed={aiOpen}
        title="Optional BYOK AI Assistant (loaded on demand)"
        class="clause-btn-secondary inline-flex items-center px-2 xl:px-2.5 py-1.5 rounded-md text-[10.5px] xl:text-[11px] font-mono border cursor-pointer shrink-0 min-h-[34px] sm:min-h-0 {aiOpen
          ? 'bg-amberAccent/15 text-amberAccent border-amberAccent/45'
          : 'bg-obsidian hover:bg-elevated text-[#94A3B8] hover:text-[#E2E8F0] border-hairline hover:border-hairlineHover'}"
      >
        <span>AI</span>
      </button>
    {/if}

    <!-- Compiler API URL & Privacy Popover Trigger -->
    <button
      id="btn-api-pill"
      data-testid="btn-api-pill"
      type="button"
      onclick={onopenapipopover}
      class="clause-btn-secondary inline-flex items-center gap-1.5 px-2 xl:px-2.5 py-1.5 rounded-md text-[10.5px] xl:text-[11px] font-mono bg-obsidian hover:bg-elevated text-[#CBD5E1] border border-hairline hover:border-hairlineHover cursor-pointer shrink-0 min-h-[34px] sm:min-h-0"
      title={apiMode === 'online' ? 'Compiler API online — click to configure API URL' : 'Compiler API offline — click to configure API URL'}
    >
      <span class="w-2 h-2 rounded-full shrink-0 {apiMode === 'online' ? 'bg-emeraldOk' : 'bg-amberAccent'}"></span>
      <span>API</span>
    </button>

    <!-- Optional Node / BYO-RPC Status Pill -->
    <button
      id="btn-node-pill"
      data-testid="btn-node-pill"
      type="button"
      onclick={onopenexport}
      class="clause-btn-secondary inline-flex items-center gap-1.5 px-1.5 sm:px-2 xl:px-2.5 py-1.5 rounded-md text-[10.5px] xl:text-[11px] font-mono bg-obsidian hover:bg-elevated text-[#94A3B8] hover:text-[#CBD5E1] border border-hairline hover:border-hairlineHover cursor-pointer shrink-0 min-h-[34px] sm:min-h-0"
      title={rpcConnected ? `Connected to ${rpcUrl}` : 'Optional local node connection (BYO-RPC)'}
    >
      <span class="w-2 h-2 rounded-full shrink-0 {rpcConnected ? 'bg-emeraldOk' : 'bg-[#64748B]'}"></span>
      <span class="hidden 2xl:inline">{rpcConnected ? 'Node: Connected' : 'Node: Offline'}</span>
      <span class="2xl:hidden">RPC</span>
    </button>
  </div>
</header>
