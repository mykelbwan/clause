<script lang="ts">
  import {
    executeABI3,
    formatCanonicalU64,
    formatGroupedU64,
    isCanonicalU64,
    isNoopInstruction,
    parseCanonicalU64,
    type AuthorityRole,
    type CallContext,
    type ContractTemplate,
    type DecodedOpening,
    type RegisterName,
    type RegisterSnapshot,
    type ScenarioId
  } from '@clause/abi3';
  import LifecycleTimeline from './LifecycleTimeline.svelte';

  interface Props {
    opening: DecodedOpening;
    template: ContractTemplate;
    active: boolean;
    sourceLabel: string;
    externalCall?: { seq: number; context: CallContext } | null;
    onrunaudit?: () => void;
  }

  let { opening, template, active, sourceLabel, externalCall = null, onrunaudit }: Props = $props();

  let debuggerMode = $state<'stepper' | 'lifecycle'>('stepper');
  let heightStr = $state('420000');
  let inputAmountStr = $state('60000000');
  let payoutStr = $state('5000000');
  let feeStr = $state('100000');
  let authorityRole = $state<AuthorityRole>('claim');
  let terminal = $state(false);
  let activeScenario = $state<ScenarioId | null>('valid');
  let stepIndex = $state(0);
  let lastOpeningRef: DecodedOpening | null = null;
  let lastExternalSeq = -1;

  function applyScenario(id: ScenarioId) {
    const scenario = template.scenarios[id];
    heightStr = formatCanonicalU64(scenario.context.height);
    inputAmountStr = formatCanonicalU64(scenario.context.inputAmount);
    payoutStr = formatCanonicalU64(scenario.context.payout);
    feeStr = formatCanonicalU64(scenario.context.fee);
    authorityRole = scenario.context.authorityRole;
    terminal = scenario.context.terminal;
    activeScenario = id;
    stepIndex = 0;
  }

  $effect(() => {
    const currentOpening = opening;
    const currentExternal = externalCall;
    const openingChanged = currentOpening !== lastOpeningRef;
    const externalChanged = Boolean(currentExternal && currentExternal.seq !== lastExternalSeq);

    if (openingChanged) {
      lastOpeningRef = currentOpening;
    }

    if (externalChanged && currentExternal) {
      lastExternalSeq = currentExternal.seq;
      const ctx = currentExternal.context;
      heightStr = formatCanonicalU64(ctx.height);
      inputAmountStr = formatCanonicalU64(ctx.inputAmount);
      payoutStr = formatCanonicalU64(ctx.payout);
      feeStr = formatCanonicalU64(ctx.fee);
      authorityRole = ctx.authorityRole;
      terminal = ctx.terminal;
      activeScenario = null;
      stepIndex = 16;
      debuggerMode = 'stepper';
      return;
    }

    if (openingChanged) {
      applyScenario('valid');
    }
  });

  const inputValid = $derived(
    isCanonicalU64(heightStr) &&
      isCanonicalU64(inputAmountStr) &&
      isCanonicalU64(payoutStr) &&
      isCanonicalU64(feeStr)
  );

  const callContext = $derived.by((): CallContext | null => {
    if (!inputValid) return null;
    return {
      height: parseCanonicalU64(heightStr),
      inputAmount: parseCanonicalU64(inputAmountStr),
      payout: parseCanonicalU64(payoutStr),
      fee: parseCanonicalU64(feeStr),
      authorityRole,
      terminal
    };
  });

  const trace = $derived.by(() => {
    if (!callContext) return null;
    return executeABI3(opening, callContext);
  });

  const maxStep = $derived(trace ? trace.steps.length : 16);
  const visibleStepCount = $derived(Math.min(stepIndex, maxStep));

  const currentRegs = $derived.by((): RegisterSnapshot => {
    const initial: RegisterSnapshot = {
      state0: opening.state[0],
      state1: opening.state[1],
      scratch0: 0n,
      scratch1: 0n
    };
    if (!trace || visibleStepCount === 0) return initial;
    return trace.steps[visibleStepCount - 1]?.afterRegs ?? initial;
  });

  const prevRegs = $derived.by((): RegisterSnapshot => {
    const initial: RegisterSnapshot = {
      state0: opening.state[0],
      state1: opening.state[1],
      scratch0: 0n,
      scratch1: 0n
    };
    if (!trace || visibleStepCount <= 1) return initial;
    return trace.steps[visibleStepCount - 2]?.afterRegs ?? initial;
  });

  const currentStepObj = $derived(
    trace && visibleStepCount > 0 ? trace.steps[visibleStepCount - 1] : null
  );

  const registerNames: RegisterName[] = ['state0', 'state1', 'scratch0', 'scratch1'];

  const scenariosList: Array<{ id: ScenarioId; short: string; tone: 'emerald' | 'crimson' | 'cyan' }> = [
    { id: 'valid', short: '✓ Valid', tone: 'emerald' },
    { id: 'underflow', short: '✕ Underflow / Breach', tone: 'crimson' },
    { id: 'expired', short: '✕ After Deadline', tone: 'crimson' },
    { id: 'fee_breach', short: '✕ Fee Breach', tone: 'crimson' },
    { id: 'terminal_close', short: '⚡ Terminal Close', tone: 'cyan' }
  ];

  function scenarioBtnClass(tone: 'emerald' | 'crimson' | 'cyan', selected: boolean): string {
    if (tone === 'emerald') {
      return selected
        ? 'bg-emeraldOk/20 text-emeraldOk border-emeraldOk/60 shadow-[inset_0_1px_0_rgba(16,185,129,0.2)]'
        : 'bg-emeraldOk/[0.06] text-emeraldOk/90 border-emeraldOk/25 hover:bg-emeraldOk/15 hover:border-emeraldOk/45';
    }
    if (tone === 'cyan') {
      return selected
        ? 'bg-cyanCtx/20 text-cyanCtx border-cyanCtx/60 shadow-[inset_0_1px_0_rgba(56,189,248,0.2)]'
        : 'bg-cyanCtx/[0.06] text-cyanCtx/90 border-cyanCtx/25 hover:bg-cyanCtx/15 hover:border-cyanCtx/45';
    }
    return selected
      ? 'bg-crimsonErr/20 text-crimsonErr border-crimsonErr/60 shadow-[inset_0_1px_0_rgba(239,68,68,0.2)]'
      : 'bg-crimsonErr/[0.06] text-crimsonErr/90 border-crimsonErr/25 hover:bg-crimsonErr/15 hover:border-crimsonErr/45';
  }

  function handleKeydown(event: KeyboardEvent) {
    if (!active) return;
    const tag = (event.target as HTMLElement | null)?.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
    if (event.key === 'ArrowRight') {
      event.preventDefault();
      stepIndex = Math.min(maxStep, stepIndex + 1);
    } else if (event.key === 'ArrowLeft') {
      event.preventDefault();
      stepIndex = Math.max(0, stepIndex - 1);
    }
  }

  function shortAddr(addr: string): string {
    return addr.length > 18 ? `${addr.slice(0, 10)}…${addr.slice(-6)}` : addr;
  }

  function formatStatusClass(status: string): string {
    if (status === 'PASS') return 'text-emeraldOk bg-emeraldOk/10 border-emeraldOk/30';
    if (status === 'REJECTED') return 'text-crimsonErr bg-crimsonErr/10 border-crimsonErr/30';
    if (status === 'HALTED') return 'text-[#64748B] bg-elevated border-hairline';
    return 'text-[#9CA3AF] bg-elevated border-hairline';
  }
