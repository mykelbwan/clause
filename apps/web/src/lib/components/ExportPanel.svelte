<script lang="ts">
  import {
    buildParano1dContractFile,
    definitionFromOpening,
    encodeOpeningHex,
    formatGroupedU64,
    isCanonicalU64,
    type ContractTemplate,
    type DecodedOpening
  } from '@clause/abi3';
  import QRCode from 'qrcode';
  import {
    ALLOWED_RPC_METHODS,
    DEFAULT_RPC_URL,
    LOCAL_OWNER_RPC_METHODS,
    buildFundObjectParams,
    buildPreviewObjectCallBody,
    callLocalOwnerRpc,
    callReadOnlyRpc,
    executeReviewedObjectCall,
    isLoopbackRpcUrl,
    serializeJsonLossless,
    toCreateObjectRpcPayload,
    validateReceiptBounds,
    type CallPreviewResult,
    type ObjectInstanceEntry,
    type ReceiptVerifyResult,
    type RpcTransportOptions
  } from '$lib/rpc';
  import { getApiBaseUrl } from '$lib/api';

  interface Props {
    template: ContractTemplate;
    contractFilename?: string;
    opening: DecodedOpening;
    compiledAddress?: string | null;
    compiledOpeningHex?: string | null;
    compiledCodeId?: string | null;
    localRpcProxyAvailable?: boolean;
    onsendtodecompiler?: (openingHex: string) => void;
    rpcUrl: string;
    rpcConnected: boolean;
    onrpcstatechange: (url: string, connected: boolean) => void;
    onnotify: (message: string) => void;
  }

  let {
    template,
    contractFilename,
    opening,
    compiledAddress = null,
    compiledOpeningHex = null,
    compiledCodeId = null,
    localRpcProxyAvailable = false,
    onsendtodecompiler,
    rpcUrl = $bindable(DEFAULT_RPC_URL),
    rpcConnected,
    onrpcstatechange,
    onnotify
  }: Props = $props();

  let rpcStatusMessage = $state('Offline — running in zero-node sandbox mode');
  let rpcTesting = $state(false);
  let rpcProtocolJson = $state<string | null>(null);
  let receiptInput = $state('');
  let receiptResult = $state<ReceiptVerifyResult | null>(null);
  let receiptError = $state<string | null>(null);

  // V2-3 QR SVG for real o1… commitment address
  let qrSvg = $state<string | null>(null);

  // V2-4 Local Owner Mode (strictly loopback-only)
  let localOwnerMode = $state(false);
  let useLocalRpcProxy = $state(true);
  let ownerError = $state<string | null>(null);
  let ownerBusy = $state(false);
  let ownerLog = $state<string[]>([]);
  let watchedObjectId = $state<string | null>(null);
  let fundAmountStr = $state('60000000');
  let fundFeeStr = $state('100000');
  let liveInstances = $state<ObjectInstanceEntry[]>([]);
  let instancesInspected = $state(false);
  let callSlotStr = $state('0');
  let callCreationIdStr = $state('0');
  let callPayoutStr = $state('5000000');
  let callFeeStr = $state('100000');
  let callTerminal = $state(false);
  let previewData = $state<CallPreviewResult | null>(null);
  let pendingCallBody = $state<Record<string, unknown> | null>(null);
  let showReviewModal = $state(false);

  const activeOpeningHex = $derived(compiledOpeningHex ?? encodeOpeningHex(opening));
  const rpcCreateObjectPayload = $derived(toCreateObjectRpcPayload(definitionFromOpening(opening)));
  const customProgramJson = $derived(serializeJsonLossless(rpcCreateObjectPayload, 2));
  const isLoopback = $derived(isLoopbackRpcUrl(rpcUrl));
  const effectiveTransport = $derived<RpcTransportOptions>({
    proxyBaseUrl: getApiBaseUrl(),
    useProxy: Boolean(localRpcProxyAvailable && useLocalRpcProxy && isLoopback)
  });

  $effect(() => {
    if (!isLoopback && localOwnerMode) {
      localOwnerMode = false;
      ownerError = 'Local Owner Mode disabled automatically because RPC URL is not loopback.';
    }
  });

  $effect(() => {
    const addr = compiledAddress;
    if (!addr) {
      qrSvg = null;
      return;
    }
    let cancelled = false;
    void QRCode.toString(addr, {
      type: 'svg',
      margin: 1,
      width: 112,
      color: { dark: '#F3F4F6', light: '#0B0D10' }
    })
      .then((svg) => {
        if (!cancelled) qrSvg = svg;
      })
      .catch(() => {
        if (!cancelled) qrSvg = null;
      });
    return () => {
      cancelled = true;
    };
  });

  const cliSnippet = $derived.by(() => {
    return `pruv verify ${template.filename} --params params.json
pruv build ${template.filename} --params params.json --out definition.json
parano1d-cli contract create definition.json --out object.json`;
  });

  const sdkSnippet = $derived.by(() => {
    return `import { rpc } from '@parano1d/sdk';

// @parano1d/sdk exports amounts, types, rpc, native, catalog.
// Canonical o1… address derivation runs on a node via paranoid_createObject.
// Note: parano1d requires unquoted u64 ints for deadline/caps and decimal strings for state/immediate.
const client = rpc.createClient({ url: '${rpcUrl}' });
const protocol = await client.call('paranoid_getContractProtocol', []);

const created = await client.call('paranoid_createObject', [
  ${customProgramJson.replace(/\n/g, '\n  ')}
]);
console.log('Address:', created.address, 'Opening:', created.opening_hex);`;
  });

  function pushLog(msg: string) {
    ownerLog = [`[${new Date().toLocaleTimeString()}] ${msg}`, ...ownerLog].slice(0, 12);
  }

  async function copyText(label: string, text: string) {
    try {
      await navigator.clipboard.writeText(text);
      onnotify(`Copied ${label} to clipboard`);
    } catch {
      onnotify(`Copy unavailable in this browser context`);
    }
  }

  function downloadBlob(filename: string, content: string) {
    const blob = new Blob([content], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    a.click();
    URL.revokeObjectURL(url);
    onnotify(`Downloaded ${filename}`);
  }

  function downloadJson() {
    downloadBlob(`${template.id}.custom_program.json`, customProgramJson);
  }

  function downloadSharedContract() {
    const rawName = (contractFilename ?? template.filename).replace(/\.pruv$/i, '');
    const contractFile = buildParano1dContractFile({
      name: rawName,
      openingHex: activeOpeningHex,
      proof: null
    });
    const safeBase =
      contractFile.name
        .replace(/[^a-zA-Z0-9._-]+/g, '-')
        .replace(/^[-.]+|[-.]+$/g, '') || template.id;
    downloadBlob(`${safeBase}.contract.json`, JSON.stringify(contractFile, null, 2));
  }

  function toggleLocalOwnerMode(next: boolean, checkboxEl?: HTMLInputElement) {
    ownerError = null;
    if (next && !isLoopbackRpcUrl(rpcUrl)) {
      localOwnerMode = false;
      if (checkboxEl) checkboxEl.checked = false;
      ownerError = `Local Owner Mode blocked: "${rpcUrl}" is not loopback (only http://127.0.0.1 or http://localhost allowed).`;
      return;
    }
    localOwnerMode = next;
    if (next) {
      pushLog(`Local Owner Mode enabled for loopback endpoint ${rpcUrl}`);
    } else {
      pushLog('Local Owner Mode disabled (read-only allowlist active)');
    }
  }

  async function testRpc() {
    rpcTesting = true;
    rpcProtocolJson = null;
    try {
      const protocol = await callReadOnlyRpc(
        rpcUrl,
        'paranoid_getContractProtocol',
        [],
        fetch,
        10_000,
        effectiveTransport
      );
      onrpcstatechange(rpcUrl, true);
      const via = effectiveTransport.useProxy ? 'via /api/rpc-proxy' : 'direct';
      rpcStatusMessage = `Connected to ${rpcUrl} (${via}, ${localOwnerMode ? 'Local Owner Mode' : 'read-only allowlist active'})`;
      rpcProtocolJson = JSON.stringify(protocol, null, 2);
      onnotify('Connected to local Parano1d node');
    } catch (err) {
      onrpcstatechange(rpcUrl, false);
      rpcStatusMessage = err instanceof Error ? `Offline — ${err.message}` : 'Offline — node unreachable';
    } finally {
      rpcTesting = false;
    }
  }

  async function createAndWatchObject() {
    ownerError = null;
    ownerBusy = true;
    try {
      const created = await callReadOnlyRpc<{
        object_id?: string;
        address?: string;
        opening_hex?: string;
      }>(
        rpcUrl,
        'paranoid_createObject',
        [rpcCreateObjectPayload],
        fetch,
        15_000,
        effectiveTransport
      );
      const hex = created?.opening_hex ?? activeOpeningHex;
      await callLocalOwnerRpc(
        rpcUrl,
        'paranoid_walletWatchObject',
        [hex],
        localOwnerMode,
        fetch,
        15_000,
        effectiveTransport
      );
      watchedObjectId = created?.object_id ?? created?.address ?? hex.slice(0, 16);
      pushLog(`Created & watched object ${watchedObjectId}`);
      onnotify('Object created and watched in local wallet');
    } catch (err) {
      ownerError = err instanceof Error ? err.message : 'Create & Watch failed';
    } finally {
      ownerBusy = false;
    }
  }

  async function fundObjectInstance() {
    ownerError = null;
    if (!isCanonicalU64(fundAmountStr) || !isCanonicalU64(fundFeeStr)) {
      ownerError = 'Funding amount and fee must be canonical decimal u64 strings.';
      return;
    }
    ownerBusy = true;
    try {
      const params = buildFundObjectParams(activeOpeningHex, fundAmountStr, fundFeeStr);
      const res = await callLocalOwnerRpc<{ txid?: string }>(
        rpcUrl,
        'paranoid_walletFundObject',
        params,
        localOwnerMode,
        fetch,
        30_000,
        effectiveTransport
      );
      pushLog(`Funded ${formatGroupedU64(BigInt(fundAmountStr))} μNOID (txid: ${res?.txid ?? 'submitted'})`);
      onnotify('Funding transaction submitted');
    } catch (err) {
      ownerError = err instanceof Error ? err.message : 'Fund failed';
    } finally {
      ownerBusy = false;
    }
  }

  async function inspectInstances() {
    ownerError = null;
    ownerBusy = true;
    try {
      const res = await callReadOnlyRpc<
        ObjectInstanceEntry[] | { slots?: ObjectInstanceEntry[]; instances?: ObjectInstanceEntry[] }
      >(
        rpcUrl,
        'paranoid_getObjectInstances',
        [activeOpeningHex, 0, 64],
        fetch,
        15_000,
        effectiveTransport
      );
      const list = Array.isArray(res) ? res : (res?.slots ?? res?.instances ?? []);
      liveInstances = list;
      instancesInspected = true;
      if (list[0]) {
        callSlotStr = String(list[0].slot_index);
        callCreationIdStr = String(list[0].creation_id);
      }
      pushLog(`Loaded ${list.length} live instance(s)`);
    } catch (err) {
      ownerError = err instanceof Error ? err.message : 'Failed to inspect instances';
    } finally {
      ownerBusy = false;
    }
  }

  async function previewObjectCall() {
    ownerError = null;
    if (
      !isCanonicalU64(callSlotStr) ||
      !isCanonicalU64(callCreationIdStr) ||
      !isCanonicalU64(callPayoutStr) ||
      !isCanonicalU64(callFeeStr)
    ) {
      ownerError = 'Slot index, creation ID, payout, and fee must be canonical decimal u64 strings.';
      return;
    }
    ownerBusy = true;
    try {
      const body = buildPreviewObjectCallBody({
        openingHex: activeOpeningHex,
        slotIndex: callSlotStr,
        creationId: callCreationIdStr,
        terminal: callTerminal,
        payoutAddress: opening.claimRecipient,
        payoutStr: callPayoutStr,
        feeStr: callFeeStr
      });
      const preview = await callLocalOwnerRpc<CallPreviewResult>(
        rpcUrl,
        'paranoid_previewObjectCall',
        [body],
        localOwnerMode,
        fetch,
        30_000,
        effectiveTransport
      );
      pendingCallBody = body;
      previewData = preview;
      showReviewModal = true;
      pushLog(`Previewed call txid=${preview.txid}`);
    } catch (err) {
      ownerError = err instanceof Error ? err.message : 'Call preview failed';
    } finally {
      ownerBusy = false;
    }
  }

  async function confirmReviewedCall() {
    if (!previewData || !pendingCallBody) return;
    ownerError = null;
    ownerBusy = true;
    try {
      const res = await executeReviewedObjectCall<{ txid?: string }>(
        rpcUrl,
        pendingCallBody,
        previewData,
        localOwnerMode,
        fetch,
        effectiveTransport
      );
      showReviewModal = false;
      pushLog(`Broadcast reviewed call txid=${res?.txid ?? previewData.txid}`);
      onnotify('Reviewed contract call submitted with expected_* guards');
      previewData = null;
      pendingCallBody = null;
    } catch (err) {
      ownerError = err instanceof Error ? err.message : 'Call execution failed';
    } finally {
      ownerBusy = false;
    }
  }

  function loadSampleReceipt() {
    const sample = {
      kind: 'contract',
      object_id: 'obj_' + activeOpeningHex.slice(0, 16),
      txid: '9c4a81f2d6b03e4a18f92045c112ab49e7710023c4a12098fe1122334477e0b3',
      claimed_height: '420482',
      merkle_proof: ['a1b2c3d4', 'e5f60718']
    };
    receiptInput = JSON.stringify(sample, null, 2);
    receiptError = null;
  }

  async function verifyReceipt() {
    receiptError = null;
    receiptResult = null;
    const validation = validateReceiptBounds(receiptInput);
    if (!validation.ok) {
      receiptError = validation.error ?? 'Invalid receipt';
      return;
    }

    const kind = validation.kind === 'contract' ? 'contract' : 'payment';
    const trimmed = receiptInput.trim();
    let parsed: Record<string, unknown> = {};
    if (trimmed.startsWith('{')) {
      parsed = JSON.parse(trimmed) as Record<string, unknown>;
    }
    const txid = typeof parsed.txid === 'string' ? parsed.txid : 'offline-receipt';
    const claimedHeight = typeof parsed.claimed_height === 'string' ? parsed.claimed_height : 'unknown';
    const hexPayload =
      typeof parsed.receipt_hex === 'string'
        ? parsed.receipt_hex
        : /^[0-9a-fA-F]+$/.test(trimmed)
          ? trimmed
          : null;

    if (rpcConnected && hexPayload) {
      try {
        const method = kind === 'contract' ? 'paranoid_verifyObjectReceipt' : 'paranoid_verifyReceipt';
        const res =
          (await callReadOnlyRpc<Record<string, unknown>>(
            rpcUrl,
            method,
            [hexPayload],
            fetch,
            15_000,
            effectiveTransport
          )) ?? {};
        const verified = typeof res.merkle_valid === 'boolean' ? res.merkle_valid : res.valid === true;
        receiptResult = {
          merkleValid: verified,
          canonical: typeof res.canonical === 'boolean' ? res.canonical : verified,
          liveUnspent: typeof res.live_unspent === 'boolean' ? res.live_unspent : null,
          txid: typeof res.txid === 'string' ? res.txid : txid,
          claimedHeight: typeof res.claimed_height === 'string' ? res.claimed_height : claimedHeight,
          kind,
          byteLength: validation.byteLength,
          note: `Verified via ${method} on ${rpcUrl}.`
        };
        return;
      } catch (err) {
        receiptError = err instanceof Error ? err.message : 'Node receipt verification failed';
        return;
      }
    }

    receiptResult = {
      merkleValid: null,
      canonical: null,
      liveUnspent: null,
      txid,
      claimedHeight,
      kind,
      byteLength: validation.byteLength,
      note: rpcConnected
        ? 'Format valid (proof not cryptographically verified offline). Connect a raw hex receipt from `parano1d-cli receipt` / `parano1d-cli contract receipt` to verify cryptographically via node RPC.'
        : 'Format valid (proof not cryptographically verified offline). Connect a local node (BYO-RPC) with a raw hex receipt to confirm Merkle proof, canonical header & live unspent status.'
    };
  }
</script>

<div class="h-full grid grid-cols-1 lg:grid-cols-12 overflow-auto lg:overflow-hidden">
  <!-- Left: Export Artifacts & V2-3 Commitment Address -->
  <div class="lg:col-span-7 border-b lg:border-b-0 lg:border-r border-hairline overflow-auto p-4 space-y-4">
    <div class="flex flex-wrap items-center justify-between gap-2">
      <div>
        <h2 class="text-sm font-semibold text-[#F3F4F6]">Export Contract Artifacts</h2>
        <p class="text-xs text-[#9CA3AF]">
          Pass <code class="text-cyanCtx">params.json</code> through <code class="text-cyanCtx">pruv</code> to produce <code class="text-cyanCtx">definition.json</code>, or download an unfunded <code class="text-cyanCtx">parano1d-contract</code> v1 file (<code class="text-cyanCtx">proof: null</code>) for the desktop wallet (<code class="text-cyanCtx">F7 → Open file</code>).
        </p>
      </div>
      <div class="flex flex-wrap items-center gap-2">
        <button
          type="button"
          data-testid="btn-download-shared-contract"
          onclick={downloadSharedContract}
          class="px-3 py-1.5 rounded-md text-xs font-mono bg-emeraldOk/15 hover:bg-emeraldOk/25 text-emeraldOk border border-emeraldOk/35 transition cursor-pointer"
        >
          Download Shared Contract (.json)
        </button>
        <button
          type="button"
          data-testid="btn-download-json"
          onclick={downloadJson}
          class="px-3 py-1.5 rounded-md text-xs font-mono bg-elevated hover:bg-[#1E242E] text-amberAccent border border-amberAccent/30 transition cursor-pointer"
        >
          Download JSON
        </button>
      </div>
    </div>

    <!-- V2-3 Offline Encoded Commitment Address + 699B Opening Hex + QR -->
    <div data-testid="export-encoded-card" class="clause-card rounded-lg bg-panel border border-hairline p-4 flex flex-col sm:flex-row gap-3.5 items-start">
      <div class="flex-1 min-w-0 space-y-2 w-full">
        <div class="flex flex-wrap items-center justify-between gap-2">
          <div class="flex items-center gap-2">
            <span class="text-xs font-mono font-semibold text-[#F3F4F6]">NOIDOBJ3 Opening (699 bytes)</span>
            {#if compiledAddress}
              <span class="text-[10px] font-mono px-1.5 py-0.5 rounded bg-emeraldOk/15 text-emeraldOk border border-emeraldOk/30">clause-encoder</span>
            {:else}
              <span class="text-[10px] font-mono px-1.5 py-0.5 rounded bg-amberAccent/15 text-amberAccent border border-amberAccent/30">Compile for o1… address</span>
            {/if}
          </div>
          {#if onsendtodecompiler}
            <button
              type="button"
              data-testid="btn-export-send-decompiler"
              onclick={() => onsendtodecompiler(activeOpeningHex)}
              class="text-[11px] font-mono text-amberAccent hover:text-amber-300 cursor-pointer"
            >
              Send to Decompiler →
            </button>
          {/if}
        </div>

        {#if compiledAddress}
          <div class="space-y-0.5">
            <div class="flex items-center justify-between">
              <span class="text-[10px] font-mono uppercase tracking-wider text-[#64748B]">Commitment Address (Poseidon2b)</span>
              <button type="button" onclick={() => copyText('o1 address', compiledAddress ?? '')} class="text-[10px] font-mono text-cyanCtx hover:text-cyan-300 cursor-pointer">Copy</button>
            </div>
            <div data-testid="export-o1-address" class="p-2 rounded bg-obsidian border border-hairline font-mono text-[11px] text-cyanCtx break-all select-all">
              {compiledAddress}
            </div>
          </div>
        {/if}

        {#if compiledCodeId}
          <div class="space-y-0.5">
            <div class="flex items-center justify-between">
              <span class="text-[10px] font-mono uppercase tracking-wider text-[#64748B]">Code ID (Program Hash)</span>
              <button type="button" onclick={() => copyText('code_id', compiledCodeId ?? '')} class="text-[10px] font-mono text-cyanCtx hover:text-cyan-300 cursor-pointer">Copy</button>
            </div>
            <div data-testid="export-code-id" class="p-2 rounded bg-obsidian border border-hairline font-mono text-[11px] text-[#E5E7EB] break-all select-all">
              {compiledCodeId}
            </div>
          </div>
        {/if}

        <div class="space-y-0.5">
          <div class="flex items-center justify-between">
            <span class="text-[10px] font-mono uppercase tracking-wider text-[#64748B]">opening_hex ({activeOpeningHex.length / 2} bytes)</span>
            <button type="button" onclick={() => copyText('opening_hex', activeOpeningHex)} class="text-[10px] font-mono text-amberAccent hover:text-amber-300 cursor-pointer">Copy</button>
          </div>
          <div data-testid="export-opening-hex" class="p-2 rounded bg-obsidian border border-hairline font-mono text-[10px] text-[#9CA3AF] break-all max-h-16 overflow-auto">
            {activeOpeningHex}
          </div>
        </div>
      </div>

      {#if qrSvg}
        <div
          data-testid="export-funding-qr"
          class="shrink-0 p-2 rounded-md bg-obsidian border border-hairline flex flex-col items-center gap-1"
          title="Scan to fund commitment address"
        >
          {@html qrSvg}
          <span class="text-[9px] font-mono text-[#64748B]">Funding QR</span>
        </div>
      {/if}
    </div>

    <div class="clause-card rounded-lg bg-panel border border-hairline overflow-hidden">
      <div class="px-3 py-2 bg-[#121721] border-b border-hairline flex items-center justify-between">
        <span class="text-xs font-mono font-medium text-[#F1F5F9]">parano1d-cli contract</span>
        <button
          type="button"
          data-testid="copy-cli"
          onclick={() => copyText('CLI command', cliSnippet)}
          class="text-[11px] font-mono text-amberAccent hover:text-amber-300 cursor-pointer"
        >
          Copy
        </button>
      </div>
      <pre data-testid="cli-snippet" class="p-3 text-xs font-mono text-[#D1D5DB] overflow-x-auto leading-relaxed">{cliSnippet}</pre>
    </div>

    <div class="clause-card rounded-lg bg-panel border border-hairline overflow-hidden">
      <div class="px-3 py-2 bg-[#121721] border-b border-hairline flex items-center justify-between">
        <span class="text-xs font-mono font-medium text-[#F1F5F9]">@parano1d/sdk (TypeScript)</span>
        <button
          type="button"
          data-testid="copy-sdk"
          onclick={() => copyText('SDK snippet', sdkSnippet)}
          class="text-[11px] font-mono text-amberAccent hover:text-amber-300 cursor-pointer"
        >
          Copy
        </button>
      </div>
      <pre class="p-3 text-xs font-mono text-[#D1D5DB] overflow-x-auto max-h-52 leading-relaxed">{sdkSnippet}</pre>
    </div>

    <div class="clause-card rounded-lg bg-panel border border-hairline overflow-hidden">
      <div class="px-3 py-2 bg-[#121721] border-b border-hairline flex items-center justify-between">
        <span class="text-xs font-mono font-medium text-[#F1F5F9]">custom_program JSON (parano1d RPC wire format)</span>
        <button
          type="button"
          data-testid="copy-json"
          onclick={() => copyText('custom_program JSON', customProgramJson)}
          class="text-[11px] font-mono text-amberAccent hover:text-amber-300 cursor-pointer"
        >
          Copy
        </button>
      </div>
      <pre class="p-3 text-xs font-mono text-[#D1D5DB] overflow-x-auto max-h-52 leading-relaxed">{customProgramJson}</pre>
    </div>
  </div>

  <!-- Right: BYO-RPC + V2-4 Local Owner Mode + Portable Receipt Verifier -->
  <div class="lg:col-span-5 overflow-auto p-4 space-y-4 bg-[#0B0E13]">
    <div class="clause-card p-4 rounded-lg bg-panel border border-hairline space-y-3">
      <div class="space-y-1">
        <div class="flex flex-wrap items-center justify-between gap-2">
          <h3 class="text-xs font-semibold uppercase tracking-wider text-amberAccent">Optional Local Node (BYO-RPC)</h3>
          <div class="flex items-center gap-1.5 font-mono text-[10px]">
            <span
              class="inline-flex items-center gap-1 px-1.5 py-0.5 rounded border {rpcConnected
                ? 'bg-emeraldOk/15 text-emeraldOk border-emeraldOk/30'
                : 'bg-elevated text-[#94A3B8] border-hairline'}"
            >
              <span class="w-1.5 h-1.5 rounded-full {rpcConnected ? 'bg-emeraldOk' : 'bg-[#64748B]'}"></span>
              {rpcConnected ? 'Online' : 'Offline'}
            </span>
            {#if isLoopback && localRpcProxyAvailable && useLocalRpcProxy}
              <span class="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-cyanCtx/10 text-cyanCtx border border-cyanCtx/30">
                Proxy Active
              </span>
            {/if}
          </div>
        </div>
        <p class="text-xs text-[#94A3B8]">
          Zero hosted node required. Read-only allowlist active by default; wallet spend methods require explicit loopback Local Owner Mode.
        </p>
      </div>

      <div class="flex gap-2">
        <input
          id="rpc-url-input"
          data-testid="rpc-url-input"
          type="text"
          bind:value={rpcUrl}
          class="flex-1 bg-obsidian border border-hairline focus:border-amberAccent rounded px-2.5 py-1.5 text-xs font-mono text-[#F3F4F6] focus:outline-none"
        />
        <button
          id="btn-test-rpc"
          data-testid="btn-test-rpc"
          type="button"
          disabled={rpcTesting}
          onclick={testRpc}
          class="px-3 py-1.5 rounded text-xs font-medium bg-elevated hover:bg-[#1E242E] disabled:opacity-60 text-[#F3F4F6] border border-hairline transition cursor-pointer shrink-0"
        >
          {rpcTesting ? 'Testing…' : 'Test Connection'}
        </button>
      </div>

      <div
        data-testid="rpc-status-box"
        class="p-2.5 rounded bg-obsidian border text-xs font-mono {rpcConnected
          ? 'border-emeraldOk/40 text-emeraldOk'
          : 'border-hairline text-[#9CA3AF]'}"
      >
        Status: {rpcStatusMessage}
      </div>

      {#if rpcProtocolJson}
        <pre data-testid="rpc-protocol-json" class="p-2.5 rounded bg-obsidian border border-hairline text-[10.5px] font-mono text-cyanCtx overflow-auto max-h-32">{rpcProtocolJson}</pre>
      {/if}

      {#if isLoopback && localRpcProxyAvailable}
        <label class="flex items-center gap-2 text-[11px] font-mono text-[#D1D5DB] cursor-pointer select-none">
          <input
            type="checkbox"
            data-testid="toggle-local-rpc-proxy"
            bind:checked={useLocalRpcProxy}
            class="accent-emeraldOk"
          />
          <span>Route loopback RPC via <code class="text-cyanCtx">/api/rpc-proxy</code> <span class="text-[#64748B]">(avoids browser CORS)</span></span>
        </label>
      {:else if isLoopback}
        <div
          data-testid="rpc-cors-hint"
          class="p-2 rounded bg-obsidian border border-amberAccent/30 font-mono text-[10.5px] text-amberAccent leading-relaxed"
        >
          Tip: <code class="text-[#F3F4F6]">parano1d</code> rejects browser CORS preflights (<code>403</code>). Launch local Docker with
          <code class="text-cyanCtx">--network host -e CLAUSE_ENABLE_LOCAL_RPC_PROXY=1</code> to route loopback RPC through <code class="text-cyanCtx">/api/rpc-proxy</code>.
        </div>
      {/if}

      <!-- V2-4 Loopback-Only Local Owner Mode Toggle -->
      <div class="pt-2 border-t border-hairline space-y-2.5">
        <label class="flex items-start gap-2 cursor-pointer select-none">
          <input
            type="checkbox"
            data-testid="toggle-local-owner-mode"
            checked={localOwnerMode}
            onchange={(e) => {
              const el = e.currentTarget as HTMLInputElement;
              toggleLocalOwnerMode(el.checked, el);
            }}
            class="mt-0.5 accent-amberAccent"
          />
          <span class="text-xs text-[#F3F4F6]">
            Enable Local Owner Mode <span class="font-mono text-[10px] text-amberAccent">(Loopback Only)</span>
            <span class="block text-[10.5px] text-[#64748B]">
              Restricted strictly to <code>127.0.0.1</code> or <code>localhost</code>. Enables Create, Watch, Fund, Preview &amp; guarded Call.
            </span>
          </span>
        </label>

        {#if ownerError}
          <div data-testid="owner-mode-error" class="p-2 rounded bg-crimsonErr/15 border border-crimsonErr/35 font-mono text-[11px] text-crimsonErr">
            {ownerError}
          </div>
        {/if}

        {#if localOwnerMode}
          <div data-testid="owner-mode-controls" class="p-3 rounded bg-obsidian border border-amberAccent/30 space-y-2.5">
            <div class="flex flex-wrap gap-1.5">
              <button
                type="button"
                data-testid="btn-owner-create-watch"
                disabled={ownerBusy}
                onclick={createAndWatchObject}
                class="px-2.5 py-1 rounded text-[11px] font-mono bg-elevated hover:bg-[#1E242E] text-emeraldOk border border-emeraldOk/30 cursor-pointer"
              >
                1. Create &amp; Watch
              </button>
              <button
                type="button"
                data-testid="btn-owner-instances"
                disabled={ownerBusy}
                onclick={inspectInstances}
                class="px-2.5 py-1 rounded text-[11px] font-mono bg-elevated hover:bg-[#1E242E] text-cyanCtx border border-cyanCtx/30 cursor-pointer"
              >
                3. Inspect Instances
              </button>
            </div>

            <div class="grid grid-cols-3 gap-1.5 text-[10.5px] font-mono">
              <input type="text" bind:value={fundAmountStr} placeholder="amount μNOID" class="bg-panel border border-hairline rounded px-2 py-1 text-[#F3F4F6] tabular" />
              <input type="text" bind:value={fundFeeStr} placeholder="fee μNOID" class="bg-panel border border-hairline rounded px-2 py-1 text-[#F3F4F6] tabular" />
              <button
                type="button"
                data-testid="btn-owner-fund"
                disabled={ownerBusy}
                onclick={fundObjectInstance}
                class="rounded bg-amberAccent/15 hover:bg-amberAccent/25 text-amberAccent border border-amberAccent/40 cursor-pointer"
              >
                2. Fund
              </button>
            </div>

            {#if liveInstances.length > 0}
              <div class="space-y-1 text-[10px] font-mono text-[#9CA3AF]">
                {#each liveInstances as inst}
                  <div class="px-2 py-1 rounded bg-panel border border-hairline flex justify-between tabular">
                    <span>slot {inst.slot_index} · id {inst.creation_id}</span>
                    <span class="text-emeraldOk">{inst.value ?? inst.balance_micronoid ?? inst.amount_micronoid ?? inst.amount ?? '—'} μNOID</span>
                  </div>
                {/each}
              </div>
            {:else if instancesInspected}
              <div data-testid="instances-empty-state" class="px-2 py-1.5 rounded bg-panel border border-hairline text-[10px] font-mono text-[#64748B]">
                No live funded instances found for this opening yet.
              </div>
            {/if}

            <div class="pt-2 border-t border-hairline/70 space-y-1.5">
              <div class="text-[10px] font-mono uppercase tracking-wider text-[#64748B]">4. Preview &amp; Call (Two-Step Guard)</div>
              <div class="grid grid-cols-2 gap-1.5 text-[10.5px] font-mono">
                <input type="text" bind:value={callSlotStr} placeholder="slot_index" class="bg-panel border border-hairline rounded px-2 py-1 text-[#F3F4F6]" />
                <input type="text" bind:value={callCreationIdStr} placeholder="creation_id" class="bg-panel border border-hairline rounded px-2 py-1 text-[#F3F4F6]" />
                <input type="text" bind:value={callPayoutStr} disabled={callTerminal} placeholder="payout μNOID" class="bg-panel border border-hairline rounded px-2 py-1 text-[#F3F4F6] disabled:opacity-40" />
                <input type="text" bind:value={callFeeStr} placeholder="fee μNOID" class="bg-panel border border-hairline rounded px-2 py-1 text-[#F3F4F6]" />
              </div>
              <div class="flex items-center justify-between gap-2">
                <label class="flex items-center gap-1.5 text-[10.5px] font-mono text-[#D1D5DB] cursor-pointer">
                  <input type="checkbox" bind:checked={callTerminal} class="accent-amberAccent" />
                  terminal close
                </label>
                <button
                  type="button"
                  data-testid="btn-owner-preview"
                  disabled={ownerBusy}
                  onclick={previewObjectCall}
                  class="px-2.5 py-1 rounded text-[11px] font-mono bg-amberAccent hover:bg-amber-400 text-[#0B0D10] font-semibold cursor-pointer"
                >
                  Preview Call…
                </button>
              </div>
            </div>

            {#if ownerLog.length > 0}
              <div class="space-y-0.5 max-h-24 overflow-auto font-mono text-[9.5px] text-[#64748B]">
                {#each ownerLog as line}
                  <div>{line}</div>
                {/each}
              </div>
            {/if}
          </div>
        {/if}
      </div>

      <div class="space-y-1">
        <div class="text-[10px] font-mono uppercase tracking-wider text-[#64748B]">
          {localOwnerMode ? 'Active Methods (Read-Only + Loopback Owner)' : 'Allowed Read-Only Methods'}
        </div>
        <div class="flex flex-wrap gap-1">
          {#each ALLOWED_RPC_METHODS as method}
            <span class="px-1.5 py-0.5 rounded bg-obsidian border border-hairline font-mono text-[9.5px] text-[#9CA3AF]">
              {method}
            </span>
          {/each}
          {#if localOwnerMode}
            {#each LOCAL_OWNER_RPC_METHODS as method}
              <span class="px-1.5 py-0.5 rounded bg-amberAccent/10 border border-amberAccent/30 font-mono text-[9.5px] text-amberAccent">
                {method}
              </span>
            {/each}
          {/if}
        </div>
      </div>
    </div>

    <div class="clause-card p-4 rounded-lg bg-panel border border-hairline space-y-3">
      <div class="flex items-center justify-between gap-2">
        <h3 class="text-xs font-semibold uppercase tracking-wider text-[#94A3B8]">Portable Receipt Verifier</h3>
        <button
          type="button"
          data-testid="btn-load-sample-receipt"
          onclick={loadSampleReceipt}
          class="text-[11px] font-mono text-cyanCtx hover:text-cyan-300 cursor-pointer"
        >
          Load Sample
        </button>
      </div>
      <textarea
        id="receipt-input"
        data-testid="receipt-input"
        rows="4"
        spellcheck="false"
        bind:value={receiptInput}
        placeholder="Paste exported payment receipt (≤128 KiB) or contract call receipt (≤1,110,624 B)..."
        class="w-full bg-obsidian border border-hairline focus:border-amberAccent rounded p-2.5 text-xs font-mono text-[#F3F4F6] focus:outline-none resize-none"
      ></textarea>
      <button
        id="btn-verify-receipt"
        data-testid="btn-verify-receipt"
        type="button"
        onclick={verifyReceipt}
        class="w-full py-1.5 rounded text-xs font-semibold bg-elevated hover:bg-[#1E242E] text-[#F3F4F6] border border-hairline transition cursor-pointer"
      >
        Verify Receipt ({rpcConnected ? 'Node + Canonical' : 'Offline Bounds Check'})
      </button>

      {#if receiptError}
        <div data-testid="receipt-error" class="p-2.5 rounded bg-crimsonErr/15 border border-crimsonErr/35 font-mono text-xs text-crimsonErr">
          {receiptError}
        </div>
      {/if}

      {#if receiptResult}
        <div data-testid="receipt-result" class="p-3 rounded bg-obsidian border border-hairline space-y-2.5 text-xs">
          <div class="flex flex-wrap gap-1.5 font-mono text-[10.5px]">
            <span
              data-testid="badge-merkle"
              class="px-2 py-0.5 rounded border {receiptResult.merkleValid === true
                ? 'bg-emeraldOk/15 text-emeraldOk border-emeraldOk/30'
                : receiptResult.merkleValid === false
                  ? 'bg-crimsonErr/15 text-crimsonErr border-crimsonErr/30'
                  : 'bg-amberAccent/15 text-amberAccent border-amberAccent/30'}"
            >
              {receiptResult.merkleValid === true
                ? '✓ merkle_valid'
                : receiptResult.merkleValid === false
                  ? '✕ merkle_invalid'
                  : '○ Format valid (proof not cryptographically verified offline)'}
            </span>
            <span
              data-testid="badge-canonical"
              class="px-2 py-0.5 rounded border {receiptResult.canonical === true
                ? 'bg-emeraldOk/15 text-emeraldOk border-emeraldOk/30'
                : receiptResult.canonical === false
                  ? 'bg-crimsonErr/15 text-crimsonErr border-crimsonErr/30'
                  : 'bg-amberAccent/15 text-amberAccent border-amberAccent/30'}"
            >
              {receiptResult.canonical === true
                ? '✓ canonical'
                : receiptResult.canonical === false
                  ? '✕ canonical'
                  : '○ canonical (connect node)'}
            </span>
            <span
              data-testid="badge-unspent"
              class="px-2 py-0.5 rounded border {receiptResult.liveUnspent === true
                ? 'bg-emeraldOk/15 text-emeraldOk border-emeraldOk/30'
                : receiptResult.liveUnspent === false
                  ? 'bg-crimsonErr/15 text-crimsonErr border-crimsonErr/30'
                  : 'bg-[#1E242E] text-[#9CA3AF] border-hairline'}"
            >
              {receiptResult.liveUnspent === true
                ? '✓ live_unspent'
                : receiptResult.liveUnspent === false
                  ? '✕ spent'
                  : '○ live_unspent (connect node)'}
            </span>
          </div>
          <div class="font-mono text-[11px] text-[#9CA3AF] space-y-1 tabular">
            <div class="flex justify-between gap-2">
              <span>txid:</span>
              <span class="text-[#F3F4F6] truncate">{receiptResult.txid}</span>
            </div>
            <div class="flex justify-between gap-2">
              <span>claimed_height:</span>
              <span class="text-[#F3F4F6]">{receiptResult.claimedHeight}</span>
            </div>
            <div class="flex justify-between gap-2">
              <span>type / size:</span>
              <span class="text-[#F3F4F6]">{receiptResult.kind} · {receiptResult.byteLength.toLocaleString()} B</span>
            </div>
          </div>
          <p class="text-[11px] text-[#9CA3AF] leading-relaxed">{receiptResult.note}</p>
        </div>
      {/if}
    </div>
  </div>
</div>

<!-- Mandatory Two-Step Review Modal for paranoid_walletCallObject -->
{#if showReviewModal && previewData}
  <div class="fixed inset-0 z-50 bg-black/70 backdrop-blur-xs flex items-center justify-center p-4" role="dialog" aria-modal="true" aria-label="Review Contract Call">
    <div data-testid="owner-review-modal" class="clause-card w-full max-w-lg rounded-xl bg-panel border border-amberAccent/50 shadow-[0_24px_60px_rgba(0,0,0,0.68)] overflow-hidden">
      <div class="px-4 py-3 bg-elevated border-b border-hairline flex items-center justify-between">
        <h3 class="text-sm font-semibold text-amberAccent">Review Contract Call (Expected Guards Bound)</h3>
        <button type="button" onclick={() => (showReviewModal = false)} class="text-xs font-mono text-[#9CA3AF] hover:text-[#F3F4F6] cursor-pointer">✕</button>
      </div>
      <div class="p-4 space-y-2 font-mono text-xs tabular">
        <div class="flex justify-between gap-2"><span class="text-[#64748B]">expected_txid</span><span class="text-[#F3F4F6] truncate">{previewData.txid}</span></div>
        <div class="flex justify-between gap-2"><span class="text-[#64748B]">expected_call_height</span><span class="text-cyanCtx">{previewData.call_height}</span></div>
        <div class="flex justify-between gap-2"><span class="text-[#64748B]">expected_authority</span><span class="text-[#F3F4F6] truncate">{previewData.authority}</span></div>
        <div class="flex justify-between gap-2"><span class="text-[#64748B]">expected_recovery</span><span class="text-[#F3F4F6] truncate">{previewData.recovery}</span></div>
        <div class="pt-2 border-t border-hairline grid grid-cols-3 gap-2">
          <div class="p-2 rounded bg-obsidian border border-hairline"><div class="text-[9.5px] text-[#64748B]">fee</div><div class="text-[#F3F4F6]">{previewData.fee}</div></div>
          <div class="p-2 rounded bg-obsidian border border-hairline"><div class="text-[9.5px] text-[#64748B]">retained</div><div class="text-emeraldOk">{previewData.retained}</div></div>
          <div class="p-2 rounded bg-obsidian border border-hairline"><div class="text-[9.5px] text-[#64748B]">payout</div><div class="text-amberAccent">{previewData.payout}</div></div>
        </div>
        <pre class="p-2 rounded bg-obsidian border border-hairline text-[10px] text-[#9CA3AF] overflow-auto max-h-24">{JSON.stringify(previewData.successor, null, 2)}</pre>
      </div>
      <div class="px-4 py-3 bg-elevated border-t border-hairline flex justify-end gap-2">
        <button type="button" onclick={() => (showReviewModal = false)} class="px-3 py-1.5 rounded text-xs font-mono bg-obsidian border border-hairline text-[#9CA3AF] cursor-pointer">Cancel</button>
        <button type="button" data-testid="btn-confirm-reviewed-call" disabled={ownerBusy} onclick={confirmReviewedCall} class="px-3 py-1.5 rounded text-xs font-mono font-semibold bg-amberAccent hover:bg-amber-400 text-[#0B0D10] cursor-pointer">
          Confirm &amp; Broadcast Call
        </button>
      </div>
    </div>
  </div>
{/if}
