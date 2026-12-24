<script lang="ts">
  import { onDestroy, tick } from 'svelte';
  import type { DecodedOpening } from '@clause/abi3';
  import type { ApiDiagnostic } from '$lib/api';
  import {
    AI_PROVIDER_PRESETS,
    buildDecodedOpeningContext,
    buildPromptPayload,
    loadAiConfig,
    runVerifiedAiTurn,
    type AiAuditFindingInput,
    type AiConfig,
    type AiContextFlags,
    type AiContextInput,
    type AiDecodedOpeningContext,
    type AiProviderId,
    type AiTaskKind,
    type AiZ3Context,
    type ParamKind,
    type VerifyLoopProgress,
    type VerifyLoopResult
  } from '$lib/ai';
  import AiDiffCard from './AiDiffCard.svelte';
  import AiProse from './AiProse.svelte';
  import AiSettingsPanel from './AiSettingsPanel.svelte';

  export interface AiApplyPatchPayload {
    source: string | null;
    paramsPatch: Record<string, string> | null;
  }

  export interface AiRevertPatchPayload {
    source: string;
    params: Record<string, string | boolean>;
  }

  interface Props {
    open: boolean;
    fileName?: string;
    source?: string;
    params?: Record<string, string | boolean>;
    paramKinds?: Record<string, ParamKind>;
    diagnostics?: ApiDiagnostic[];
    z3Result?: AiZ3Context | null;
    auditFindings?: AiAuditFindingInput[];
    decodedOpening?: AiDecodedOpeningContext | null;
    rawOpening?: DecodedOpening | null;
    openingAddress?: string | null;
    openingCodeId?: string | null;
    initialTask?: AiTaskKind;
    initialPrompt?: string;
    launchSeq?: number;
    onclose: () => void;
    onApplyPatch?: (payload: AiApplyPatchPayload) => void;
    onRevertPatch?: (payload: AiRevertPatchPayload) => void;
  }

  let {
    open,
    fileName = '',
    source = '',
    params = {},
    paramKinds,
    diagnostics = [],
    z3Result = null,
    auditFindings = [],
    decodedOpening = null,
    rawOpening = null,
    openingAddress = null,
    openingCodeId = null,
    initialTask,
    initialPrompt,
    launchSeq = 0,
    onclose,
    onApplyPatch,
    onRevertPatch
  }: Props = $props();

  interface ApplySnapshot {
    source: string;
    params: Record<string, string | boolean>;
  }

  type ThreadEntry =
    | { id: number; kind: 'user'; task: AiTaskKind; text: string }
    | {
        id: number;
        kind: 'result';
        result: VerifyLoopResult;
        originalParams: Record<string, string>;
        applied: boolean;
        snapshot: ApplySnapshot | null;
      };

  const QUICK_MODES: ReadonlyArray<{ id: AiTaskKind; label: string }> = [
    { id: 'draft_or_edit', label: 'Draft / Edit' },
    { id: 'explain_error_or_z3', label: 'Fix Error / Z3' },
    { id: 'audit_contract', label: 'Audit ABI 3 Traps' },
    { id: 'qa', label: 'Ask Docs' }
  ];

  const initialConfig = loadAiConfig();
  let config = $state<AiConfig>(initialConfig);
  let settingsOpen = $state(
    AI_PROVIDER_PRESETS[initialConfig.provider].requiresApiKey && !initialConfig.apiKey.trim()
  );

  let task = $state<AiTaskKind>('draft_or_edit');
  let prompt = $state('');
  let flags = $state<AiContextFlags>({
    includeSource: true,
    includeParams: true,
    includeDiagnostics: true,
    includeZ3: true,
    includeAudit: true,
    includeOpening: false
  });

  let thread = $state<ThreadEntry[]>([]);
  let entrySeq = 0;
  let running = $state(false);
  let progress = $state<VerifyLoopProgress | null>(null);
  let activeController: AbortController | null = null;
  let threadContainer = $state<HTMLDivElement | null>(null);
  let promptEl = $state<HTMLTextAreaElement | null>(null);
  let lastHandledLaunchSeq = 0;

  const stringParams = $derived.by(() => {
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(params)) {
      out[k] = typeof v === 'string' ? v : String(v);
    }
    return out;
  });

  const effectiveDecodedOpening = $derived(
    decodedOpening ??
      (rawOpening
        ? buildDecodedOpeningContext(rawOpening, {
            address: openingAddress,
            codeId: openingCodeId
          })
        : null)
  );

  const contextInput = $derived<AiContextInput>({
    fileName,
    source,
    params: stringParams,
    diagnostics,
    z3Result,
    auditFindings,
    decodedOpening: effectiveDecodedOpening
  });

  const manifestMap = $derived.by(() => {
    const previewFlags: AiContextFlags = {
      includeSource: true,
      includeParams: true,
      includeDiagnostics: true,
      includeZ3: true,
      includeAudit: true,
      includeOpening: Boolean(effectiveDecodedOpening)
    };
    const payload = buildPromptPayload({
      task,
      userMessage: prompt || ' ',
      context: contextInput,
      flags: previewFlags
    });
    const map: Partial<Record<keyof AiContextFlags, number>> = {};
    for (const item of payload.manifest) {
      map[item.key] = item.chars;
    }
    return map;
  });

  const CONTEXT_CHIPS: ReadonlyArray<{
    key: keyof AiContextFlags;
    label: string;
  }> = [
    { key: 'includeSource', label: 'Source' },
    { key: 'includeParams', label: 'Params' },
    { key: 'includeDiagnostics', label: 'Diagnostics' },
    { key: 'includeZ3', label: 'Z3 Model' },
    { key: 'includeAudit', label: 'Audit' }
  ];

  const missingRequiredKey = $derived(
    AI_PROVIDER_PRESETS[config.provider].requiresApiKey && !config.apiKey.trim()
  );

  const canSend = $derived(
    !running && prompt.trim().length > 0 && config.model.trim().length > 0 && !missingRequiredKey
  );

  const phaseBannerText = $derived.by(() => {
    if (!progress) return '';
    if (progress.phase === 'generating') return 'Generating…';
    if (progress.phase === 'verifying') {
      return progress.attempt > 0
        ? `Verifying with pruv + Z3 (repair ${progress.attempt}/${progress.maxRetries})…`
        : 'Verifying with pruv + Z3…';
    }
    if (progress.phase === 'repairing') {
      return `Repairing (${progress.attempt}/${progress.maxRetries})…`;
    }
    return progress.message;
  });

  $effect(() => {
    if (launchSeq > 0 && launchSeq !== lastHandledLaunchSeq) {
      lastHandledLaunchSeq = launchSeq;
      if (initialTask) {
        task = initialTask;
        if (initialTask === 'explain_error_or_z3') {
          flags = {
            ...flags,
            includeSource: true,
            includeParams: true,
            includeDiagnostics: true,
            includeZ3: true
          };
        } else if (initialTask === 'explain_opening') {
          flags = {
            includeSource: false,
            includeParams: false,
            includeDiagnostics: false,
            includeZ3: false,
            includeAudit: false,
            includeOpening: true
          };
        }
      }
      if (initialPrompt !== undefined) {
        prompt = initialPrompt;
      }
      if (missingRequiredKey) {
        settingsOpen = true;
      }
      void tick().then(() => promptEl?.focus());
    }
  });

  $effect(() => {
    if (open && missingRequiredKey) {
      settingsOpen = true;
    }
  });

  async function scrollToBottom() {
    await tick();
    if (threadContainer) {
      threadContainer.scrollTop = threadContainer.scrollHeight;
    }
  }

  function toggleFlag(key: keyof AiContextFlags) {
    flags = { ...flags, [key]: !flags[key] };
  }

  function handleClearThread() {
    if (running) return;
    thread = [];
    progress = null;
  }

  function handleCancel() {
    if (activeController) {
      activeController.abort();
    }
  }

  async function handleSend() {
    const trimmed = prompt.trim();
    if (!trimmed || running) return;
    if (missingRequiredKey) {
      settingsOpen = true;
      return;
    }

    settingsOpen = false;

    const controller = new AbortController();
    activeController = controller;
    running = true;
    progress = {
      phase: 'generating',
      attempt: 0,
      maxRetries: config.autoRepair ? Math.min(2, Math.max(0, config.maxRetries)) : 0,
      message: 'Generating…'
    };

    const userEntry: ThreadEntry = {
      id: ++entrySeq,
      kind: 'user',
      task,
      text: trimmed
    };
    const snapshotParams = { ...stringParams };
    const submittedTask = task;
    const submittedContext = contextInput;
    const submittedFlags = { ...flags };
    const submittedConfig = { ...config };

    thread = [...thread, userEntry];
    prompt = '';
    void scrollToBottom();

    try {
      const result = await runVerifiedAiTurn({
        config: submittedConfig,
        task: submittedTask,
        userMessage: trimmed,
        context: submittedContext,
        flags: submittedFlags,
        paramKinds,
        signal: controller.signal,
        onProgress: (next) => {
          progress = next;
        }
      });

      thread = [
        ...thread,
        {
          id: ++entrySeq,
          kind: 'result',
          result,
          originalParams: snapshotParams,
          applied: false,
          snapshot: null
        }
      ];
      void scrollToBottom();
    } finally {
      if (activeController === controller) {
        activeController = null;
        running = false;
        progress = null;
      }
    }
  }

  function handleApply(entryId: number) {
    const target = thread.find((e): e is Extract<ThreadEntry, { kind: 'result' }> => e.id === entryId && e.kind === 'result');
    if (!target || target.applied) return;
    const { result } = target;
    const safeParamsPatch = result.paramsPatchError === null ? result.paramsPatch : null;
    if (result.proposedSource === null && safeParamsPatch === null) return;

    const snap: ApplySnapshot = {
      source,
      params: { ...params }
    };
    thread = thread.map((e) =>
      e.id === entryId && e.kind === 'result' ? { ...e, applied: true, snapshot: snap } : e
    );
    onApplyPatch?.({
      source: result.proposedSource,
      paramsPatch: safeParamsPatch
    });
  }

  function handleRevert(entryId: number) {
    const target = thread.find((e): e is Extract<ThreadEntry, { kind: 'result' }> => e.id === entryId && e.kind === 'result');
    if (!target || !target.applied || !target.snapshot) return;
    const snap = target.snapshot;
    thread = thread.map((e) =>
      e.id === entryId && e.kind === 'result' ? { ...e, applied: false, snapshot: null } : e
    );
    onRevertPatch?.({
      source: snap.source,
      params: { ...snap.params }
    });
  }

  function handleKeydown(e: KeyboardEvent) {
    if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
      e.preventDefault();
      if (canSend) {
        void handleSend();
      }
    }
  }

  function handleWindowKeydown(e: KeyboardEvent) {
    if (open && e.key === 'Escape') {
      e.preventDefault();
      onclose();
    }
  }

  function formatChars(count: number | undefined): string {
    if (!count) return '0';
    if (count >= 1000) return `${(count / 1000).toFixed(1)}k`;
    return String(count);
  }

  function modeLabel(id: AiTaskKind): string {
    if (id === 'explain_opening') return 'Explain Opening';
    return QUICK_MODES.find((m) => m.id === id)?.label ?? id;
  }

  function shortProviderLabel(provider: AiProviderId): string {
    if (provider === 'gemini') return 'Gemini';
    if (provider === 'custom') return 'Local';
    return AI_PROVIDER_PRESETS[provider].label;
  }

  onDestroy(() => {
    if (activeController) {
      activeController.abort();
      activeController = null;
    }
  });
