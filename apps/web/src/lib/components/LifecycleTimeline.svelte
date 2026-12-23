<script lang="ts">
  import {
    buildDefaultLifecycle,
    formatGroupedU64,
    isCanonicalU64,
    parseCanonicalU64,
    simulateLifecycle,
    type AuthorityRole,
    type DecodedOpening,
    type LifecycleStepInput
  } from '@clause/abi3';

  interface Props {
    opening: DecodedOpening;
  }

  let { opening }: Props = $props();

  interface EditableStep {
    id: string;
    label: string;
    kind: 'fund' | 'call';
    height: string;
    amount: string;
    payout: string;
    fee: string;
    authorityRole: AuthorityRole;
    terminal: boolean;
  }

  function toEditable(steps: LifecycleStepInput[]): EditableStep[] {
    return steps.map((s) => ({
      id: s.id,
      label: s.label,
      kind: s.kind,
      height: s.height.toString(10),
      amount: (s.amount ?? 0n).toString(10),
      payout: (s.payout ?? 0n).toString(10),
      fee: (s.fee ?? 0n).toString(10),
      authorityRole: s.authorityRole ?? 'claim',
      terminal: Boolean(s.terminal)
    }));
  }

  let steps = $state<EditableStep[]>([]);
  let lastOpeningRef: DecodedOpening | null = null;

  $effect(() => {
    if (opening !== lastOpeningRef) {
      lastOpeningRef = opening;
      steps = toEditable(buildDefaultLifecycle(opening));
    }
  });

  function resetChain() {
    steps = toEditable(buildDefaultLifecycle(opening));
  }

  function addStep(kind: 'fund' | 'call') {
    const prevHeight = steps.length > 0 && isCanonicalU64(steps[steps.length - 1]!.height)
      ? parseCanonicalU64(steps[steps.length - 1]!.height) + 1_000n
      : opening.deadline > 5_000n
        ? opening.deadline - 5_000n
        : 100n;
    const id = `step-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 5)}`;
    if (kind === 'fund') {
      steps = [
        ...steps,
        {
          id,
          label: `Fund ${steps.length + 1}`,
          kind: 'fund',
          height: prevHeight.toString(10),
          amount: '10000000',
          payout: '0',
          fee: '0',
          authorityRole: 'claim',
          terminal: false
        }
      ];
    } else {
      steps = [
        ...steps,
        {
          id,
          label: `Call ${steps.length + 1}`,
          kind: 'call',
          height: prevHeight.toString(10),
          amount: '0',
          payout: (opening.rules.maxPayout / 2n || 1_000_000n).toString(10),
          fee: (opening.rules.maxFee >= 100_000n ? 100_000n : opening.rules.maxFee).toString(10),
          authorityRole: prevHeight < opening.deadline ? 'claim' : 'recovery',
          terminal: false
        }
      ];
    }
  }

  function removeStep(id: string) {
    steps = steps.filter((s) => s.id !== id);
  }

  const parsedError = $derived.by(() => {
    for (let i = 0; i < steps.length; i++) {
      const s = steps[i]!;
      if (!isCanonicalU64(s.height)) return `Step #${i + 1}: height must be canonical u64`;
      if (s.kind === 'fund' && !isCanonicalU64(s.amount)) return `Step #${i + 1}: fund amount must be canonical u64`;
      if (s.kind === 'call' && (!isCanonicalU64(s.payout) || !isCanonicalU64(s.fee))) {
        return `Step #${i + 1}: payout and fee must be canonical u64`;
      }
    }
    return null;
  });

  const simulation = $derived.by(() => {
    if (parsedError) return null;
    const inputs: LifecycleStepInput[] = steps.map((s) => ({
      id: s.id,
      label: s.label,
      kind: s.kind,
      height: parseCanonicalU64(s.height),
      amount: s.kind === 'fund' ? parseCanonicalU64(s.amount) : undefined,
      payout: s.kind === 'call' ? parseCanonicalU64(s.payout) : undefined,
      fee: s.kind === 'call' ? parseCanonicalU64(s.fee) : undefined,
      authorityRole: s.authorityRole,
      terminal: s.terminal
    }));
    return simulateLifecycle(opening, inputs);
  });