</script>

<svelte:window onkeydown={handleKeydown} />

<div class="h-full flex flex-col overflow-hidden">
  <!-- Top Bar: Mode Toggle + 5 One-Click Attack Scenarios -->
  <div class="shrink-0 bg-panel border-b border-hairline px-3 py-2 flex flex-wrap items-center justify-between gap-2">
    <div class="flex flex-wrap items-center gap-1.5">
      <div class="inline-flex rounded-md border border-hairline bg-obsidian p-0.5 mr-1">
        <button
          type="button"
          data-testid="btn-mode-stepper"
          onclick={() => (debuggerMode = 'stepper')}
          class="px-2 py-0.5 rounded text-[11px] font-mono transition cursor-pointer {debuggerMode === 'stepper'
            ? 'bg-elevated text-amberAccent border border-hairlineHover'
            : 'text-[#64748B] hover:text-[#D1D5DB] border border-transparent'}"
        >
          Single-Call Stepper
        </button>
        <button
          type="button"
          data-testid="btn-mode-lifecycle"
          onclick={() => (debuggerMode = 'lifecycle')}
          class="px-2 py-0.5 rounded text-[11px] font-mono transition cursor-pointer {debuggerMode === 'lifecycle'
            ? 'bg-elevated text-cyanCtx border border-hairlineHover'
            : 'text-[#64748B] hover:text-[#D1D5DB] border border-transparent'}"
        >
          Lifecycle Timeline
        </button>
      </div>
      {#if debuggerMode === 'stepper'}
        <span class="text-[11px] font-mono uppercase tracking-wider text-[#64748B] mr-1">Scenarios:</span>
        {#each scenariosList as item}
          <button
            type="button"
            data-testid={`scenario-${item.id}`}
            onclick={() => applyScenario(item.id)}
            class="px-2.5 py-1 rounded-md text-xs font-medium border transition cursor-pointer {scenarioBtnClass(item.tone, activeScenario === item.id)}"
          >
            {item.id === 'valid' ? `✓ ${template.scenarios[item.id].label}` : item.id === 'terminal_close' ? `⚡ ${template.scenarios[item.id].label}` : `✕ ${template.scenarios[item.id].label}`}
          </button>
        {/each}
      {/if}
    </div>
    <div class="flex items-center gap-2">
      {#if onrunaudit}
        <button
          type="button"
          data-testid="btn-debugger-run-audit"
          onclick={onrunaudit}
          class="text-[10.5px] font-mono px-2 py-0.5 rounded bg-elevated hover:bg-[#1E242E] text-cyanCtx border border-cyanCtx/30 transition cursor-pointer"
        >
          Run Security Audit
        </button>
      {/if}
      <span class="text-[10px] font-mono text-[#64748B] px-2 py-0.5 rounded bg-obsidian border border-hairline">
        Source: {sourceLabel}
      </span>
    </div>
  </div>

  {#if debuggerMode === 'lifecycle'}
    <div class="flex-1 min-h-0 overflow-hidden">
      <LifecycleTimeline {opening} />
    </div>
  {:else}
  <!-- 3-Column Debugger Split -->
  <div class="flex-1 min-h-0 grid grid-cols-1 lg:grid-cols-12 overflow-auto lg:overflow-hidden">
    <!-- Left Column (3 cols): Call Context Inputs -->
    <div class="lg:col-span-3 border-b lg:border-b-0 lg:border-r border-hairline bg-panel/60 overflow-auto p-3 space-y-3">
      <div class="flex items-center justify-between gap-2">
        <h2 class="text-xs font-semibold uppercase tracking-wider text-[#9CA3AF]">Call Context (BigInt)</h2>
        {#if trace}
          <span
            data-testid="dbg-branch-badge"
            class="text-[10px] font-mono px-1.5 py-0.5 rounded border {trace.preflight.beforeDeadline
              ? 'bg-emeraldOk/15 text-emeraldOk border-emeraldOk/30'
              : 'bg-cyanCtx/15 text-cyanCtx border-cyanCtx/30'}"
          >
            {trace.preflight.beforeDeadline ? 'BEFORE DEADLINE' : 'AFTER DEADLINE'}
          </span>
        {/if}
      </div>

      <div class="space-y-2.5">
        <div>
          <div class="flex justify-between text-[11px] mb-1">
            <label for="dbg-height" class="text-[#9CA3AF]">Inclusion Height</label>
            <span class="font-mono text-[#64748B] tabular">deadline: {formatCanonicalU64(opening.deadline)}</span>
          </div>
          <input
            id="dbg-height"
            data-testid="dbg-height"
            type="text"
            bind:value={heightStr}
            oninput={() => {
              activeScenario = null;
              stepIndex = 0;
            }}
            class="w-full bg-obsidian border rounded px-2.5 py-1.5 text-xs font-mono tabular text-[#F3F4F6] focus:outline-none {isCanonicalU64(heightStr) ? 'border-hairline focus:border-amberAccent' : 'border-crimsonErr'}"
          />
        </div>

        <div>
          <label for="dbg-input-amt" class="block text-[11px] text-[#9CA3AF] mb-1">Input Amount (μNOID)</label>
          <input
            id="dbg-input-amt"
            data-testid="dbg-input-amt"
            type="text"
            bind:value={inputAmountStr}
            oninput={() => {
              activeScenario = null;
              stepIndex = 0;
            }}
            class="w-full bg-obsidian border rounded px-2.5 py-1.5 text-xs font-mono tabular text-[#F3F4F6] focus:outline-none {isCanonicalU64(inputAmountStr) ? 'border-hairline focus:border-amberAccent' : 'border-crimsonErr'}"
          />
        </div>

        <div>
          <div class="flex justify-between text-[11px] mb-1">
            <label for="dbg-payout" class="text-[#9CA3AF]">Payout Amount (μNOID)</label>
            <span class="font-mono text-[#64748B] tabular">max: {formatCanonicalU64(opening.rules.maxPayout)}</span>
          </div>
          <input
            id="dbg-payout"
            data-testid="dbg-payout"
            type="text"
            bind:value={payoutStr}
            oninput={() => {
              activeScenario = null;
              stepIndex = 0;
            }}
            class="w-full bg-obsidian border rounded px-2.5 py-1.5 text-xs font-mono tabular text-[#F3F4F6] focus:outline-none {isCanonicalU64(payoutStr) ? 'border-hairline focus:border-amberAccent' : 'border-crimsonErr'}"
          />
        </div>

        <div>
          <div class="flex justify-between text-[11px] mb-1">
            <label for="dbg-fee" class="text-[#9CA3AF]">Fee (μNOID)</label>
            <span class="font-mono text-[#64748B] tabular">cap: {formatCanonicalU64(opening.rules.maxFee)}</span>
          </div>
          <input
            id="dbg-fee"
            data-testid="dbg-fee"
            type="text"
            bind:value={feeStr}
            oninput={() => {
              activeScenario = null;
              stepIndex = 0;
            }}
            class="w-full bg-obsidian border rounded px-2.5 py-1.5 text-xs font-mono tabular text-[#F3F4F6] focus:outline-none {isCanonicalU64(feeStr) ? 'border-hairline focus:border-amberAccent' : 'border-crimsonErr'}"
          />
        </div>

        <div>
          <label for="dbg-authority" class="block text-[11px] text-[#9CA3AF] mb-1">Active Authority</label>
          <select
            id="dbg-authority"
            data-testid="dbg-authority"
            bind:value={authorityRole}
            onchange={() => {
              activeScenario = null;
              stepIndex = 0;
            }}
            class="w-full bg-obsidian border border-hairline focus:border-amberAccent rounded px-2.5 py-1.5 text-xs font-mono text-[#F3F4F6] focus:outline-none cursor-pointer"
          >
            <option value="claim">Claim ({shortAddr(opening.claimAuthority)})</option>
            <option value="recovery">Recovery ({shortAddr(opening.recoveryAuthority)})</option>
            <option value="attacker">Unauthorized Attacker</option>
          </select>
        </div>

        <label class="flex items-start gap-2.5 p-2.5 rounded-md bg-elevated border border-hairline cursor-pointer hover:border-hairlineHover transition">
          <input
            id="dbg-terminal"
            data-testid="dbg-terminal"
            type="checkbox"
            bind:checked={terminal}
            onchange={() => {
              activeScenario = null;
              stepIndex = 0;
            }}
            class="mt-0.5 accent-amber-500 rounded cursor-pointer"
          />
          <div class="text-[11px]">
            <div class="font-medium text-[#F3F4F6]">Terminal Close Call</div>
            <div class="text-[#9CA3AF] leading-snug mt-0.5">
              Physical Output 0 pays closing recipient (<code class="text-cyanCtx">retained = input - fee</code>, <code class="text-cyanCtx">payout = 0</code>).
            </div>
          </div>
        </label>

        {#if trace}
          <div class="p-2.5 rounded-md bg-obsidian border border-hairline space-y-1 font-mono text-[11px] tabular">
            <div class="text-[10px] uppercase tracking-wider text-[#64748B] mb-1">Core Physical Context</div>
            <div class="flex justify-between">
              <span class="text-[#9CA3AF]">retained (out 0):</span>
              <span data-testid="ctx-retained" class="text-cyanCtx">{formatGroupedU64(trace.preflight.retained)}</span>
            </div>
            <div class="flex justify-between">
              <span class="text-[#9CA3AF]">payout (out 1):</span>
              <span data-testid="ctx-payout" class="text-amberAccent">{formatGroupedU64(trace.preflight.effectivePayout)}</span>
            </div>
            <div class="flex justify-between">
              <span class="text-[#9CA3AF]">has_payout:</span>
              <span data-testid="ctx-haspayout" class="text-[#F3F4F6]">{String(trace.preflight.hasPayout)}</span>
            </div>
            <div class="flex justify-between">
              <span class="text-[#9CA3AF]">branch:</span>
              <span class="text-[#F3F4F6]">{trace.preflight.branch}</span>
            </div>
          </div>
        {/if}
      </div>
    </div>

    <!-- Center Column (5 cols): 16-Slot Execution Trace & Stepper -->
    <div class="lg:col-span-5 border-b lg:border-b-0 lg:border-r border-hairline flex flex-col min-h-[320px] bg-obsidian">
      <div class="h-auto min-h-[40px] py-1.5 shrink-0 bg-panel border-b border-hairline px-3 flex flex-wrap items-center justify-between gap-2">
        <div class="flex items-center gap-1.5">
          <button
            type="button"
            data-testid="dbg-reset"
            onclick={() => (stepIndex = 0)}
            class="px-2 py-1 rounded text-[11px] font-mono bg-elevated hover:bg-[#1F2533] text-[#9CA3AF] hover:text-[#F3F4F6] border border-hairline transition cursor-pointer"
          >
            Reset
          </button>
          <button
            type="button"
            data-testid="dbg-prev"
            onclick={() => (stepIndex = Math.max(0, stepIndex - 1))}
            class="px-2 py-1 rounded text-[11px] font-mono bg-elevated hover:bg-[#1F2533] text-[#F3F4F6] border border-hairline transition cursor-pointer"
            title="Keyboard: ArrowLeft"
          >
            ← Back
          </button>
          <button
            type="button"
            data-testid="dbg-next"
            disabled={visibleStepCount >= maxStep}
            onclick={() => (stepIndex = Math.min(maxStep, stepIndex + 1))}
            class="clause-btn-primary px-2.5 py-1 rounded text-[11px] font-mono font-semibold disabled:opacity-40 disabled:cursor-not-allowed text-[#090B0E] cursor-pointer"
            title="Keyboard: ArrowRight"
          >
            Step →
          </button>
          <button
            type="button"
            data-testid="dbg-run"
            onclick={() => (stepIndex = maxStep)}
            class="px-2 py-1 rounded text-[11px] font-mono bg-elevated hover:bg-[#1F2533] text-emeraldOk border border-hairline transition cursor-pointer"
          >
            Run All ▶
          </button>
        </div>
        <span data-testid="dbg-step-counter" class="text-[11px] font-mono text-[#9CA3AF] tabular">
          Step {String(visibleStepCount).padStart(2, '0')} / {maxStep}
        </span>
      </div>

      {#if !inputValid}
        <div class="px-3 py-2 text-xs font-mono bg-crimsonErr/15 text-crimsonErr border-b border-crimsonErr/30">
          All call context numbers must be valid canonical decimal u64 strings.
        </div>
      {:else if trace && !trace.preflight.ok}
        <div data-testid="dbg-preflight-banner" class="shrink-0 px-3 py-2 text-xs font-mono bg-crimsonErr/15 text-crimsonErr border-b border-crimsonErr/30">
          POLICY PREFLIGHT REJECTED [{trace.preflight.code}]: {trace.preflight.message}
        </div>
      {/if}

      <div class="flex-1 overflow-x-auto overflow-y-auto">
        <table class="w-full text-left border-collapse font-mono text-[11.5px] tabular">
          <thead class="sticky top-0 bg-panel/95 border-b border-hairline text-[10px] uppercase tracking-wider text-[#64748B]">
            <tr>
              <th class="py-1.5 pl-3 pr-2 w-9">#</th>
              <th class="py-1.5 px-2">Instruction</th>
              <th class="py-1.5 px-2">Pred</th>
              <th class="py-1.5 pl-2 pr-3 text-right">Status</th>
            </tr>
          </thead>
          <tbody class="divide-y divide-hairline/40">
            {#if trace}
              {#each trace.steps as step, idx}
                {@const isCurrent = visibleStepCount === idx + 1}
                {@const executed = idx < visibleStepCount}
                {@const noop = isNoopInstruction(step.instruction)}
                <tr
                  data-testid={`dbg-row-${idx}`}
                  onclick={() => (stepIndex = idx + 1)}
                  class="cursor-pointer transition {isCurrent ? 'step-active' : noop ? 'hover:bg-elevated/30' : 'opcode-active hover:bg-elevated/50'} {noop && !isCurrent ? 'text-[#3F4859]' : 'text-[#E2E8F0]'}"
                >
                  <td class="py-1.5 pl-3 pr-2 whitespace-nowrap {isCurrent ? 'text-amberAccent font-semibold' : noop ? 'text-[#3E4757]' : 'text-[#94A3B8]'}">
                    {isCurrent ? '▸' : ''}{String(step.slot).padStart(2, '0')}
                  </td>
                  <td class="py-1.5 px-2">
                    <div class="flex items-center gap-1.5 flex-wrap">
                      <span class={noop && !isCurrent ? 'text-[#3F4859]' : 'text-amberAccent font-semibold'}>{step.instruction.opcode}</span>
                      <span class={noop && !isCurrent ? 'text-[#3F4859]' : 'text-cyanCtx'}>{step.instruction.destination}</span>
                      <span class={noop && !isCurrent ? 'text-[#3E4757]' : 'text-[#94A3B8]'}>
                        {step.instruction.left === 'immediate' ? step.instruction.immediate.toString() : step.instruction.left},
                        {step.instruction.right === 'immediate' ? step.instruction.immediate.toString() : step.instruction.right}
                      </span>
                    </div>
                    {#if executed && step.status === 'REJECTED'}
                      <div class="text-[10.5px] text-crimsonErr mt-0.5">{step.reason}</div>
                    {/if}
                  </td>
                  <td class="py-1.5 px-2 text-[10.5px] {step.instruction.predicate.source !== 'always' && (!noop || isCurrent) ? 'text-[#C084FC]' : 'text-[#4B5568]'}">
                    {step.instruction.predicate.source === 'always'
                      ? 'always'
                      : `${step.instruction.predicate.inverted ? '!' : ''}${step.instruction.predicate.source}`}
                  </td>
                  <td class="py-1.5 pl-2 pr-3 text-right">
                    {#if executed}
                      <span class="inline-flex px-1.5 py-0.5 rounded text-[10px] border {formatStatusClass(step.status)}">
                        {step.status}
                      </span>
                    {:else}
                      <span class="text-[10px] text-[#4B5563]">PENDING</span>
                    {/if}
                  </td>
                </tr>
              {/each}
            {/if}
          </tbody>
        </table>
      </div>
    </div>

    <!-- Right Column (4 cols): Verdict, Live Registers, Output Transition -->
    <div class="lg:col-span-4 bg-panel/40 overflow-auto p-3 space-y-3">
      {#if trace}
        <div
          data-testid="dbg-verdict-card"
          class="clause-card p-3.5 rounded-lg border {trace.valid
            ? 'bg-emeraldOk/[0.08] border-emeraldOk/35'
            : 'bg-crimsonErr/[0.08] border-crimsonErr/35'}"
        >
          <div class="flex items-center justify-between gap-2">
            <span class="font-mono text-xs font-semibold {trace.valid ? 'text-emeraldOk' : 'text-crimsonErr'}">
              {trace.valid ? '✓ TRANSITION VALID' : '✕ CALL REJECTED BY CONSENSUS'}
            </span>
            {#if trace.failedSlot !== null}
              <span class="font-mono text-[10px] px-1.5 py-0.5 rounded bg-crimsonErr/20 text-crimsonErr">
                SLOT {trace.failedSlot}
              </span>
            {/if}
          </div>
          <p class="text-[11.5px] text-[#D1D5DB] mt-1 leading-snug">
            {trace.valid
              ? terminal
                ? 'Closing call passes policy and all 16 instructions. Output 0 swaps to the closing recipient.'
                : 'Continuing call passes policy and all 16 instructions. Successor state is committed to Output 0.'
              : trace.failureReason ?? trace.preflight.message}
          </p>
        </div>
      {/if}

      <div>
        <div class="flex items-center justify-between mb-2">
          <h3 class="text-xs font-semibold uppercase tracking-wider text-[#9CA3AF]">Live Registers (u64)</h3>
          <span class="text-[10px] font-mono text-[#64748B]">{visibleStepCount >= maxStep ? 'Initial → Final' : 'Prev Step → Now'}</span>
        </div>
        <div class="grid grid-cols-1 gap-2">
          {#each registerNames as reg}
            {@const beforeVal = visibleStepCount >= maxStep ? (reg === 'state0' ? opening.state[0] : reg === 'state1' ? opening.state[1] : 0n) : prevRegs[reg]}
            {@const afterVal = currentRegs[reg]}
            {@const mutated = currentStepObj?.mutated === reg}
            <div
              data-testid={`reg-${reg}`}
              class="clause-card p-2.5 rounded-md bg-panel border transition font-mono text-xs tabular {mutated
                ? 'reg-mutated'
                : 'border-hairline'}"
            >
              <div class="flex items-center justify-between mb-1.5">
                <span class="text-[11px] font-semibold {reg.startsWith('state') ? 'text-cyanCtx' : 'text-[#CBD5E1]'}">
                  {reg}
                  <span class="text-[10px] font-normal text-[#5B677D] ml-1">
                    {reg.startsWith('state') ? 'persistent' : 'scratch'}
                  </span>
                </span>
                {#if mutated}
                  <span class="text-[9.5px] px-1.5 py-0.5 rounded bg-amberAccent/20 text-amberAccent border border-amberAccent/35 font-semibold">MUTATED</span>
                {/if}
              </div>
              <div class="flex items-center justify-between gap-2 text-[11px]">
                <span class="px-1.5 py-0.5 rounded bg-obsidian border border-hairline/80 text-[#64748B] truncate">{formatGroupedU64(beforeVal)}</span>
                <span class="text-amberAccent/70 shrink-0">→</span>
                <span class="px-1.5 py-0.5 rounded border truncate font-semibold {mutated ? 'bg-amberAccent/10 border-amberAccent/35 text-[#FDE68A]' : 'bg-obsidian border-hairline text-[#F1F5F9]'}">{formatGroupedU64(afterVal)}</span>
              </div>
            </div>
          {/each}
        </div>
      </div>

      {#if trace}
        <div class="clause-card p-3.5 rounded-lg bg-panel border border-hairline space-y-2">
          <h3 class="text-xs font-semibold uppercase tracking-wider text-[#9CA3AF]">Output Transition Preview</h3>
          <div class="space-y-2 font-mono text-[11px] tabular">
            <div class="p-2 rounded bg-obsidian border {terminal ? 'border-cyanCtx/40' : 'border-hairline'}">
              <div class="flex items-center justify-between">
                <span class="text-cyanCtx font-semibold">Output 0</span>
                <span class="text-[10px] text-[#64748B]">
                  {terminal ? 'CLOSING RECIPIENT (SWAP)' : 'SUCCESSOR CONTRACT'}
                </span>
              </div>
              <div class="text-[#F3F4F6] mt-1">
                {formatGroupedU64(trace.preflight.retained)} μNOID
              </div>
              <div class="text-[10px] text-[#9CA3AF] mt-0.5 truncate">
                {#if terminal}
                  to: {trace.preflight.expectedRecipient}
                {:else}
                  state: [{formatCanonicalU64(trace.finalState[0])}, {formatCanonicalU64(trace.finalState[1])}]
                {/if}
              </div>
            </div>

            <div class="p-2 rounded bg-obsidian border border-hairline">
              <div class="flex items-center justify-between">
                <span class="text-amberAccent font-semibold">Output 1</span>
                <span class="text-[10px] text-[#64748B]">
                  {terminal ? 'ABSENT (TERMINAL CLOSE)' : trace.preflight.hasPayout ? 'PAYOUT OUTPUT' : 'OMITTED (0 PAYOUT)'}
                </span>
              </div>
              <div class="text-[#F3F4F6] mt-1">
                {formatGroupedU64(trace.preflight.effectivePayout)} μNOID
              </div>
              {#if !terminal && trace.preflight.hasPayout}
                <div class="text-[10px] text-[#9CA3AF] mt-0.5 truncate">
                  to: {opening.rules.unrestrictedPayoutRecipient ? 'any recipient (ANY_PAYOUT_RECIPIENT)' : trace.preflight.expectedRecipient}
                </div>
              {/if}
            </div>
          </div>
        </div>
      {/if}
    </div>
  </div>
  {/if}
</div>