</script>

<svelte:window onkeydown={handleWindowKeydown} />

{#if open}
  <div
    class="fixed inset-0 z-50 bg-black/55 backdrop-blur-xs flex justify-end"
    role="dialog"
    aria-modal="true"
    aria-label="Clause AI Assistant"
    onclick={(e) => {
      if (e.target === e.currentTarget) onclose();
    }}
    onkeydown={(e) => {
      if (e.key === 'Escape') onclose();
    }}
    tabindex="-1"
  >
    <div
      data-testid="ai-drawer"
      class="clause-card w-full max-w-xl h-full bg-panel border-l border-hairlineHover shadow-[0_0_60px_rgba(0,0,0,0.65)] flex flex-col overflow-hidden"
    >
      <!-- Header -->
      <div class="shrink-0 px-4 py-3 bg-elevated border-b border-hairline flex items-center justify-between gap-2">
        <div class="min-w-0">
          <div class="flex items-center gap-2 min-w-0">
            <h2 class="text-sm font-semibold text-[#F3F4F6] shrink-0">AI Assistant</h2>
            {#if !settingsOpen}
              <button
                type="button"
                data-testid="btn-ai-model-summary"
                onclick={() => (settingsOpen = true)}
                title="Open AI settings"
                class="text-[9.5px] font-mono px-1.5 py-0.5 rounded bg-obsidian text-[#CBD5E1] hover:text-amberAccent border border-hairline hover:border-amberAccent/40 transition truncate max-w-[230px] cursor-pointer"
              >
                {shortProviderLabel(config.provider)} · {config.model.trim() || 'Select model'}
              </button>
            {:else}
              <span class="text-[9.5px] font-mono px-1.5 py-0.5 rounded bg-obsidian text-[#94A3B8] border border-hairline shrink-0">
                BYOK · {AI_PROVIDER_PRESETS[config.provider].label}
              </span>
            {/if}
          </div>
          <p class="text-[10.5px] font-mono text-[#64748B] truncate mt-0.5">
            {fileName || 'Active Contract'} · Verified by pruv + Z3 before apply
          </p>
        </div>

        <div class="flex items-center gap-1.5 shrink-0">
          <button
            type="button"
            data-testid="btn-ai-toggle-settings"
            onclick={() => (settingsOpen = !settingsOpen)}
            aria-expanded={settingsOpen}
            class="clause-btn-secondary px-2 py-1 rounded text-[11px] font-mono border cursor-pointer {settingsOpen
              ? 'bg-amberAccent/15 text-amberAccent border-amberAccent/40'
              : 'bg-obsidian text-[#94A3B8] hover:text-[#F3F4F6] border-hairline hover:border-hairlineHover'}"
          >
            Settings
          </button>
          <button
            type="button"
            data-testid="btn-close-ai-drawer"
            onclick={onclose}
            class="px-2 py-1 rounded text-xs font-mono text-[#9CA3AF] hover:text-[#F3F4F6] hover:bg-obsidian border border-transparent hover:border-hairline transition cursor-pointer"
          >
            Close ✕
          </button>
        </div>
      </div>

      <!-- Collapsible Settings Panel -->
      {#if settingsOpen}
        <AiSettingsPanel
          {config}
          onChange={(next) => {
            config = next;
          }}
        />
      {/if}

      <!-- Quick-Action Mode Bar -->
      <div class="shrink-0 px-3 py-2 bg-[#0D1016] border-b border-hairline flex flex-wrap items-center gap-1.5">
        {#each QUICK_MODES as mode (mode.id)}
          <button
            type="button"
            data-testid={`ai-mode-${mode.id}`}
            onclick={() => (task = mode.id)}
            aria-pressed={task === mode.id}
            class="px-2 py-1 rounded text-[10.5px] font-mono border transition cursor-pointer whitespace-nowrap {task === mode.id
              ? 'bg-amberAccent/15 text-amberAccent border-amberAccent/45 font-semibold'
              : 'bg-obsidian text-[#94A3B8] hover:text-[#E2E8F0] border-hairline hover:border-hairlineHover'}"
          >
            {mode.label}
          </button>
        {/each}
        {#if task === 'explain_opening' || effectiveDecodedOpening}
          <button
            type="button"
            data-testid="ai-mode-explain_opening"
            onclick={() => (task = 'explain_opening')}
            aria-pressed={task === 'explain_opening'}
            class="px-2 py-1 rounded text-[10.5px] font-mono border transition cursor-pointer whitespace-nowrap {task === 'explain_opening'
              ? 'bg-amberAccent/15 text-amberAccent border-amberAccent/45 font-semibold'
              : 'bg-obsidian text-[#94A3B8] hover:text-[#E2E8F0] border-hairline hover:border-hairlineHover'}"
          >
            Explain Opening
          </button>
        {/if}
      </div>

      <!-- Transparent Context Strip -->
      <div
        data-testid="ai-context-strip"
        class="shrink-0 px-3 py-1.5 bg-obsidian/90 border-b border-hairline flex flex-wrap items-center gap-1.5"
      >
        <span class="text-[9.5px] font-mono uppercase tracking-wider text-[#5B677D] mr-0.5">
          Context
        </span>
        {#each CONTEXT_CHIPS as chip (chip.key)}
          {@const active = flags[chip.key]}
          {@const chars = manifestMap[chip.key] ?? 0}
          <button
            type="button"
            data-testid={`ai-ctx-${chip.key}`}
            onclick={() => toggleFlag(chip.key)}
            aria-pressed={active}
            title={active
              ? `${chip.label} included (${chars} chars) — click to exclude`
              : `${chip.label} excluded — click to include`}
            class="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-mono border transition cursor-pointer tabular {active
              ? chars > 0
                ? 'bg-cyanCtx/10 text-cyanCtx border-cyanCtx/35'
                : 'bg-elevated text-[#CBD5E1] border-hairlineHover'
              : 'bg-obsidian text-[#4D586B] border-hairline/80 hover:text-[#94A3B8]'}"
          >
            <span>{chip.label}</span>
            <span class="text-[9px] opacity-75">{formatChars(chars)}c</span>
          </button>
        {/each}
        {#if effectiveDecodedOpening}
          {@const openingChars = manifestMap.includeOpening ?? 0}
          <button
            type="button"
            data-testid="ai-ctx-includeOpening"
            onclick={() => toggleFlag('includeOpening')}
            aria-pressed={flags.includeOpening}
            class="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-mono border transition cursor-pointer tabular {flags.includeOpening
              ? 'bg-cyanCtx/10 text-cyanCtx border-cyanCtx/35'
              : 'bg-obsidian text-[#4D586B] border-hairline/80 hover:text-[#94A3B8]'}"
          >
            <span>Opening</span>
            <span class="text-[9px] opacity-75">{formatChars(openingChars)}c</span>
          </button>
        {/if}
      </div>

      <!-- Thread View -->
      <div
        bind:this={threadContainer}
        data-testid="ai-thread"
        class="flex-1 min-h-0 overflow-y-auto p-3.5 space-y-3"
      >
        {#if thread.length === 0 && !running}
          <div class="rounded-lg border border-hairline bg-obsidian/70 p-4 space-y-2 text-[11.5px] text-[#94A3B8]">
            <p class="font-medium text-[#E2E8F0]">Optional verifier-gated assistant</p>
            <p class="leading-relaxed">
              Draft `.pruv` edits, diagnose compiler or Z3 counterexamples, audit ABI 3 traps, or ask docs questions. Every proposed code patch runs through <code class="font-mono text-cyanCtx">pruv</code> + <code class="font-mono text-cyanCtx">z3</code> before you choose to apply it.
            </p>
            <p class="text-[10.5px] font-mono text-[#5B677D]">
              Workspace files and `#s=z.…` permalinks never include AI keys or chat history.
            </p>
          </div>
        {/if}

        {#each thread as entry (entry.id)}
          {#if entry.kind === 'user'}
            <div class="flex justify-end">
              <div class="max-w-[88%] rounded-lg border border-hairlineHover bg-elevated px-3 py-2 space-y-1">
                <div class="text-[9.5px] font-mono uppercase tracking-wider text-[#64748B]">
                  {modeLabel(entry.task)}
                </div>
                <p class="text-[12px] text-[#F1F5F9] whitespace-pre-wrap break-words leading-relaxed">
                  {entry.text}
                </p>
              </div>
            </div>
          {:else if entry.result.status === 'prose_only'}
            <div
              data-testid="ai-prose-entry"
              class="clause-card rounded-lg border border-hairline bg-obsidian/90 px-3 py-2.5"
            >
              <AiProse text={entry.result.explanation} />
            </div>
          {:else if entry.result.status === 'cancelled'}
            <div
              data-testid="ai-cancelled-entry"
              class="rounded-md border border-hairline bg-[#0D1016] px-3 py-2 text-[11px] font-mono text-[#94A3B8]"
            >
              Cancelled by user. No changes were applied to the editor.
            </div>
          {:else if entry.result.status === 'error'}
            <div
              data-testid="ai-error-entry"
              class="rounded-md border border-crimsonErr/40 bg-crimsonErr/[0.08] px-3 py-2 space-y-1 text-[11px] font-mono text-[#FCA5A5] break-words"
            >
              <div class="font-semibold text-crimsonErr">
                Request failed{entry.result.error ? ` (${entry.result.error.code})` : ''}
              </div>
              <div>{entry.result.error?.message ?? 'Unexpected AI client error.'}</div>
            </div>
          {:else}
            <AiDiffCard
              result={entry.result}
              originalParams={entry.originalParams}
              applied={entry.applied}
              onApply={() => handleApply(entry.id)}
              onRevert={() => handleRevert(entry.id)}
            />
          {/if}
        {/each}

        {#if running && progress}
          <div
            data-testid="ai-progress-banner"
            class="rounded-lg border border-amberAccent/35 bg-amberAccent/[0.07] px-3 py-2.5 flex items-center justify-between gap-2"
          >
            <div class="flex items-center gap-2 min-w-0">
              <span class="w-3 h-3 shrink-0 rounded-full border-2 border-amberAccent/30 border-t-amberAccent animate-spin"></span>
              <span class="text-[11.5px] font-mono text-amberAccent truncate">
                {phaseBannerText}
              </span>
            </div>
            <button
              type="button"
              data-testid="btn-ai-cancel"
              onclick={handleCancel}
              class="clause-btn-secondary shrink-0 px-2.5 py-1 rounded text-[11px] font-mono bg-obsidian hover:bg-crimsonErr/15 text-[#F1F5F9] hover:text-crimsonErr border border-hairline hover:border-crimsonErr/40 cursor-pointer"
            >
              Cancel
            </button>
          </div>
        {/if}
      </div>

      <!-- Prompt Composer -->
      <div class="shrink-0 p-3 bg-[#0D1016] border-t border-hairline space-y-2">
        <textarea
          bind:this={promptEl}
          data-testid="ai-prompt-input"
          rows="3"
          value={prompt}
          oninput={(e) => (prompt = (e.currentTarget as HTMLTextAreaElement).value)}
          onkeydown={handleKeydown}
          disabled={running}
          placeholder={missingRequiredKey
            ? 'Configure an API key in Settings above to send prompts…'
            : !config.model.trim()
              ? 'Fetch or enter a model ID in Settings above to send prompts…'
              : 'Ask a question or describe a contract change… (Cmd/Ctrl+Enter to send)'}
          class="w-full resize-none bg-obsidian border border-hairline hover:border-hairlineHover focus:border-amberAccent rounded-md px-2.5 py-2 text-[12px] text-[#F1F5F9] placeholder:text-[#475569] focus:outline-none disabled:opacity-60 leading-relaxed"
        ></textarea>

        <div class="flex items-center justify-between gap-2">
          <div class="flex items-center gap-2">
            <button
              type="button"
              data-testid="btn-ai-clear-thread"
              onclick={handleClearThread}
              disabled={running || thread.length === 0}
              class="clause-btn-secondary px-2 py-1 rounded text-[10.5px] font-mono bg-obsidian hover:bg-elevated text-[#94A3B8] hover:text-[#E2E8F0] border border-hairline disabled:opacity-40 cursor-pointer disabled:cursor-default"
            >
              Clear Thread
            </button>
            <span class="hidden sm:inline text-[10px] font-mono text-[#5B677D]">
              ⌘/Ctrl+Enter
            </span>
          </div>

          <button
            type="button"
            data-testid="btn-ai-send"
            onclick={handleSend}
            disabled={!canSend}
            class="clause-btn-primary px-3.5 py-1.5 rounded text-[11.5px] font-semibold text-[#090B0E] disabled:opacity-45 cursor-pointer disabled:cursor-default"
          >
            {running ? 'Running…' : 'Send'}
          </button>
        </div>
      </div>
    </div>
  </div>
{/if}
