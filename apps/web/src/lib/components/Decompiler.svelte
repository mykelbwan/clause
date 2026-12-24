<script lang="ts">
  import {
    PARANO1D_CONTRACT_FILE_LIMIT_BYTES,
    decodeOpeningHex,
    encodeOpeningHex,
    formatGroupedU64,
    formatMicroNoidAsNoid,
    getTemplateById,
    isNoopInstruction,
    openingFromDefinition,
    parseParano1dContractFile,
    summarizeLiveRights,
    type DecodedOpening
  } from '@clause/abi3';

  interface Props {
    onhydrate: (opening: DecodedOpening, label: string) => void;
    onexplainai?: (opening: DecodedOpening) => void;
    incomingHex?: { seq: number; hex: string } | null;
  }

  let { onhydrate, onexplainai, incomingHex = null }: Props = $props();

  type SegmentId = 'magic' | 'program' | 'state' | 'parties' | 'deadline' | 'policy';

  const initialOpening = getTemplateById('budget').defaultOpening;
  let hexInput = $state(encodeOpeningHex(initialOpening));
  let decoded = $state<DecodedOpening | null>(initialOpening);
  let errorMsg = $state<string | null>(null);
  let proofNote = $state<string | null>(null);
  let activeSeg = $state<SegmentId | null>(null);
  let isDragOver = $state(false);
  let lastIncomingSeq = -1;

  $effect(() => {
    if (incomingHex && incomingHex.seq !== lastIncomingSeq) {
      lastIncomingSeq = incomingHex.seq;
      hexInput = incomingHex.hex;
      decodeNow();
    }
  });

  const summary = $derived(decoded ? summarizeLiveRights(decoded) : null);

  const byteCount = $derived.by(() => {
    const cleaned = hexInput.trim().replace(/\s+/g, '');
    return Math.floor(cleaned.length / 2);
  });

  function decodeNow() {
    errorMsg = null;
    proofNote = null;
    try {
      const cleaned = hexInput.trim().replace(/\s+/g, '');
      decoded = decodeOpeningHex(cleaned);
    } catch (err) {
      decoded = null;
      errorMsg = err instanceof Error ? err.message : String(err);
    }
  }

  function loadSample(templateId: 'budget' | 'timelocked_vault') {
    const tpl = getTemplateById(templateId);
    hexInput = encodeOpeningHex(tpl.defaultOpening);
    decodeNow();
  }

  function handleFileInput(file: File | undefined) {
    if (!file) return;
    if (file.size > PARANO1D_CONTRACT_FILE_LIMIT_BYTES) {
      decoded = null;
      proofNote = null;
      errorMsg = `Contract file exceeds ${PARANO1D_CONTRACT_FILE_LIMIT_BYTES.toLocaleString()} byte (5 MiB) limit.`;
      return;
    }
    void file.text().then((text) => {
      const trimmed = text.trim();
      errorMsg = null;
      proofNote = null;
      try {
        if (trimmed.startsWith('{')) {
          const parsed: unknown = JSON.parse(trimmed);
          if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) {
            if (Object.hasOwn(parsed, 'format')) {
              const contractFile = parseParano1dContractFile(parsed);
              hexInput = contractFile.opening_hex;
              decodeNow();
              if (decoded && contractFile.proof !== null) {
                const byteLen = contractFile.proof.receipt_hex.length / 2;
                proofNote = `Includes attached ${contractFile.proof.kind} receipt (${byteLen.toLocaleString()} bytes) — verify in Export → Receipt Verifier`;
              }
              return;
            }
            const record = parsed as Record<string, unknown>;
            if (typeof record.opening_hex === 'string') {
              hexInput = record.opening_hex;
              decodeNow();
              return;
            }
            if (
              typeof record.successor === 'object' &&
              record.successor !== null &&
              !Array.isArray(record.successor) &&
              typeof (record.successor as Record<string, unknown>).opening_hex === 'string'
            ) {
              hexInput = (record.successor as Record<string, unknown>).opening_hex as string;
              decodeNow();
              return;
            }
            const op = openingFromDefinition(record);
            hexInput = encodeOpeningHex(op);
            decoded = op;
            return;
          }
          throw new Error('Invalid contract JSON: expected an object');
        } else {
          hexInput = trimmed;
          decodeNow();
        }
      } catch (err) {
        decoded = null;
        proofNote = null;
        errorMsg = err instanceof Error ? err.message : 'Failed to parse contract file';
      }
    });
  }

  function shortAddr(addr: string): string {
    return addr.length > 20 ? `${addr.slice(0, 12)}…${addr.slice(-6)}` : addr;
  }

  const modeFlags = $derived(
    decoded
      ? [
          { bit: 0, label: 'CLAIM_CONTINUE', on: decoded.rules.claimCanContinue },
          { bit: 1, label: 'CLAIM_CLOSE', on: decoded.rules.claimCanClose },
          { bit: 2, label: 'RECOVERY_CONTINUE', on: decoded.rules.recoveryCanContinue },
          { bit: 3, label: 'RECOVERY_CLOSE', on: decoded.rules.recoveryCanClose },
          { bit: 4, label: 'ANY_PAYOUT_RECIPIENT', on: decoded.rules.unrestrictedPayoutRecipient }
        ]
      : []
  );

  const segments: Array<{ id: SegmentId; width: string; cls: string; dot: string; label: string; short: string; title: string }> = [
    { id: 'magic', width: '6%', cls: 'bg-[#334155] text-[#F1F5F9]', dot: 'bg-[#475569]', label: '10B', short: 'Header · 10B', title: "Magic 'NOIDOBJ3' (8B) + ABI v3 (2B) = 10 bytes" },
    { id: 'program', width: '54%', cls: 'bg-amberAccent/90 text-[#090B0E]', dot: 'bg-amberAccent', label: '16× Inst/Imm (512B)', short: 'Program · 512B', title: '16 × (128-bit descriptor + 128-bit immediate) = 512 bytes' },
    { id: 'state', width: '8%', cls: 'bg-cyanCtx/90 text-[#090B0E]', dot: 'bg-cyanCtx', label: '16B', short: 'State · 16B', title: 'Packed state0 (8B) + state1 (8B) = 16 bytes' },
    { id: 'parties', width: '20%', cls: 'bg-purple-400/90 text-[#090B0E]', dot: 'bg-purple-400', label: 'Parties (128B)', short: 'Parties · 128B', title: 'claim_auth + recovery_auth + claim_recip + recovery_recip (4 × 32B)' },
    { id: 'deadline', width: '5%', cls: 'bg-emeraldOk/90 text-[#090B0E]', dot: 'bg-emeraldOk', label: '8B', short: 'Deadline · 8B', title: 'Deadline height (u64 LE) at offset 602..610' },
    { id: 'policy', width: '7%', cls: 'bg-rose-400/90 text-[#090B0E]', dot: 'bg-rose-400', label: '25B', short: 'Policy · 25B', title: 'Fee cap (8B) + Reserve (8B) + Payout cap (8B) + Mode byte (1B)' }
  ];