</script>

<div class="h-full flex flex-col overflow-hidden" data-testid="lifecycle-timeline">
  <div class="shrink-0 bg-panel/80 border-b border-hairline px-3 py-2 flex flex-wrap items-center justify-between gap-2">
    <div class="flex items-center gap-2">
      <span class="text-xs font-semibold text-[#F3F4F6]">Multi-Step Lifecycle Chain</span>
      {#if simulation}
        <span
          data-testid="lifecycle-summary-badge"
          class="text-[10px] font-mono px-2 py-0.5 rounded border {simulation.ok
            ? 'bg-emeraldOk/15 text-emeraldOk border-emeraldOk/30'
            : 'bg-crimsonErr/15 text-crimsonErr border-crimsonErr/35'}"
        >
          {simulation.ok
            ? simulation.closed
              ? `CHAIN OK · CLOSED (${steps.length} steps)`
              : `CHAIN OK · LIVE (${steps.length} steps)`
            : `BROKEN AT STEP #${(simulation.failedStepIndex ?? 0) + 1}`}
        </span>
      {/if}
    </div>
    <div class="flex items-center gap-1.5">
      <button
        type="button"
        data-testid="btn-lifecycle-add-fund"
        onclick={() => addStep('fund')}
        class="clause-btn-secondary px-2 py-1 rounded text-[11px] font-mono bg-elevated hover:bg-[#1B222F] text-cyanCtx border border-cyanCtx/30 cursor-pointer"
      >
        + Fund
      </button>
      <button
        type="button"
        data-testid="btn-lifecycle-add-call"
        onclick={() => addStep('call')}
        class="clause-btn-secondary px-2 py-1 rounded text-[11px] font-mono bg-elevated hover:bg-[#1B222F] text-amberAccent border border-amberAccent/30 cursor-pointer"
      >
        + Call
      </button>
      <button
        type="button"
        onclick={resetChain}
        class="clause-btn-secondary px-2 py-1 rounded text-[11px] font-mono bg-obsidian hover:bg-elevated text-[#94A3B8] border border-hairline cursor-pointer"
      >
        Reset
      </button>
    </div>
  </div>

  {#if parsedError}
    <div class="m-3 p-2.5 rounded bg-crimsonErr/15 border border-crimsonErr/35 font-mono text-xs text-crimsonErr">
      {parsedError}
    </div>
  {/if}

  <div class="flex-1 overflow-auto p-3 space-y-2.5">
    {#each steps as step, idx (step.id)}
      {@const res = simulation?.steps[idx]}
      {@const tone =
        res?.status === 'PASS'
          ? 'border-emeraldOk/35 bg-panel'
          : res?.status === 'FAILED'
            ? 'border-crimsonErr/60 bg-crimsonErr/10'
            : 'border-hairline bg-panel/60 opacity-75'}
      <div data-testid={`lifecycle-step-${idx}`} class="clause-card rounded-lg border p-3.5 space-y-2.5 transition {tone}">
        <div class="flex flex-wrap items-center justify-between gap-2">
          <div class="flex items-center gap-2">
            <span class="font-mono text-[10px] px-1.5 py-0.5 rounded bg-obsidian border border-hairline text-[#9CA3AF]">
              #{idx + 1}
            </span>
            <input
              type="text"
              bind:value={step.label}
              class="bg-transparent border-b border-transparent focus:border-amberAccent text-xs font-semibold text-[#F3F4F6] focus:outline-none w-36"
            />
            <span class="text-[10px] font-mono px-1.5 py-0.5 rounded {step.kind === 'fund' ? 'bg-cyanCtx/15 text-cyanCtx' : 'bg-amberAccent/15 text-amberAccent'}">
              {step.kind.toUpperCase()}
            </span>
            {#if res}
              <span class="text-[10px] font-mono px-1.5 py-0.5 rounded border {res.status === 'PASS'
                ? 'bg-emeraldOk/15 text-emeraldOk border-emeraldOk/30'
                : res.status === 'FAILED'
                  ? 'bg-crimsonErr/15 text-crimsonErr border-crimsonErr/40'
                  : 'bg-elevated text-[#64748B] border-hairline'}">
                {res.status}
              </span>
            {/if}
          </div>
          <button
            type="button"
            onclick={() => removeStep(step.id)}
            class="text-[11px] font-mono text-[#64748B] hover:text-crimsonErr cursor-pointer"
          >
            Remove
          </button>
        </div>

        <div class="grid grid-cols-2 md:grid-cols-5 gap-2 text-[11px] font-mono">
          <label class="space-y-0.5">
            <span class="text-[9.5px] text-[#64748B] block">Height</span>
            <input
              type="text"
              bind:value={step.height}
              class="w-full bg-obsidian border border-hairline rounded px-2 py-1 text-[#F3F4F6] tabular focus:outline-none focus:border-amberAccent"
            />
          </label>
          {#if step.kind === 'fund'}
            <label class="space-y-0.5 md:col-span-2">
              <span class="text-[9.5px] text-[#64748B] block">Fund Amount (μNOID)</span>
              <input
                type="text"
                bind:value={step.amount}
                class="w-full bg-obsidian border border-hairline rounded px-2 py-1 text-[#F3F4F6] tabular focus:outline-none focus:border-cyanCtx"
              />
            </label>
          {:else}
            <label class="space-y-0.5">
              <span class="text-[9.5px] text-[#64748B] block">Payout (μNOID)</span>
              <input
                type="text"
                bind:value={step.payout}
                disabled={step.terminal}
                class="w-full bg-obsidian border border-hairline rounded px-2 py-1 text-[#F3F4F6] disabled:opacity-40 tabular focus:outline-none focus:border-amberAccent"
              />
            </label>
            <label class="space-y-0.5">
              <span class="text-[9.5px] text-[#64748B] block">Fee (μNOID)</span>
              <input
                type="text"
                bind:value={step.fee}
                class="w-full bg-obsidian border border-hairline rounded px-2 py-1 text-[#F3F4F6] tabular focus:outline-none focus:border-amberAccent"
              />
            </label>
            <label class="space-y-0.5">
              <span class="text-[9.5px] text-[#64748B] block">Authority</span>
              <select
                bind:value={step.authorityRole}
                class="w-full bg-obsidian border border-hairline rounded px-2 py-1 text-[#F3F4F6] focus:outline-none focus:border-amberAccent"
              >
                <option value="claim">claim</option>
                <option value="recovery">recovery</option>
                <option value="attacker">attacker</option>
              </select>
            </label>
            <label class="flex items-center gap-1.5 pt-4 cursor-pointer select-none">
              <input type="checkbox" bind:checked={step.terminal} class="accent-amberAccent" />
              <span class="text-[10.5px] text-[#D1D5DB]">terminal</span>
            </label>
          {/if}
        </div>

        {#if res}
          <div class="pt-1.5 border-t border-hairline/60 flex flex-wrap items-center justify-between gap-2 text-[10.5px] font-mono tabular">
            <span class={res.status === 'FAILED' ? 'text-crimsonErr' : 'text-[#9CA3AF]'}>{res.reason}</span>
            <span class="text-[#64748B]">
              bal: <span class="text-[#F3F4F6]">{formatGroupedU64(res.beforeBalance)}</span> →
              <span class="text-emeraldOk">{formatGroupedU64(res.afterBalance)}</span>
              · s0: <span class="text-cyanCtx">{formatGroupedU64(res.afterState[0])}</span>
              · s1: <span class="text-cyanCtx">{formatGroupedU64(res.afterState[1])}</span>
            </span>
          </div>
        {/if}
      </div>
    {/each}
  </div>
</div>
