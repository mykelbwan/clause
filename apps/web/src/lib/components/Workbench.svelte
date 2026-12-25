<script lang="ts">
  import {
    countActiveInstructions,
    formatMicroNoidAsNoid,
    isCanonicalU64,
    isNoopInstruction,
    parseCanonicalU64,
    type ContractTemplate,
    type Instruction,
    type TemplateParamDef
  } from '@clause/abi3';
  import { onMount } from 'svelte';
  import type { ApiDiagnostic, VerifyResponse } from '$lib/api';
  import PruvEditor from '$lib/editor/PruvEditor.svelte';
  import { resolveDynamicLineToSlots } from '$lib/editor/pruvIntelligence';
  import { parseParamDefsFromSource } from '$lib/workspace';

  interface Props {
    template: ContractTemplate;
    filename?: string;
    fileKey?: string;
    isCustomFile?: boolean;
    focusRequest?: { seq: number; cursorOffset?: number } | null;
    sharedSnapshot?: boolean;
    referenceSource?: string;
    source: string;
    params: Record<string, string | boolean>;
    instructions: Instruction[];
    diagnostics: ApiDiagnostic[];
    verifyResult: VerifyResponse | null;
    apiMode: 'online' | 'offline';
    bugInjected: boolean;
    compiling: boolean;
    compiledAddress?: string | null;
    compiledOpeningHex?: string | null;
    compileSuccessSeq?: number;
    onsourcechange: (next: string) => void;
    onparamchange: (name: string, value: string | boolean) => void;
    ontogglebug: () => void;
    onopenindebugger: () => void;
    onsendtodecompiler?: (openingHex: string) => void;
    onrunaudit?: () => void;
    onaskai?: (payload: { task: 'explain_error_or_z3'; prompt: string }) => void;
    oncleardiagnostics?: () => void;
    oncompile: () => void;
  }

  let {
    template,
    filename,
    fileKey = '',
    isCustomFile = false,
    focusRequest = null,
    sharedSnapshot = false,
    referenceSource,
    source,
    params,
    instructions,
    diagnostics,
    verifyResult,
    apiMode,
    bugInjected,
    compiling,
    compiledAddress = null,
    compiledOpeningHex = null,
    compileSuccessSeq = 0,
    onsourcechange,
    onparamchange,
    ontogglebug,
    onopenindebugger,
    onsendtodecompiler,
    onrunaudit,
    onaskai,
    oncleardiagnostics,
    oncompile
  }: Props = $props();

  type MobilePane = 'editor' | 'opcodes' | 'params';
  const QUICK_SYMBOLS = ['{', '}', ';', '<=', '>=', '!=', '==', '+=', '-=', 'u64'];

  let hoveredLine = $state<number | null>(null);
  let hoveredSlot = $state<number | null>(null);
  let showSmt = $state(false);
  let showInlayHints = $state(true);
  let isCoarsePointer = $state(false);
  let mobilePane = $state<MobilePane>('editor');
  let liveDiagnostics = $state<ApiDiagnostic[]>([]);
  let paramsExpanded = $state(typeof window === 'undefined' ? true : window.innerWidth >= 1024);
  let editorRef = $state<{
    insertAtCursor: (text: string) => void;
    focus: (cursorOffset?: number) => void;
    clearDiagnostics: () => void;
  } | null>(null);
  let lastFileKey = '';
  let lastCompileSuccessSeq = 0;

  onMount(() => {
    const coarse = window.matchMedia('(pointer: coarse)').matches;
    isCoarsePointer = coarse;
    if (coarse) {
      // Auto-disable CodeMirror inline Decoration.widget inlay hints on touch devices
      // to avoid Android/iOS IME composition glitches; still manually toggleable via "Hints".
      showInlayHints = false;
    }
  });

  $effect(() => {
    if (fileKey && fileKey !== lastFileKey) {
      lastFileKey = fileKey;
      liveDiagnostics = [];
      hoveredLine = null;
      hoveredSlot = null;
      showSmt = false;
    }
  });

  $effect(() => {
    if (compileSuccessSeq > lastCompileSuccessSeq) {
      lastCompileSuccessSeq = compileSuccessSeq;
      liveDiagnostics = [];
      editorRef?.clearDiagnostics();
    }
  });

  const effectiveFilename = $derived(filename ?? template.filename);
  const effectiveReferenceSource = $derived(
    isCustomFile ? referenceSource : (referenceSource ?? template.source)
  );
  const effectiveLineToSlots = $derived(isCustomFile ? {} : template.lineToSlots);
  const effectiveInvariantNote = $derived(
    isCustomFile
      ? 'Formal postconditions declared with ensures are verified universally by Z3 over QF_BV bitvectors.'
      : template.invariantNote
  );
  const effectiveDiagnostics = $derived(diagnostics.length > 0 ? diagnostics : liveDiagnostics);
  const instructionsStale = $derived(verifyResult !== null && !verifyResult.ok);
  const isCompiled = $derived(Boolean(compiledAddress && compiledOpeningHex) && !instructionsStale);
  const activeInstructionCount = $derived(countActiveInstructions(instructions));
  const activeParamDefs = $derived(
    parseParamDefsFromSource(source, isCustomFile ? undefined : template.paramDefs)
  );
  const addressParams = $derived(activeParamDefs.filter((d) => d.type === 'address'));
  const otherParams = $derived(activeParamDefs.filter((d) => d.type !== 'address'));

  const addressGridColsClass = $derived.by(() => {
    const n = addressParams.length;
    if (n <= 1) return 'grid-cols-1';
    if (n === 2) return 'grid-cols-1 sm:grid-cols-2';
    return 'grid-cols-1 sm:grid-cols-3';
  });

  const otherGridColsClass = $derived.by(() => {
    const n = otherParams.length;
    if (n <= 1) return 'grid-cols-1';
    if (n === 2) return 'grid-cols-1 sm:grid-cols-2';
    if (n === 3) return 'grid-cols-1 sm:grid-cols-3';
    return 'grid-cols-1 sm:grid-cols-2 xl:grid-cols-4';
  });

  function formatNoidHint(def: TemplateParamDef, raw: string | boolean | undefined): string | null {
    if (def.type !== 'u64' || def.unit !== 'μNOID' || typeof raw !== 'string') return null;
    if (!isCanonicalU64(raw)) return null;
    try {
      return `${formatMicroNoidAsNoid(parseCanonicalU64(raw))} NOID`;
    } catch {
      return null;
    }
  }

  // Auto-switch back to verdict view when re-verifying while SMT-LIB2 is open
  $effect(() => {
    if (compiling) {
      showSmt = false;
    }
  });

  const dynamicLineToSlots = $derived(
    resolveDynamicLineToSlots(source, effectiveLineToSlots, effectiveReferenceSource)
  );

  const slotToLines = $derived.by(() => {
    const map: Record<number, number[]> = {};
    for (const [lineStr, slots] of Object.entries(dynamicLineToSlots)) {
      const lineNo = Number(lineStr);
      for (const s of slots) {
        if (!map[s]) map[s] = [];
        map[s].push(lineNo);
      }
    }
    return map;
  });

  const activeSlots = $derived.by(() => {
    if (hoveredSlot !== null) return new Set([hoveredSlot]);
    if (hoveredLine !== null && dynamicLineToSlots[hoveredLine]) {
      return new Set(dynamicLineToSlots[hoveredLine]);
    }
    return new Set<number>();
  });

  const highlightedLines = $derived.by(() => {
    if (hoveredLine !== null && dynamicLineToSlots[hoveredLine]) {
      return [hoveredLine];
    }
    if (hoveredSlot !== null && slotToLines[hoveredSlot]) {
      return slotToLines[hoveredSlot];
    }
    return [];
  });

  const errorLines = $derived(
    effectiveDiagnostics.map((d) => d.line).filter((l): l is number => typeof l === 'number' && l > 0)
  );

  function paramInvalid(name: string, type: 'u64' | 'bool' | 'address'): boolean {
    const v = params[name];
    if (type === 'u64') return typeof v !== 'string' || !isCanonicalU64(v);
    if (type === 'address') return typeof v !== 'string' || !/^o1[023456789acdefghjklmnpqrstuvwxyz]{20,80}$/.test(v);
    return false;
  }

  function formatPredicate(inst: Instruction): string {
    if (inst.predicate.source === 'always') return inst.predicate.inverted ? '!always' : 'always';
    return `${inst.predicate.inverted ? '!' : ''}${inst.predicate.source}`;
  }