</script>

<div
  class="h-full flex flex-col overflow-hidden {isDragOver ? 'ring-2 ring-inset ring-amberAccent' : ''}"
  role="region"
  aria-label="699-byte NOIDOBJ3 opening decompiler"
  ondragover={(e) => {
    e.preventDefault();
    isDragOver = true;
  }}
  ondragleave={() => (isDragOver = false)}
  ondrop={(e) => {
    e.preventDefault();
    isDragOver = false;
    handleFileInput(e.dataTransfer?.files?.[0]);
  }}
>
  <!-- Input Bar -->
  <div class="shrink-0 bg-panel border-b border-hairline p-3 space-y-2.5">
    <div class="flex flex-wrap items-center justify-between gap-2">
      <div>
        <h2 class="text-sm font-semibold text-[#F3F4F6]">
          699-Byte Opening Decompiler <span class="font-mono text-xs font-normal text-amberAccent ml-1">NOIDOBJ3</span>
        </h2>
        <p class="text-xs text-[#9CA3AF]">
          Decode canonical 699-byte openings (1,398 hex chars starting with <code class="text-amberAccent">4e4f49444f424a33</code>) or drop a shared contract <code class="text-[#D1D5DB]">.json</code> file.
        </p>
      </div>
      <div class="flex flex-wrap items-center gap-2">
        <button
          type="button"
          data-testid="btn-load-sample-budget"
          onclick={() => loadSample('budget')}
          class="px-2.5 py-1.5 rounded-md text-xs font-mono bg-elevated hover:bg-[#1E242E] text-amberAccent border border-amberAccent/30 transition cursor-pointer"
        >
          Sample: period_budget_wallet
        </button>
        <button
          type="button"
          data-testid="btn-load-sample-vault"
          onclick={() => loadSample('timelocked_vault')}
          class="px-2.5 py-1.5 rounded-md text-xs font-mono bg-elevated hover:bg-[#1E242E] text-cyanCtx border border-cyanCtx/30 transition cursor-pointer"
        >
          Sample: timelocked_vault
        </button>
        <label class="px-2.5 py-1.5 rounded-md text-xs font-mono bg-elevated hover:bg-[#1E242E] text-[#D1D5DB] border border-hairline transition cursor-pointer">
          Load .json
          <input
            type="file"
            data-testid="decomp-load-json"
            accept=".json,.txt,application/json,text/plain"
            class="sr-only"
            onchange={(e) => handleFileInput((e.currentTarget as HTMLInputElement).files?.[0])}
          />
        </label>
        {#if onexplainai && decoded && !errorMsg}
          <button
            type="button"
            data-testid="btn-decomp-explain-ai"
            onclick={() => decoded && onexplainai(decoded)}
            class="px-2.5 py-1.5 rounded-md text-xs font-mono bg-obsidian hover:bg-elevated text-amberAccent/90 hover:text-amber-300 border border-hairline hover:border-amberAccent/40 transition cursor-pointer whitespace-nowrap"
          >
            Explain with AI →
          </button>
        {/if}
      </div>
    </div>

    <div class="flex flex-col sm:flex-row gap-2">
      <textarea
        id="decomp-input"
        data-testid="decomp-input"
        rows="2"
        spellcheck="false"
        bind:value={hexInput}
        placeholder="Paste 699-byte opening_hex (1,398 hex chars starting with 4e4f49444f424a33...)"
        class="flex-1 min-w-0 bg-obsidian border border-hairline focus:border-amberAccent rounded-md px-3 py-2 text-xs font-mono text-[#F3F4F6] focus:outline-none resize-none"
      ></textarea>
      <button
        id="btn-decode-hex"
        data-testid="btn-decode-hex"
        type="button"
        onclick={decodeNow}
        class="clause-btn-primary px-4 py-2 sm:py-0 rounded-md text-xs font-semibold text-[#090B0E] cursor-pointer shrink-0"
      >
        Decode
      </button>
    </div>

    {#if errorMsg}
      <div data-testid="decomp-error" class="p-2.5 rounded-md bg-crimsonErr/15 border border-crimsonErr/40 font-mono text-xs text-crimsonErr">
        {errorMsg}
      </div>
    {:else if proofNote}
      <div data-testid="decomp-proof-note" class="p-2.5 rounded-md bg-cyanCtx/10 border border-cyanCtx/35 font-mono text-xs text-cyanCtx">
        {proofNote}
      </div>
    {/if}

    <!-- Interactive 699-Byte Layout Strip -->
    <div class="space-y-1.5">
      <div class="flex justify-between text-[10px] font-mono text-[#5B677D]">
        <span>CANONICAL 699-BYTE LAYOUT (hover segments to highlight fields)</span>
        <span data-testid="decomp-byte-count" class="tabular font-medium {byteCount === 699 ? 'text-emeraldOk' : 'text-crimsonErr'}">
          {byteCount} / 699 bytes
        </span>
      </div>
      <div class="h-6 w-full rounded-md overflow-hidden flex divide-x divide-[#090B0E]/70 border border-hairlineHover font-mono text-[10px] font-semibold select-none shadow-[inset_0_1px_0_rgba(255,255,255,0.12)]">
        {#each segments as seg}
          <button
            type="button"
            data-testid={`seg-${seg.id}`}
            class="bytemap-seg {seg.cls} {activeSeg === seg.id ? 'active' : ''} flex items-center justify-center px-1 border-0 truncate"
            style={`width: ${seg.width}`}
            title={seg.title}
            onmouseenter={() => (activeSeg = seg.id)}
            onmouseleave={() => (activeSeg = null)}
            onfocus={() => (activeSeg = seg.id)}
            onblur={() => (activeSeg = null)}
          >
            {seg.label}
          </button>
        {/each}
      </div>
      <div class="flex flex-wrap items-center gap-x-3 gap-y-1 text-[10px] font-mono tabular text-[#64748B]">
        {#each segments as seg}
          <button
            type="button"
            onmouseenter={() => (activeSeg = seg.id)}
            onmouseleave={() => (activeSeg = null)}
            onfocus={() => (activeSeg = seg.id)}
            onblur={() => (activeSeg = null)}
            class="inline-flex items-center gap-1.5 cursor-pointer transition {activeSeg === seg.id ? 'text-[#F1F5F9]' : 'hover:text-[#CBD5E1]'}"
          >
            <span class="w-2 h-2 rounded-[2px] {seg.dot} shrink-0"></span>
            <span>{seg.short}</span>
          </button>
        {/each}
      </div>
    </div>
  </div>

  <!-- Decoded Output Split -->
  {#if decoded && summary}
    <div class="flex-1 min-h-0 grid grid-cols-1 lg:grid-cols-12 overflow-auto lg:overflow-hidden">
      <!-- Left: Plain-English Rights + Parties + Policy -->
      <div class="lg:col-span-6 border-b lg:border-b-0 lg:border-r border-hairline overflow-auto p-4 space-y-4">
        <div
          class="clause-card p-4 rounded-lg bg-panel border transition {activeSeg === 'magic' ? 'decomp-highlight' : 'border-hairline'}"
          data-testid="decomp-card-rights"
        >
          <div class="flex items-center justify-between gap-2 mb-2">
            <span class="text-xs font-semibold uppercase tracking-wider text-amberAccent">Plain-English Live Rights</span>
            <span class="text-[10px] font-mono px-2 py-0.5 rounded bg-elevated text-emeraldOk border border-emeraldOk/30">
              {decoded.magic} · ABI {decoded.abiVersion}
            </span>
          </div>
          <div class="text-sm font-medium text-[#F3F4F6] mb-2">{summary.headline}</div>
          <ul class="space-y-1.5 text-xs text-[#E5E7EB] leading-relaxed list-disc pl-4">
            {#each summary.bullets as bullet}
              <li>{bullet}</li>
            {/each}
          </ul>
        </div>

        <div
          class="clause-card p-4 rounded-lg bg-panel border transition space-y-2.5 {activeSeg === 'parties' ? 'decomp-highlight' : 'border-hairline'}"
        >
          <h3 class="text-xs font-semibold uppercase tracking-wider text-[#9CA3AF]">
            Committed Authorities &amp; Recipients (128B)
          </h3>
          <div class="grid grid-cols-1 sm:grid-cols-2 gap-2 font-mono text-[11px]">
            <div class="p-2 rounded bg-obsidian border border-hairline">
              <div class="text-[10px] text-[#64748B]">claim_authority (538..570)</div>
              <div class="text-[#F3F4F6] truncate mt-0.5" title={decoded.claimAuthority}>{shortAddr(decoded.claimAuthority)}</div>
            </div>
            <div class="p-2 rounded bg-obsidian border border-hairline">
              <div class="text-[10px] text-[#64748B]">recovery_authority (570..602)</div>
              <div class="text-[#F3F4F6] truncate mt-0.5" title={decoded.recoveryAuthority}>{shortAddr(decoded.recoveryAuthority)}</div>
            </div>
            <div class="p-2 rounded bg-obsidian border border-hairline">
              <div class="text-[10px] text-[#64748B]">claim_recipient (610..642)</div>
              <div class="text-cyanCtx truncate mt-0.5" title={decoded.claimRecipient}>{shortAddr(decoded.claimRecipient)}</div>
            </div>
            <div class="p-2 rounded bg-obsidian border border-hairline">
              <div class="text-[10px] text-[#64748B]">recovery_recipient (642..674)</div>
              <div class="text-cyanCtx truncate mt-0.5" title={decoded.recoveryRecipient}>{shortAddr(decoded.recoveryRecipient)}</div>
            </div>
          </div>
        </div>

        <div
          class="clause-card p-4 rounded-lg bg-panel border transition space-y-3 {activeSeg === 'deadline' || activeSeg === 'policy'
            ? 'decomp-highlight'
            : 'border-hairline'}"
        >
          <h3 class="text-xs font-semibold uppercase tracking-wider text-[#9CA3AF]">
            Deadline, Caps &amp; Mode Flags (33B)
          </h3>
          <div class="grid grid-cols-2 sm:grid-cols-4 gap-2 font-mono text-[11px] tabular">
            <div class="p-2 rounded bg-obsidian border {activeSeg === 'deadline' ? 'border-emeraldOk/60' : 'border-hairline'}">
              <div class="text-[10px] text-[#64748B]">deadline (602)</div>
              <div class="text-emeraldOk font-semibold mt-0.5">{formatGroupedU64(decoded.deadline)}</div>
            </div>
            <div class="p-2 rounded bg-obsidian border border-hairline">
              <div class="text-[10px] text-[#64748B]">max_fee (674)</div>
              <div class="text-[#F3F4F6] mt-0.5">{formatMicroNoidAsNoid(decoded.rules.maxFee)} NOID</div>
            </div>
            <div class="p-2 rounded bg-obsidian border border-hairline">
              <div class="text-[10px] text-[#64748B]">min_retained (682)</div>
              <div class="text-[#F3F4F6] mt-0.5">{formatMicroNoidAsNoid(decoded.rules.minRetained)} NOID</div>
            </div>
            <div class="p-2 rounded bg-obsidian border border-hairline">
              <div class="text-[10px] text-[#64748B]">max_payout (690)</div>
              <div class="text-[#F3F4F6] mt-0.5">{formatMicroNoidAsNoid(decoded.rules.maxPayout)} NOID</div>
            </div>
          </div>
          <div class="grid grid-cols-2 sm:grid-cols-3 gap-2 font-mono text-[10.5px]">
            {#each modeFlags as flag}
              <div
                class="px-2 py-1.5 rounded border flex items-center justify-between gap-1 {flag.on
                  ? 'bg-emeraldOk/10 text-emeraldOk border-emeraldOk/30'
                  : 'bg-obsidian text-[#64748B] border-hairline'}"
              >
                <span class="truncate">{flag.label}</span>
                <span class="shrink-0">{flag.on ? '1' : '0'}</span>
              </div>
            {/each}
          </div>
        </div>
      </div>

      <!-- Right: State + 16 Decoded Instructions -->
      <div class="lg:col-span-6 overflow-auto p-4 space-y-4">
        <div
          class="clause-card p-4 rounded-lg bg-panel border transition flex flex-wrap items-center justify-between gap-3 {activeSeg === 'state'
            ? 'decomp-highlight'
            : 'border-hairline'}"
        >
          <div>
            <h3 class="text-xs font-semibold uppercase tracking-wider text-[#9CA3AF] mb-1">
              Packed Persistent State (16B)
            </h3>
            <div class="flex items-center gap-4 font-mono text-xs tabular">
              <span><span class="text-[#64748B]">state0:</span> <span class="text-cyanCtx font-semibold">{formatGroupedU64(decoded.state[0])}</span></span>
              <span><span class="text-[#64748B]">state1:</span> <span class="text-cyanCtx font-semibold">{formatGroupedU64(decoded.state[1])}</span></span>
            </div>
          </div>
          <button
            id="btn-decomp-to-debugger"
            data-testid="btn-decomp-to-debugger"
            type="button"
            onclick={() => decoded && onhydrate(decoded, `Decoded Opening (${decoded.activeInstructionCount} ops)`)}
            class="clause-btn-primary px-3 py-1.5 rounded-md text-xs font-semibold text-[#090B0E] cursor-pointer"
          >
            Open in Step Debugger →
          </button>
        </div>

        <div
          class="clause-card rounded-lg bg-panel border overflow-hidden transition {activeSeg === 'program'
            ? 'decomp-highlight'
            : 'border-hairline'}"
        >
          <div class="px-3 py-2 bg-[#0D1016] border-b border-hairline flex items-center justify-between">
            <span class="text-xs font-semibold uppercase tracking-wider text-[#94A3B8]">
              Decoded 16-Instruction Program (512B)
            </span>
            <span class="text-[10px] font-mono text-[#5B677D]">20-bit descriptor + u64 imm</span>
          </div>
          <div class="overflow-x-auto bg-obsidian">
            <table class="w-full text-left border-collapse font-mono text-[11.5px] tabular">
              <thead class="bg-panel border-b border-hairline text-[10px] uppercase tracking-[0.06em] text-[#5B677D]">
                <tr>
                  <th class="py-1.5 pl-3 pr-2 w-10">Slot</th>
                  <th class="py-1.5 px-2">Opcode</th>
                  <th class="py-1.5 px-2">Dest</th>
                  <th class="py-1.5 px-2">Left</th>
                  <th class="py-1.5 px-2">Right</th>
                  <th class="py-1.5 pl-2 pr-3">Pred</th>
                </tr>
              </thead>
              <tbody class="divide-y divide-[#151B25]">
                {#each decoded.program as inst, slot}
                  {@const noop = isNoopInstruction(inst)}
                  <tr class="opcode-row {noop ? 'text-[#3F4859]' : 'opcode-active text-[#E2E8F0]'}">
                    <td class="py-1 pl-3 pr-2 {noop ? 'text-[#3E4757]' : 'text-[#94A3B8] font-medium'}">{String(slot).padStart(2, '0')}</td>
                    <td class="py-1 px-2 {noop ? 'text-[#3F4859]' : 'text-amberAccent font-semibold'}">{inst.opcode}</td>
                    <td class="py-1 px-2 {inst.destination.startsWith('state') && !noop ? 'text-cyanCtx font-medium' : ''}">{inst.destination}</td>
                    <td class="py-1 px-2">{inst.left === 'immediate' ? `imm(${inst.immediate.toString()})` : inst.left}</td>
                    <td class="py-1 px-2">{inst.right === 'immediate' ? `imm(${inst.immediate.toString()})` : inst.right}</td>
                    <td class="py-1 pl-2 pr-3 {inst.predicate.source !== 'always' && !noop ? 'text-[#C084FC]' : 'text-[#4B5568]'}">
                      {inst.predicate.source === 'always' ? 'always' : `${inst.predicate.inverted ? '!' : ''}${inst.predicate.source}`}
                    </td>
                  </tr>
                {/each}
              </tbody>
            </table>
          </div>
        </div>
      </div>
    </div>
  {:else}
    <div class="flex-1 flex items-center justify-center p-6 text-xs font-mono text-[#64748B]">
      Paste a valid 699-byte NOIDOBJ3 hex string or load a sample above to inspect its contents.
    </div>
  {/if}
</div>