</script>

<div class="h-full min-w-0 max-w-full flex flex-col overflow-hidden">
  <!-- Mobile / Tablet (<1024px) single-pane switcher -->
  <div
    role="tablist"
    aria-label="Workbench pane switcher"
    data-testid="mobile-pane-switcher"
    class="lg:hidden shrink-0 grid grid-cols-3 bg-panel border-b border-hairline"
  >
    <button
      type="button"
      role="tab"
      data-testid="pane-tab-editor"
      aria-selected={mobilePane === 'editor'}
      onclick={() => (mobilePane = 'editor')}
      class="min-h-[40px] px-2 text-xs font-mono border-b-2 transition cursor-pointer {mobilePane === 'editor'
        ? 'border-amberAccent text-amberAccent bg-elevated/60 font-semibold'
        : 'border-transparent text-[#9CA3AF]'}"
    >
      Editor
    </button>
    <button
      type="button"
      role="tab"
      data-testid="pane-tab-opcodes"
      aria-selected={mobilePane === 'opcodes'}
      onclick={() => (mobilePane = 'opcodes')}
      class="min-h-[40px] px-2 text-xs font-mono border-b-2 transition cursor-pointer {mobilePane === 'opcodes'
        ? 'border-amberAccent text-amberAccent bg-elevated/60 font-semibold'
        : 'border-transparent text-[#9CA3AF]'}"
    >
      Opcodes &amp; Z3
    </button>
    <button
      type="button"
      role="tab"
      data-testid="pane-tab-params"
      aria-selected={mobilePane === 'params'}
      onclick={() => (mobilePane = 'params')}
      class="min-h-[40px] px-2 text-xs font-mono border-b-2 transition cursor-pointer {mobilePane === 'params'
        ? 'border-amberAccent text-amberAccent bg-elevated/60 font-semibold'
        : 'border-transparent text-[#9CA3AF]'}"
    >
      Params
    </button>
  </div>

  <!-- Main Pane Area: Single-pane below 1024px, side-by-side split panes on lg+ -->
  <div class="flex-1 min-h-0 min-w-0 flex flex-col lg:flex-row overflow-hidden">
    <!-- Left 50% (Desktop) / Editor + Params panes (Mobile) -->
    <div
      class="{mobilePane === 'opcodes' ? 'hidden' : 'flex'} lg:flex w-full lg:w-1/2 min-w-0 h-full flex-col lg:border-r border-hairline overflow-hidden"
    >
      <!-- Editor Pane Header + Body (visible on desktop or mobile 'editor' tab) -->
      <div class="{mobilePane === 'params' ? 'hidden' : 'flex'} lg:flex flex-1 min-h-0 min-w-0 flex-col overflow-hidden">
        <div class="h-8 shrink-0 bg-panel border-b border-hairline px-2.5 xl:px-3 flex items-center justify-between gap-2 min-w-0">
          <div class="flex items-center gap-1.5 xl:gap-2 min-w-0">
            <span class="w-1.5 h-1.5 rounded-full shrink-0 {sharedSnapshot ? 'bg-cyanCtx' : 'bg-amberAccent'}"></span>
            <span data-testid="editor-header-filename" class="text-xs font-mono font-medium text-[#F1F5F9] truncate whitespace-nowrap">{effectiveFilename}</span>
            {#if sharedSnapshot}
              <span class="text-[9.5px] font-mono px-1.5 py-0.5 rounded bg-cyanCtx/10 text-cyanCtx border border-cyanCtx/30 shrink-0 whitespace-nowrap">Snapshot</span>
            {/if}
            <span class="hidden xl:inline text-[10px] font-mono text-[#5B677D] truncate">Hover lines to link opcodes</span>
          </div>
          <div class="flex items-center gap-1.5 xl:gap-2 shrink-0">
            {#if bugInjected}
              <span class="text-[9.5px] xl:text-[10px] font-mono px-1.5 py-0.5 rounded bg-crimsonErr/15 text-crimsonErr border border-crimsonErr/30 whitespace-nowrap">BUG</span>
            {/if}
            <button
              type="button"
              data-testid="btn-toggle-inlays"
              onclick={() => (showInlayHints = !showInlayHints)}
              aria-pressed={showInlayHints}
              class="clause-btn-secondary text-[10px] font-mono px-1.5 xl:px-2 py-0.5 rounded border cursor-pointer whitespace-nowrap {showInlayHints
                ? 'bg-cyanCtx/10 text-cyanCtx border-cyanCtx/30 hover:bg-cyanCtx/15'
                : 'bg-elevated text-[#64748B] border-hairline hover:text-[#CBD5E1] hover:border-hairlineHover'}"
              title={isCoarsePointer ? 'Inline hints auto-disabled on touch devices to prevent IME glitches' : 'Toggle inline opcode-cost hints'}
            >
              Hints
            </button>
            <button
              type="button"
              onclick={oncompile}
              class="clause-btn-secondary text-[10.5px] xl:text-[11px] font-mono px-2 py-0.5 rounded bg-elevated hover:bg-[#1B222F] text-amberAccent border border-hairline hover:border-amberAccent/40 cursor-pointer whitespace-nowrap"
            >
              Check
            </button>
          </div>
        </div>

        <!-- Touch-only quick-symbol bar above CodeMirror 6 editor -->
        <div
          data-testid="touch-symbol-bar"
          aria-label="Quick symbol insert bar"
          class="touch-symbol-bar shrink-0 bg-elevated border-b border-hairline px-2 py-1 items-center gap-1.5 overflow-x-auto"
        >
          {#each QUICK_SYMBOLS as sym}
            <button
              type="button"
              data-testid={`sym-${sym}`}
              onmousedown={(e) => e.preventDefault()}
              onclick={() => editorRef?.insertAtCursor(sym)}
              class="shrink-0 min-w-[36px] min-h-[32px] px-2 rounded bg-obsidian active:bg-amberAccent/20 border border-hairline hover:border-hairlineHover font-mono text-xs text-[#F3F4F6] cursor-pointer"
            >
              {sym}
            </button>
          {/each}
        </div>

        <div class="flex-1 min-h-0 overflow-hidden relative">
          <PruvEditor
            bind:this={editorRef}
            value={source}
            {fileKey}
            {focusRequest}
            {params}
            {diagnostics}
            lineToSlots={effectiveLineToSlots}
            referenceSource={effectiveReferenceSource}
            {highlightedLines}
            {errorLines}
            {showInlayHints}
            liveLintEnabled={true}
            onchange={onsourcechange}
            onhoverline={(line) => {
              hoveredLine = line;
            }}
            onlivediagnostics={(diags) => {
              liveDiagnostics = diags;
              if (diags.length === 0 && diagnostics.length > 0) {
                oncleardiagnostics?.();
              }
            }}
          />
        </div>

        {#if effectiveDiagnostics.length > 0}
          <div
            data-testid="editor-diagnostics-panel"
            class="shrink-0 bg-crimsonErr/10 border-t border-crimsonErr/30 px-3 py-2 max-h-24 overflow-auto flex items-start justify-between gap-2"
          >
            <div class="min-w-0 space-y-0.5">
              {#each effectiveDiagnostics as diag}
                <div class="text-[11px] font-mono text-crimsonErr">
                  {#if diag.line !== null}{`L${diag.line}${diag.column !== null ? `:${diag.column}` : ''}: `}{/if}{diag.message}
                </div>
              {/each}
            </div>
            {#if onaskai}
              <button
                type="button"
                data-testid="btn-diag-fix-ai"
                onclick={() =>
                  onaskai({
                    task: 'explain_error_or_z3',
                    prompt:
                      diagnostics.length > 0
                        ? 'Explain these compiler diagnostics and propose a minimal fix.'
                        : `Explain these diagnostics and propose a minimal fix:\n${effectiveDiagnostics
                            .map((d) => `${d.line !== null ? `L${d.line}${d.column !== null ? `:${d.column}` : ''}: ` : ''}${d.message}`)
                            .join('\n')}`
                  })}
                class="shrink-0 text-[10.5px] font-mono text-amberAccent/90 hover:text-amber-300 transition cursor-pointer whitespace-nowrap"
              >
                Fix with AI →
              </button>
            {/if}
          </div>
        {/if}
      </div>

      <!-- Canonical Decimal u64 Parameters (full pane on mobile 'params' tab; collapsible dock on desktop) -->
      <div
        data-testid="params-pane"
        class="{mobilePane === 'params' ? 'flex flex-1 min-h-0 flex-col' : 'hidden'} lg:block lg:flex-none shrink-0 bg-panel lg:border-t border-hairline overflow-auto"
      >
        <button
          type="button"
          onclick={() => (paramsExpanded = !paramsExpanded)}
          class="hidden lg:flex w-full px-3 py-1 border-b border-hairline/80 items-center justify-between gap-2 hover:bg-elevated/40 transition cursor-pointer"
        >
          <span class="text-[10.5px] font-mono uppercase tracking-[0.06em] text-[#94A3B8] whitespace-nowrap truncate">
            Parameters <span class="hidden xl:inline text-[#5B677D] normal-case tracking-normal ml-1">(canonical decimal u64 strings)</span>
          </span>
          <span class="flex items-center gap-2 shrink-0 whitespace-nowrap">
            <span class="text-[10px] font-mono text-emeraldOk/90">BigInt lossless</span>
            <span class="text-[10px] font-mono text-[#5B677D]">{paramsExpanded ? '▾' : '▸'}</span>
          </span>
        </button>

        <div class="lg:hidden px-3 py-2 border-b border-hairline flex items-center justify-between">
          <span class="text-[11px] font-mono uppercase tracking-wider text-[#94A3B8]">Parameters</span>
          <span class="text-[10px] font-mono text-emeraldOk">BigInt lossless u64</span>
        </div>

        <div
          class="{paramsExpanded ? 'flex' : 'hidden'} {mobilePane === 'params' ? '!flex' : ''} flex-col p-3 lg:px-3 lg:py-2 gap-2.5 lg:gap-1.5 overflow-auto"
        >
          {#if addressParams.length === 0 && otherParams.length === 0}
            <p class="text-[10.5px] font-mono text-[#64748B]" data-testid="params-empty-note">
              No <code class="text-[#94A3B8]">param</code> declarations found in {effectiveFilename}.
            </p>
          {/if}

          {#if addressParams.length > 0}
            <div class="grid {addressGridColsClass} gap-x-3 xl:gap-x-4 gap-y-2 lg:gap-y-1">
              {#each addressParams as def (def.name)}
                {@const invalid = paramInvalid(def.name, def.type)}
                {@const rawVal = String(params[def.name] ?? '')}
                <div class="min-w-0 space-y-0.5">
                  <div class="flex items-baseline justify-between gap-1.5 min-w-0">
                    <label for={`param-${def.name}`} class="text-[11px] lg:text-[10px] font-mono text-[#CBD5E1] truncate" title={def.name}>{def.name}</label>
                    {#if def.unit}
                      <span class="hidden xl:inline text-[10px] lg:text-[9px] font-mono text-[#5B677D] shrink-0 whitespace-nowrap">{def.unit}</span>
                    {/if}
                  </div>
                  <input
                    id={`param-${def.name}`}
                    data-testid={`param-${def.name}`}
                    type="text"
                    title={rawVal}
                    value={rawVal}
                    oninput={(e) => onparamchange(def.name, (e.currentTarget as HTMLInputElement).value)}
                    class="w-full bg-obsidian border rounded px-2.5 lg:px-2 py-2 lg:py-[3px] text-xs lg:text-[11px] font-mono tabular text-[#E2E8F0] placeholder:text-[#475569] transition-colors focus:outline-none {invalid
                      ? 'border-crimsonErr/80 focus:border-crimsonErr'
                      : 'border-hairline hover:border-hairlineHover focus:border-amberAccent'}"
                  />
                  {#if invalid}
                    <p class="text-[10px] font-mono text-crimsonErr">Must be valid o1… address</p>
                  {/if}
                </div>
              {/each}
            </div>
          {/if}

          {#if otherParams.length > 0}
            <div class="grid {otherGridColsClass} gap-x-3 xl:gap-x-3.5 gap-y-2 lg:gap-y-1">
              {#each otherParams as def (def.name)}
                {@const invalid = paramInvalid(def.name, def.type)}
                {@const rawVal = String(params[def.name] ?? '')}
                {@const noidHint = formatNoidHint(def, params[def.name])}
                <div class="min-w-0 space-y-0.5">
                  <div class="flex items-baseline justify-between gap-1.5 min-w-0">
                    <label for={`param-${def.name}`} class="text-[11px] lg:text-[10px] font-mono text-[#CBD5E1] truncate" title={def.unit ? `${def.name} (${def.unit})` : def.name}>{def.name}</label>
                    <span class="flex items-baseline gap-1 shrink-0 whitespace-nowrap font-mono tabular text-[10px] lg:text-[9px]">
                      {#if noidHint}
                        <span data-testid={`param-hint-${def.name}`} class="text-[#34D399]/85" title={`Exact lossless conversion: ${rawVal} μNOID = ${noidHint}`}>
                          {noidHint}
                        </span>
                      {:else if def.unit}
                        <span class="text-[#5B677D]">{def.unit}</span>
                      {/if}
                    </span>
                  </div>
                  <input
                    id={`param-${def.name}`}
                    data-testid={`param-${def.name}`}
                    type="text"
                    title={noidHint ? `${rawVal} μNOID (${noidHint})` : rawVal}
                    value={rawVal}
                    oninput={(e) => onparamchange(def.name, (e.currentTarget as HTMLInputElement).value)}
                    class="w-full bg-obsidian border rounded px-2.5 lg:px-2 py-2 lg:py-[3px] text-xs lg:text-[11px] font-mono tabular text-[#E2E8F0] transition-colors focus:outline-none {invalid
                      ? 'border-crimsonErr/80 focus:border-crimsonErr'
                      : 'border-hairline hover:border-hairlineHover focus:border-amberAccent'}"
                  />
                  {#if invalid}
                    <p class="text-[10px] font-mono text-crimsonErr">
                      {def.type === 'u64' ? 'Must be canonical u64 (no leading 0s/signs)' : 'Invalid parameter value'}
                    </p>
                  {/if}
                </div>
              {/each}
            </div>
          {/if}
        </div>
      </div>
    </div>

    <!-- Right 50% (Desktop) / Opcodes & Z3 pane (Mobile) -->
    <div
      data-testid="opcodes-z3-pane"
      class="{mobilePane === 'opcodes' ? 'flex' : 'hidden'} lg:flex w-full lg:w-1/2 min-w-0 h-full flex-col min-h-0 overflow-hidden"
    >
      <!-- 16-Slot Disassembly -->
      <div class="flex-1 min-w-0 min-h-[200px] flex flex-col border-b border-hairline overflow-hidden">
        <div class="h-9 shrink-0 bg-panel border-b border-hairline px-2.5 xl:px-3 flex items-center justify-between gap-1.5 min-w-0">
          <div class="flex items-center gap-1.5 min-w-0">
            <span class="text-[11px] font-medium text-[#F1F5F9] whitespace-nowrap shrink-0">
              <span class="hidden xl:inline">Compiled{' '}</span>ABI 3<span class="hidden xl:inline">{' '}Instructions</span>
            </span>
            <span class="hidden sm:inline text-[9.5px] font-mono px-1.5 py-0.5 rounded bg-elevated text-[#94A3B8] border border-hairline whitespace-nowrap shrink-0 tabular">16 Fixed Slots</span>
            {#if !isCompiled && !instructionsStale}
              <span
                data-testid="abi-preview-pill"
                class="hidden sm:inline-flex items-center gap-1 text-[9.5px] font-mono px-1.5 py-0.5 rounded bg-amberAccent/[0.08] text-amberAccent/90 border border-amberAccent/25 whitespace-nowrap shrink-0"
                title="Showing template preview opcodes — click Compile & Verify to compile live with pruv + z3"
              >
                <span class="w-1.5 h-1.5 rounded-full bg-amberAccent/80"></span>
                Local Preview
              </span>
            {:else if isCompiled}
              <span
                data-testid="abi-compiled-pill"
                class="hidden sm:inline-flex items-center gap-1 text-[9.5px] font-mono px-1.5 py-0.5 rounded bg-emeraldOk/10 text-emeraldOk border border-emeraldOk/30 whitespace-nowrap shrink-0 tabular"
              >
                <span class="w-1.5 h-1.5 rounded-full bg-emeraldOk"></span>
                {verifyResult?.ok && verifyResult.verified ? 'Verified' : 'NOIDOBJ3 · 699B'}
              </span>
            {/if}
          </div>
          <div class="flex items-center gap-1.5 shrink-0">
            {#if onrunaudit}
              <button
                type="button"
                data-testid="btn-run-audit"
                onclick={onrunaudit}
                title="Run Security Audit"
                class="clause-btn-secondary text-[10px] font-mono px-2 py-0.5 rounded bg-elevated hover:bg-[#1B222F] text-cyanCtx border border-cyanCtx/30 hover:border-cyanCtx/50 cursor-pointer whitespace-nowrap"
              >
                <span class="hidden 2xl:inline">Run Security Audit</span>
                <span class="2xl:hidden">Audit</span>
              </button>
            {/if}
            <button
              id="btn-open-in-debugger"
              data-testid="btn-open-in-debugger"
              type="button"
              onclick={onopenindebugger}
              title="Open in Step Debugger"
              class="text-[10.5px] font-mono text-amberAccent hover:text-amber-300 transition cursor-pointer whitespace-nowrap shrink-0"
            >
              <span class="hidden 2xl:inline">Step in Debugger →</span>
              <span class="2xl:hidden">Debug →</span>
            </button>
          </div>
        </div>
        {#if instructionsStale}
          <div
            data-testid="instructions-stale-banner"
            class="shrink-0 bg-crimsonErr/10 border-b border-crimsonErr/30 px-2.5 xl:px-3 py-1 flex items-center justify-between gap-2 text-[10.5px] font-mono text-crimsonErr"
          >
            <span>Stale (compile failed) — showing previous opcodes</span>
          </div>
        {/if}
        {#if compiledAddress && compiledOpeningHex}
          <div
            data-testid="workbench-encoded-bar"
            class="shrink-0 bg-[#10151E] border-b border-hairline px-2.5 xl:px-3 py-1.5 flex items-center justify-between gap-2 text-[10.5px] font-mono min-w-0"
          >
            <div class="flex items-center gap-2 min-w-0">
              <span class="px-1.5 py-0.5 rounded bg-emeraldOk/15 text-emeraldOk border border-emeraldOk/30 shrink-0 tabular">NOIDOBJ3 · 699B</span>
              <span data-testid="workbench-o1-address" class="text-cyanCtx truncate min-w-0" title={compiledAddress}>{compiledAddress}</span>
            </div>
            {#if onsendtodecompiler}
              <button
                type="button"
                data-testid="btn-wb-send-decompiler"
                onclick={() => onsendtodecompiler(compiledOpeningHex)}
                class="text-amberAccent hover:text-amber-300 transition cursor-pointer shrink-0 whitespace-nowrap"
              >
                <span class="hidden 2xl:inline">Send to Decompiler →</span>
                <span class="2xl:hidden">Decompile →</span>
              </button>
            {/if}
          </div>
        {/if}
        <div
          data-testid="instructions-table-wrapper"
          class="flex-1 min-w-0 overflow-x-auto overflow-y-auto bg-obsidian {instructionsStale ? 'opacity-45' : ''}"
        >
          <table class="w-full text-left border-collapse font-mono text-[10.5px] xl:text-[11.5px] tabular">
            <thead class="sticky top-0 z-10 bg-panel/95 backdrop-blur border-b border-hairline text-[9.5px] xl:text-[10px] uppercase tracking-[0.06em] text-[#5B677D]">
              <tr>
                <th class="py-1.5 pl-2.5 xl:pl-3 pr-1 xl:pr-2 whitespace-nowrap w-12">Slot</th>
                <th class="py-1.5 px-1.5 xl:px-2 whitespace-nowrap">Opcode</th>
                <th class="py-1.5 px-1.5 xl:px-2 whitespace-nowrap">Dest</th>
                <th class="py-1.5 px-1.5 xl:px-2 whitespace-nowrap">Left</th>
                <th class="py-1.5 px-1.5 xl:px-2 whitespace-nowrap">Right</th>
                <th class="py-1.5 pl-1.5 xl:pl-2 pr-2.5 xl:pr-3 whitespace-nowrap">Predicate</th>
              </tr>
            </thead>
            <tbody class="divide-y divide-[#151B25]">
              {#each instructions as inst, slot}
                {@const noop = isNoopInstruction(inst)}
                {@const linked = activeSlots.has(slot)}
                <tr
                  data-testid={`opcode-slot-${slot}`}
                  onmouseenter={() => (hoveredSlot = slot)}
                  onmouseleave={() => (hoveredSlot = null)}
                  class="opcode-row {linked ? 'linked-active' : ''} {noop ? 'text-[#3F4859]' : 'opcode-active text-[#E2E8F0]'}"
                >
                  <td class="py-1 xl:py-[6px] pl-2.5 xl:pl-3 pr-1 xl:pr-2 whitespace-nowrap {noop ? 'text-[#3E4757]' : 'text-[#94A3B8] font-medium'}">{String(slot).padStart(2, '0')}</td>
                  <td class="py-1 xl:py-[6px] px-1.5 xl:px-2 whitespace-nowrap {noop ? 'text-[#3F4859]' : 'text-amberAccent font-semibold'}">{inst.opcode}</td>
                  <td class="py-1 xl:py-[6px] px-1.5 xl:px-2 whitespace-nowrap {inst.destination.startsWith('state') && !noop ? 'text-cyanCtx font-medium' : noop ? 'text-[#3F4859]' : 'text-[#CBD5E1]'}">{inst.destination}</td>
                  <td class="py-1 xl:py-[6px] px-1.5 xl:px-2 whitespace-nowrap">{inst.left === 'immediate' ? `imm(${inst.immediate.toString()})` : inst.left}</td>
                  <td class="py-1 xl:py-[6px] px-1.5 xl:px-2 whitespace-nowrap">{inst.right === 'immediate' ? `imm(${inst.immediate.toString()})` : inst.right}</td>
                  <td class="py-1 xl:py-[6px] pl-1.5 xl:pl-2 pr-2.5 xl:pr-3 whitespace-nowrap {inst.predicate.source !== 'always' && !noop ? 'text-[#C084FC]' : noop ? 'text-[#363F4E]' : 'text-[#64748B]'}">
                    {formatPredicate(inst)}
                  </td>
                </tr>
              {/each}
            </tbody>
          </table>
        </div>
        <div class="shrink-0 h-7 bg-[#0C0F15] border-t border-hairline/80 px-2.5 xl:px-3 flex items-center justify-between gap-2 text-[10px] font-mono tabular text-[#5B677D]">
          <div class="flex items-center gap-3 min-w-0 truncate">
            <span class="inline-flex items-center gap-1.5">
              <span class="w-1.5 h-1.5 rounded-sm bg-amberAccent"></span>
              <span class="text-[#94A3B8]">{String(activeInstructionCount).padStart(2, '0')} active</span>
            </span>
            <span class="inline-flex items-center gap-1.5">
              <span class="w-1.5 h-1.5 rounded-sm bg-[#2B3444]"></span>
              <span>{String(16 - activeInstructionCount).padStart(2, '0')} keep padding</span>
            </span>
          </div>
          <span class="shrink-0 hidden sm:inline">
            {activeInstructionCount * 32} / 512B program payload
          </span>
        </div>
      </div>

      <!-- Z3 Formal Verification Panel -->
      <div class="h-[220px] lg:h-[268px] shrink-0 min-w-0 flex flex-col bg-panel overflow-hidden" data-testid="z3-panel">
        <div class="h-9 shrink-0 border-b border-hairline px-2.5 xl:px-3 flex items-center justify-between gap-1.5 xl:gap-2 min-w-0 bg-[#0D1016]">
          <div class="flex items-center gap-1.5 xl:gap-2 min-w-0">
            <svg class="w-3.5 h-3.5 shrink-0 {verifyResult && verifyResult.ok && !verifyResult.verified ? 'text-crimsonErr' : 'text-emeraldOk'}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10" />
              {#if verifyResult && verifyResult.ok && !verifyResult.verified}
                <line x1="12" y1="8" x2="12" y2="12" /><line x1="12" y1="16" x2="12.01" y2="16" />
              {:else}
                <path d="m9 12 2 2 4-4" />
              {/if}
            </svg>
            <span class="text-[11px] xl:text-xs font-medium text-[#F1F5F9] whitespace-nowrap shrink-0">Z3<span class="hidden xl:inline">{' '}Formal Verification</span></span>
            <span class="text-[9.5px] xl:text-[10px] font-mono text-[#5B677D] whitespace-nowrap truncate">QF_BV · u64 domain</span>
          </div>
          <div class="flex items-center gap-1.5 shrink-0">
            {#if verifyResult?.ok && verifyResult.smt}
              <button
                type="button"
                onclick={() => (showSmt = !showSmt)}
                class="clause-btn-secondary px-1.5 xl:px-2 py-0.5 rounded text-[10px] font-mono bg-elevated hover:bg-[#1B222F] text-[#94A3B8] hover:text-[#E2E8F0] border border-hairline hover:border-hairlineHover cursor-pointer whitespace-nowrap"
              >
                {showSmt ? 'Hide SMT' : 'SMT-LIB2'}
              </button>
            {/if}
            <button
              id="btn-inject-bug"
              data-testid="btn-inject-bug"
              type="button"
              disabled={isCustomFile}
              onclick={ontogglebug}
              title={isCustomFile ? 'Inject Bug is available on built-in templates' : undefined}
              class="clause-btn-secondary inline-flex items-center gap-1 px-1.5 xl:px-2 py-0.5 rounded text-[10px] xl:text-[11px] font-mono border whitespace-nowrap {isCustomFile
                ? 'border-hairline bg-elevated text-[#475569] opacity-55 cursor-not-allowed'
                : bugInjected
                  ? 'border-emeraldOk/40 bg-emeraldOk/10 text-emeraldOk hover:bg-emeraldOk/20 cursor-pointer'
                  : 'border-crimsonErr/35 bg-crimsonErr/[0.08] text-crimsonErr hover:bg-crimsonErr/15 hover:border-crimsonErr/55 cursor-pointer'}"
            >
              <span>{bugInjected ? 'Restore Clean' : 'Inject Bug'}</span>
              <span class="hidden xl:inline">{bugInjected ? 'Contract' : '(Break Invariant)'}</span>
            </button>
          </div>
        </div>

        <div class="flex-1 overflow-auto p-3 space-y-2.5 text-xs">
          {#if compiling}
            <div class="clause-card p-3 rounded-md bg-obsidian border border-hairline font-mono text-[#94A3B8]">
              Running <code class="text-cyanCtx">pruv smt</code> and <code class="text-cyanCtx">z3 -in -smt2</code> over QF_BV bitvectors…
            </div>
          {:else if verifyResult && verifyResult.ok}
            {#if showSmt}
              <pre data-testid="z3-smt-view" class="p-2.5 rounded-md bg-obsidian border border-hairline font-mono text-[10.5px] text-[#94A3B8] overflow-auto max-h-44 whitespace-pre">{verifyResult.smt}</pre>
            {:else}
              <div class="grid grid-cols-1 sm:grid-cols-2 gap-2 font-mono text-[11px]">
                <div class="clause-card p-2.5 rounded-md bg-obsidian border border-hairline">
                  <div class="flex items-center justify-between mb-1">
                    <span class="text-[#94A3B8]">Query 1 · Feasibility</span>
                    <span class="px-1.5 py-0.5 rounded text-[10px] font-semibold {verifyResult.feasible ? 'bg-emeraldOk/15 text-emeraldOk border border-emeraldOk/25' : 'bg-crimsonErr/15 text-crimsonErr border border-crimsonErr/25'}">
                      {verifyResult.query1.toUpperCase()}
                    </span>
                  </div>
                  <p class="text-[10.5px] text-[#64748B] font-sans leading-snug">
                    {verifyResult.feasible ? 'At least one valid ABI 3 execution exists.' : 'No valid execution exists under current policy.'}
                  </p>
                </div>
                <div class="clause-card p-2.5 rounded-md bg-obsidian border border-hairline">
                  <div class="flex items-center justify-between mb-1">
                    <span class="text-[#94A3B8]">Query 2 · Postconditions</span>
                    <span
                      data-testid="z3-verdict-badge"
                      class="px-1.5 py-0.5 rounded text-[10px] font-semibold {verifyResult.verified
                        ? 'bg-emeraldOk/15 text-emeraldOk border border-emeraldOk/25'
                        : 'bg-crimsonErr/15 text-crimsonErr border border-crimsonErr/25'}"
                    >
                      {verifyResult.verified ? 'UNSAT · VERIFIED' : `${verifyResult.query2.toUpperCase()} · COUNTEREXAMPLE`}
                    </span>
                  </div>
                  <p class="text-[10.5px] text-[#64748B] font-sans leading-snug">
                    {verifyResult.verified
                      ? 'Negated ensures clause is unsatisfiable — invariant holds for all u64 inputs.'
                      : 'Z3 found a concrete state/call witness violating an ensures clause.'}
                  </p>
                </div>
              </div>

              {#if verifyResult.verdict === 'Counterexample'}
                <div data-testid="z3-counterexample-box" class="clause-card p-2.5 rounded-md bg-crimsonErr/10 border border-crimsonErr/35 space-y-1.5">
                  <div class="flex items-center justify-between gap-2">
                    <span class="font-mono text-[11px] font-semibold text-crimsonErr tabular">COUNTEREXAMPLE MODEL FOUND ({verifyResult.durationMs}ms)</span>
                    {#if onaskai}
                      <button
                        type="button"
                        data-testid="btn-z3-ask-ai"
                        onclick={() =>
                          onaskai({
                            task: 'explain_error_or_z3',
                            prompt:
                              'Explain this Z3 counterexample model and propose a minimal fix that restores the postcondition invariant.'
                          })}
                        class="shrink-0 text-[10.5px] font-mono text-amberAccent/90 hover:text-amber-300 transition cursor-pointer whitespace-nowrap"
                      >
                        Ask AI →
                      </button>
                    {/if}
                  </div>
                  {#if verifyResult.counterexample && Object.keys(verifyResult.counterexample).length > 0}
                    <div class="grid grid-cols-2 sm:grid-cols-3 gap-1.5 font-mono text-[10.5px] tabular">
                      {#each Object.entries(verifyResult.counterexample).slice(0, 9) as [k, v]}
                        <div class="px-2 py-1 rounded bg-obsidian/80 border border-crimsonErr/20 truncate" title={`${k} = ${v}`}>
                          <span class="text-[#94A3B8]">{k}:</span> <span class="text-[#F1F5F9]">{v}</span>
                        </div>
                      {/each}
                    </div>
                  {:else if verifyResult.rawModel}
                    <pre class="text-[10px] font-mono text-[#FCA5A5] whitespace-pre-wrap">{verifyResult.rawModel}</pre>
                  {/if}
                </div>
              {:else if verifyResult.verdict === 'Verified'}
                <div data-testid="z3-verified-box" class="clause-card p-2.5 rounded-md bg-emeraldOk/[0.08] border border-emeraldOk/30 flex items-center justify-between gap-2">
                  <span class="text-[#D1FAE5] text-[11.5px] leading-snug">{effectiveInvariantNote}</span>
                  <span class="font-mono text-[10px] text-emeraldOk shrink-0 tabular">{verifyResult.durationMs}ms</span>
                </div>
              {:else}
                <div class="clause-card p-2.5 rounded-md bg-amberAccent/10 border border-amberAccent/30 text-amberAccent text-[11.5px]">
                  Contract policy or assertions are infeasible — no valid spending path exists.
                </div>
              {/if}
            {/if}
          {:else if verifyResult && !verifyResult.ok}
            <div class="clause-card p-2.5 rounded-md bg-crimsonErr/10 border border-crimsonErr/35 space-y-1">
              <div class="font-mono text-[11px] font-semibold text-crimsonErr">{verifyResult.error}</div>
              {#each verifyResult.diagnostics as d}
                <div class="font-mono text-[10.5px] text-[#FCA5A5]">{d.message}</div>
              {/each}
            </div>
          {:else}
            <div class="clause-card p-3 rounded-md bg-obsidian border border-hairline space-y-2.5">
              <div class="flex items-center justify-between gap-2">
                <span class="font-mono text-[11px] text-[#CBD5E1]">
                  {apiMode === 'offline' ? 'Local Simulator Mode (API unreachable)' : 'Ready for Z3 Proof'}
                </span>
                <span class="font-mono text-[9.5px] uppercase tracking-wider px-1.5 py-0.5 rounded bg-elevated text-[#94A3B8] border border-hairline">
                  {isCustomFile ? 'CUSTOM CONTRACT' : bugInjected ? 'BUGGY SOURCE' : 'CLEAN TEMPLATE'}
                </span>
              </div>
              <p class="text-[11.5px] text-[#94A3B8] leading-relaxed">{effectiveInvariantNote}</p>
              <p class="text-[10.5px] font-mono text-[#5B677D] leading-relaxed">
                Click <span class="text-amberAccent">Compile &amp; Verify</span> to invoke real <code class="text-cyanCtx">pruv</code> + <code class="text-cyanCtx">z3</code>, or open Debugger for deterministic offline stepping.
              </p>
            </div>
          {/if}
        </div>
      </div>
    </div>
  </div>
</div>
