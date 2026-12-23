<script lang="ts">
  import {
    TEMPLATES,
    countActiveInstructions,
    decodeOpeningHex,
    encodeOpeningHex,
    getTemplateById,
    openingFromDefinition,
    runSecurityAudit,
    type CallContext,
    type DecodedOpening,
    type Instruction,
    type SecurityAuditReport
  } from '@clause/abi3';
  import { onMount } from 'svelte';
  import {
    checkApiHealth,
    compileContract,
    verifyContract,
    type ApiDiagnostic,
    type VerifyResponse
  } from '$lib/api';
  import ApiStatusPopover from '$lib/components/ApiStatusPopover.svelte';
  import Decompiler from '$lib/components/Decompiler.svelte';
  import ExportPanel from '$lib/components/ExportPanel.svelte';
  import GitHubImportModal from '$lib/components/GitHubImportModal.svelte';
  import Rail, { type TabId } from '$lib/components/Rail.svelte';
  import SecurityAuditDrawer from '$lib/components/SecurityAuditDrawer.svelte';
  import StepDebugger from '$lib/components/StepDebugger.svelte';
  import TopBar from '$lib/components/TopBar.svelte';
  import Workbench from '$lib/components/Workbench.svelte';
  import WorkspaceDrawer from '$lib/components/WorkspaceDrawer.svelte';
  import { countStateDeclarations } from '$lib/editor/pruvIntelligence';
  import { importGitHubFilesIntoWorkspace, type ImportedGitHubFile } from '$lib/github';
  import { decodeShareHash, encodeShareHash } from '$lib/permalink';
  import { DEFAULT_RPC_URL } from '$lib/rpc';
  import {
    addContractFile,
    addParamProfile,
    createDefaultWorkspace,
    deleteContractFile,
    duplicateContractFile,
    exportWorkspaceBundle,
    importWorkspaceBundle,
    loadWorkspace,
    persistWorkspace,
    renameContractFile,
    saveOpeningArtifact,
    type WorkspaceOpeningArtifact,
    type WorkspaceState
  } from '$lib/workspace';

  const defaultTemplate = TEMPLATES[0];

  let activeTab = $state<TabId>('workbench');
  let selectedPresetId = $state(defaultTemplate.id);
  let source = $state(defaultTemplate.source);
  let params = $state<Record<string, string | boolean>>({ ...defaultTemplate.defaultParams });
  let activeOpening = $state<DecodedOpening>(defaultTemplate.defaultOpening);
  let debuggerOpening = $state<DecodedOpening>(defaultTemplate.defaultOpening);
  let debuggerSourceLabel = $state(defaultTemplate.filename);
  let diagnostics = $state<ApiDiagnostic[]>([]);
  let verifyResult = $state<VerifyResponse | null>(null);
  let bugInjected = $state(false);
  let compiling = $state(false);
  let apiMode = $state<'online' | 'offline'>('offline');
  let localRpcProxyAvailable = $state(false);
  let rpcUrl = $state(DEFAULT_RPC_URL);
  let rpcConnected = $state(false);
  let toast = $state<string | null>(null);
  let toastTimer: ReturnType<typeof setTimeout> | null = null;
  let workspace = $state<WorkspaceState>(createDefaultWorkspace());
  let workspaceCollapsed = $state(false);
  let mobileWorkspaceOpen = $state(false);
  let apiPopoverOpen = $state(false);
  let ghModalOpen = $state(false);
  let ghInitialQuery = $state('');
  let sharedSnapshotActive = $state(false);
  let externalDebuggerCall = $state<{ seq: number; context: CallContext } | null>(null);
  let externalCallSeq = 0;
  let compiledAddress = $state<string | null>(null);
  let compiledOpeningHex = $state<string | null>(null);
  let compiledCodeId = $state<string | null>(null);
  let compiledSource = $state<string | null>(null);

  function saveWs(next: WorkspaceState) {
    workspace = next;
    void persistWorkspace(next);
  }

  function syncActiveFileSource(nextSource: string) {
    if (sharedSnapshotActive) return;
    const active = workspace.files.find((f) => f.id === workspace.activeFileId);
    if (!active) return;
    const now = new Date().toISOString();
    saveWs({
      ...workspace,
      files: workspace.files.map((f) => (f.id === active.id ? { ...f, source: nextSource, updatedAt: now } : f))
    });
  }

  function syncActiveProfileParam(name: string, value: string | boolean) {
    if (sharedSnapshotActive) return;
    const active = workspace.files.find((f) => f.id === workspace.activeFileId);
    if (!active) return;
    const now = new Date().toISOString();
    saveWs({
      ...workspace,
      profiles: workspace.profiles.map((p) =>
        p.id === active.activeProfileId ? { ...p, params: { ...p.params, [name]: value }, updatedAt: now } : p
      )
    });
  }

  function handleSelectWorkspaceFile(fileId: string) {
    const file = workspace.files.find((f) => f.id === fileId);
    if (!file) return;
    const tpl = getTemplateById(file.presetId);
    const prof = workspace.profiles.find((p) => p.id === file.activeProfileId);
    sharedSnapshotActive = false;
    saveWs({ ...workspace, activeFileId: fileId });
    selectedPresetId = tpl.id;
    source = file.source;
    params = prof ? { ...prof.params } : { ...tpl.defaultParams };
    activeOpening = tpl.defaultOpening;
    debuggerOpening = tpl.defaultOpening;
    debuggerSourceLabel = file.name;
    diagnostics = [];
    verifyResult = null;
    compiledSource = null;
    bugInjected = file.source === tpl.buggySource;
    mobileWorkspaceOpen = false;
  }

  function handleNewWorkspaceFile(name: string) {
    const cleanName = name.endsWith('.pruv') ? name : `${name}.pruv`;
    const { workspace: next } = addContractFile(workspace, name, source, selectedPresetId, params);
    sharedSnapshotActive = false;
    debuggerSourceLabel = cleanName;
    saveWs(next);
    mobileWorkspaceOpen = false;
    showToast(`Created ${cleanName}`);
  }

  function handleSaveSharedSnapshot() {
    const base = template.filename.replace(/\.pruv$/, '');
    const snapName = `${base}.snapshot.pruv`;
    const { workspace: next } = addContractFile(workspace, snapName, source, selectedPresetId, params);
    sharedSnapshotActive = false;
    debuggerSourceLabel = snapName;
    saveWs(next);
    showToast(`Saved snapshot as ${snapName}`);
  }

  function handleSelectProfile(profileId: string) {
    if (sharedSnapshotActive) return;
    const prof = workspace.profiles.find((p) => p.id === profileId);
    if (!prof) return;
    params = { ...prof.params };
    saveWs({
      ...workspace,
      files: workspace.files.map((f) =>
        f.id === workspace.activeFileId ? { ...f, activeProfileId: profileId } : f
      )
    });
    showToast(`Switched params profile to ${prof.name}`);
  }

  function handleExportBundle() {
    const raw = exportWorkspaceBundle(workspace);
    const blob = new Blob([raw], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'clause-workspace.json';
    a.click();
    URL.revokeObjectURL(url);
    showToast('Exported clause-workspace.json');
  }

  function handleImportBundle(rawJson: string) {
    try {
      const imported = importWorkspaceBundle(rawJson);
      saveWs(imported);
      const active = imported.files.find((f) => f.id === imported.activeFileId) ?? imported.files[0]!;
      handleSelectWorkspaceFile(active.id);
      showToast(`Imported workspace (${imported.files.length} files)`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Failed to import workspace bundle');
    }
  }

  function handleGitHubImport(files: ImportedGitHubFile[], label: string) {
    const result = importGitHubFilesIntoWorkspace(workspace, files);
    saveWs(result.workspace);
    if (result.lastFileId) {
      const targetFile = result.workspace.files.find((f) => f.id === result.lastFileId);
      if (targetFile) {
        sharedSnapshotActive = false;
        source = targetFile.source;
        const prof = result.workspace.profiles.find((p) => p.id === targetFile.activeProfileId);
        if (prof && Object.keys(prof.params).length > 0) {
          params = { ...prof.params };
        }
        debuggerSourceLabel = targetFile.name;
        diagnostics = [];
        verifyResult = null;
        compiledSource = null;
        bugInjected = false;
      }
    }
    mobileWorkspaceOpen = false;
    activeTab = 'workbench';
    showToast(
      `Imported ${result.importedPruv} .pruv and ${result.importedOpenings} opening(s) from ${label}`
    );
  }

  function handleLoadArtifact(art: WorkspaceOpeningArtifact) {
    try {
      const decoded = decodeOpeningHex(art.openingHex);
      activeOpening = decoded;
      debuggerOpening = decoded;
      debuggerSourceLabel = art.name;
      if (art.address) compiledAddress = art.address;
      compiledOpeningHex = art.openingHex;
      mobileWorkspaceOpen = false;
      showToast(`Loaded artifact ${art.name}`);
    } catch {
      showToast(`Failed to decode artifact ${art.name}`);
    }
  }

  const template = $derived(getTemplateById(selectedPresetId));

  const activeWorkspaceFile = $derived(
    sharedSnapshotActive ? undefined : workspace.files.find((f) => f.id === workspace.activeFileId)
  );
  const displayFilename = $derived(
    sharedSnapshotActive ? template.filename : (activeWorkspaceFile?.name ?? template.filename)
  );

  const activeOpCount = $derived(countActiveInstructions(activeOpening.program));

  const stateUsed = $derived(countStateDeclarations(source));

  const scratchUsed = $derived.by(() => {
    const used = new Set<string>();
    for (const inst of activeOpening.program) {
      if (inst.destination === 'scratch0' || inst.destination === 'scratch1') used.add(inst.destination);
      if (inst.left === 'scratch0' || inst.left === 'scratch1') used.add(inst.left);
      if (inst.right === 'scratch0' || inst.right === 'scratch1') used.add(inst.right);
      if (inst.predicate.source === 'scratch0' || inst.predicate.source === 'scratch1') used.add(inst.predicate.source);
    }
    return used.size;
  });

  function clearToast() {
    if (toastTimer) {
      clearTimeout(toastTimer);
      toastTimer = null;
    }
    toast = null;
  }

  function showToast(message: string) {
    toast = message;
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      toast = null;
      toastTimer = null;
    }, 2800);
  }

  function clearShareHashIfPresent() {
    if (typeof window !== 'undefined' && window.location.hash.startsWith('#s=')) {
      window.history.replaceState(null, '', `${window.location.pathname}${window.location.search}`);
    }
  }

  function selectPreset(id: string) {
    const next = getTemplateById(id);
    sharedSnapshotActive = false;
    clearShareHashIfPresent();

    // Switch to existing workspace file for this template, or create a new one with its matching params
    const existing = workspace.files.find(
      (f) => f.presetId === next.id && f.name === next.filename
    );
    if (existing) {
      const prof = workspace.profiles.find((p) => p.id === existing.activeProfileId);
      saveWs({ ...workspace, activeFileId: existing.id });
      selectedPresetId = next.id;
      source = existing.source;
      params = prof ? { ...prof.params } : { ...next.defaultParams };
      debuggerSourceLabel = existing.name;
      bugInjected = existing.source === next.buggySource;
    } else {
      const { workspace: nextWs } = addContractFile(
        workspace,
        next.filename,
        next.source,
        next.id,
        { ...next.defaultParams }
      );
      saveWs(nextWs);
      selectedPresetId = next.id;
      source = next.source;
      params = { ...next.defaultParams };
      debuggerSourceLabel = next.filename;
      bugInjected = false;
    }

    activeOpening = next.defaultOpening;
    debuggerOpening = next.defaultOpening;
    diagnostics = [];
    verifyResult = null;
    compiledAddress = null;
    compiledOpeningHex = null;
    compiledCodeId = null;
    compiledSource = null;
  }

  async function runCompileAndVerify() {
    clearToast();
    compiling = true;
    diagnostics = [];
    const submittedSource = source;
    try {
      const compileRes = await compileContract(submittedSource, params);
      apiMode = 'online';
      if (!compileRes.ok) {
        clearToast();
        diagnostics = compileRes.diagnostics ?? [{ line: null, column: null, message: compileRes.error }];
        verifyResult = {
          ok: false,
          error: compileRes.error,
          diagnostics
        };
        return;
      }

      const compiledOpening = openingFromDefinition(compileRes.definition);
      activeOpening = compiledOpening;
      debuggerOpening = compiledOpening;
      debuggerSourceLabel = `${displayFilename} (compiled)`;
      compiledAddress = compileRes.address ?? null;
      compiledOpeningHex = compileRes.opening_hex ?? null;
      compiledCodeId = compileRes.code_id ?? null;
      compiledSource = submittedSource;

      const verRes = await verifyContract(submittedSource, params);
      verifyResult = verRes;
      if (verRes.ok && verRes.verdict === 'Verified') {
        showToast(`Verified by Z3 in ${verRes.durationMs}ms`);
      } else if (verRes.ok && verRes.verdict === 'Counterexample') {
        showToast('Z3 found a counterexample model');
      } else if (!verRes.ok) {
        clearToast();
      }
    } catch {
      clearToast();
      apiMode = 'offline';
      verifyResult = null;
      showToast('API unreachable — Local Simulator Mode active');
    } finally {
      compiling = false;
    }
  }

  async function toggleInjectBug() {
    bugInjected = !bugInjected;
    source = bugInjected ? template.buggySource : template.source;
    if (apiMode === 'online') {
      await runCompileAndVerify();
    } else {
      const health = await checkApiHealth();
      if (health && health.pruvAvailable && health.z3Available) {
        apiMode = 'online';
        await runCompileAndVerify();
      } else {
        showToast(bugInjected ? 'Bug injected (connect API for live Z3 counterexample)' : 'Restored clean template');
      }
    }
  }

  async function sharePermalink() {
    const hash = await encodeShareHash({
      v: 1,
      preset: selectedPresetId,
      source,
      params
    });
    const url = `${window.location.origin}${window.location.pathname}${hash}`;
    window.history.replaceState(null, '', hash);
    try {
      await navigator.clipboard.writeText(url);
      showToast('Shareable permalink copied to clipboard');
    } catch {
      showToast('Permalink saved to URL hash');
    }
  }

  let decompilerHexOverride = $state<{ seq: number; hex: string } | null>(null);
  let decompilerSeq = 0;

  function hydrateDebugger(opening: DecodedOpening, label: string) {
    debuggerOpening = opening;
    debuggerSourceLabel = label;
    activeTab = 'debugger';
    showToast(`Loaded ${label} into Step Debugger`);
  }

  let auditOpen = $state(false);
  let auditReport = $state<SecurityAuditReport | null>(null);
  let auditSourceLabel = $state('');
  let auditOpening = $state<DecodedOpening | null>(null);

  function openSecurityAudit(targetOpening: DecodedOpening, label: string) {
    auditReport = runSecurityAudit(targetOpening);
    auditSourceLabel = label;
    auditOpening = targetOpening;
    auditOpen = true;
  }

  function openAuditCaseInDebugger(ctx: CallContext) {
    externalCallSeq += 1;
    externalDebuggerCall = { seq: externalCallSeq, context: ctx };
    debuggerOpening = auditOpening ?? activeOpening;
    debuggerSourceLabel = auditSourceLabel || displayFilename;
    activeTab = 'debugger';
    showToast('Loaded audit case into Step Debugger');
  }

  function sendToDecompiler(hex: string) {
    decompilerSeq += 1;
    decompilerHexOverride = { seq: decompilerSeq, hex };
    activeTab = 'decompiler';
    showToast('Sent 699-byte opening_hex to Decompiler');
  }

  async function applyHashPermalink(hash: string): Promise<boolean> {
    if (!hash) return false;
    const restored = await decodeShareHash(hash);
    if (!restored) return false;
    sharedSnapshotActive = true;
    const tpl = getTemplateById(restored.preset);
    selectedPresetId = tpl.id;
    source = restored.source;
    params = { ...tpl.defaultParams, ...restored.params };
    activeOpening = tpl.defaultOpening;
    debuggerOpening = tpl.defaultOpening;
    debuggerSourceLabel = `${tpl.filename} (permalink)`;
    diagnostics = [];
    verifyResult = null;
    compiledAddress = null;
    compiledOpeningHex = null;
    compiledCodeId = null;
    compiledSource = null;
    bugInjected = restored.source === tpl.buggySource;
    showToast(`Restored ${tpl.filename} from permalink`);
    return true;
  }

  onMount(() => {
    const onHashChange = () => {
      if (window.location.hash) {
        void applyHashPermalink(window.location.hash);
      }
    };
    window.addEventListener('hashchange', onHashChange);

    void (async () => {
      const loadedWs = await loadWorkspace();
      workspace = loadedWs;

      const restoredPermalink = window.location.hash
        ? await applyHashPermalink(window.location.hash)
        : false;
      if (!restoredPermalink) {
        sharedSnapshotActive = false;
        const activeFile = loadedWs.files.find((f) => f.id === loadedWs.activeFileId) ?? loadedWs.files[0];
        if (activeFile) {
          const tpl = getTemplateById(activeFile.presetId);
          const prof = loadedWs.profiles.find((p) => p.id === activeFile.activeProfileId);
          selectedPresetId = tpl.id;
          source = activeFile.source;
          params = prof ? { ...prof.params } : { ...tpl.defaultParams };
          activeOpening = tpl.defaultOpening;
          debuggerOpening = tpl.defaultOpening;
          debuggerSourceLabel = activeFile.name;
          bugInjected = activeFile.source === tpl.buggySource;
        }
      }

      // Check ?gh=<owner>/<repo>[/<subpath>][@<ref>] deep link
      const ghParam = new URLSearchParams(window.location.search).get('gh')?.trim();
      if (ghParam) {
        ghInitialQuery = ghParam;
        ghModalOpen = true;
      }

      const health = await checkApiHealth();
      apiMode = health && health.pruvAvailable && health.z3Available ? 'online' : 'offline';
      localRpcProxyAvailable = Boolean(health?.localRpcProxyAvailable);
    })();

    return () => {
      window.removeEventListener('hashchange', onHashChange);
    };
  });
</script>

<div class="flex flex-col h-[100dvh] w-full max-w-full overflow-hidden bg-obsidian text-[#F3F4F6]">
  <TopBar
    {selectedPresetId}
    opCount={activeOpCount}
    {stateUsed}
    {scratchUsed}
    {compiling}
    {apiMode}
    {rpcConnected}
    {rpcUrl}
    onselectpreset={selectPreset}
    oncompile={runCompileAndVerify}
    onshare={sharePermalink}
    onopenexport={() => (activeTab = 'export')}
    onopenapipopover={() => (apiPopoverOpen = true)}
    onopenworkspace={() => (mobileWorkspaceOpen = true)}
    ontryattack={() => {
      debuggerOpening = activeOpening;
      debuggerSourceLabel = template.filename;
      activeTab = 'debugger';
    }}
  />

  <div class="flex flex-1 min-h-0 min-w-0 overflow-hidden flex-col lg:flex-row">
    <!-- Desktop Vertical Rail -->
    <div class="hidden lg:flex shrink-0">
      <Rail mode="desktop" {activeTab} onselect={(tab) => (activeTab = tab)} />
    </div>

    <main class="flex-1 min-w-0 min-h-0 overflow-hidden bg-obsidian">
      <div
        role="tabpanel"
        aria-labelledby="tab-workbench"
        hidden={activeTab !== 'workbench'}
        class="h-full flex min-w-0 overflow-hidden"
      >
        <div class="hidden lg:flex h-full shrink-0">
          <WorkspaceDrawer
            {workspace}
            collapsed={workspaceCollapsed}
            {sharedSnapshotActive}
            sharedSnapshotLabel={template.filename}
            onsavesnapshot={handleSaveSharedSnapshot}
            ontoggle={() => (workspaceCollapsed = !workspaceCollapsed)}
            onselectfile={handleSelectWorkspaceFile}
            onnewfile={handleNewWorkspaceFile}
            onrenamefile={(fileId, name) => saveWs(renameContractFile(workspace, fileId, name))}
            onduplicatefile={(fileId) => saveWs(duplicateContractFile(workspace, fileId))}
            ondeletefile={(fileId) => {
              const next = deleteContractFile(workspace, fileId);
              saveWs(next);
              handleSelectWorkspaceFile(next.activeFileId);
            }}
            onselectprofile={handleSelectProfile}
            onnewprofile={(name) => saveWs(addParamProfile(workspace, workspace.activeFileId, name, params))}
            onsaveartifact={() => {
              const hex = compiledOpeningHex ?? encodeOpeningHex(activeOpening);
              const activeFile = workspace.files.find((f) => f.id === workspace.activeFileId);
              const label = (activeFile?.name ?? template.filename).replace(/\.pruv$/, '');
              saveWs(
                saveOpeningArtifact(workspace, label, hex, {
                  address: compiledAddress ?? undefined,
                  codeId: compiledCodeId ?? undefined
                })
              );
              showToast(`Saved ${label}.opening.json`);
            }}
            onloadartifact={handleLoadArtifact}
            onexportbundle={handleExportBundle}
            onimportbundle={handleImportBundle}
            onopengithubimport={() => (ghModalOpen = true)}
          />
        </div>
        <div class="flex-1 min-w-0 h-full overflow-hidden">
          <Workbench
            {template}
            filename={displayFilename}
            sharedSnapshot={sharedSnapshotActive}
            referenceSource={compiledSource ?? template.source}
            {source}
            {params}
            instructions={activeOpening.program as Instruction[]}
            {diagnostics}
            {verifyResult}
            {apiMode}
            {bugInjected}
            {compiling}
            {compiledAddress}
            {compiledOpeningHex}
            onsourcechange={(next) => {
              source = next;
              bugInjected = next === template.buggySource;
              syncActiveFileSource(next);
            }}
            onparamchange={(name, value) => {
              params = { ...params, [name]: value };
              syncActiveProfileParam(name, value);
            }}
            ontogglebug={toggleInjectBug}
            onopenindebugger={() => {
              debuggerOpening = activeOpening;
              debuggerSourceLabel = template.filename;
              activeTab = 'debugger';
            }}
            onsendtodecompiler={sendToDecompiler}
            onrunaudit={() => openSecurityAudit(activeOpening, template.filename)}
            oncompile={runCompileAndVerify}
          />
        </div>
      </div>

      <div
        role="tabpanel"
        aria-labelledby="tab-debugger"
        hidden={activeTab !== 'debugger'}
        class="h-full min-w-0 overflow-hidden"
      >
        <StepDebugger
          opening={debuggerOpening}
          {template}
          active={activeTab === 'debugger'}
          sourceLabel={debuggerSourceLabel}
          externalCall={externalDebuggerCall}
          onrunaudit={() => openSecurityAudit(debuggerOpening, debuggerSourceLabel)}
        />
      </div>

      <div
        role="tabpanel"
        aria-labelledby="tab-decompiler"
        hidden={activeTab !== 'decompiler'}
        class="h-full min-w-0 overflow-hidden"
      >
        <Decompiler onhydrate={hydrateDebugger} incomingHex={decompilerHexOverride} />
      </div>

      <div
        role="tabpanel"
        aria-labelledby="tab-export"
        hidden={activeTab !== 'export'}
        class="h-full min-w-0 overflow-hidden"
      >
        <ExportPanel
          {template}
          contractFilename={displayFilename}
          opening={activeOpening}
          {compiledAddress}
          {compiledOpeningHex}
          {compiledCodeId}
          {localRpcProxyAvailable}
          onsendtodecompiler={sendToDecompiler}
          bind:rpcUrl
          {rpcConnected}
          onrpcstatechange={(url, connected) => {
            rpcUrl = url;
            rpcConnected = connected;
          }}
          onnotify={showToast}
        />
      </div>
    </main>

    <!-- Mobile Bottom Navigation -->
    <div class="lg:hidden shrink-0">
      <Rail mode="mobile" {activeTab} onselect={(tab) => (activeTab = tab)} />
    </div>
  </div>

  <!-- Mobile Workspace Slide-Over Sheet -->
  {#if mobileWorkspaceOpen}
    <div
      class="lg:hidden fixed inset-0 z-40 bg-black/60 backdrop-blur-[1px] flex"
      role="dialog"
      aria-modal="true"
      aria-label="Workspace files drawer"
      onclick={(e) => {
        if (e.target === e.currentTarget) mobileWorkspaceOpen = false;
      }}
      onkeydown={(e) => {
        if (e.key === 'Escape') mobileWorkspaceOpen = false;
      }}
      tabindex="-1"
    >
      <div class="w-[290px] max-w-[85vw] h-full bg-panel border-r border-hairline shadow-2xl overflow-hidden">
        <WorkspaceDrawer
          {workspace}
          collapsed={false}
          mobileMode={true}
          {sharedSnapshotActive}
          sharedSnapshotLabel={template.filename}
          onsavesnapshot={handleSaveSharedSnapshot}
          ontoggle={() => (mobileWorkspaceOpen = false)}
          onselectfile={handleSelectWorkspaceFile}
          onnewfile={handleNewWorkspaceFile}
          onrenamefile={(fileId, name) => saveWs(renameContractFile(workspace, fileId, name))}
          onduplicatefile={(fileId) => saveWs(duplicateContractFile(workspace, fileId))}
          ondeletefile={(fileId) => {
            const next = deleteContractFile(workspace, fileId);
            saveWs(next);
            handleSelectWorkspaceFile(next.activeFileId);
          }}
          onselectprofile={handleSelectProfile}
          onnewprofile={(name) => saveWs(addParamProfile(workspace, workspace.activeFileId, name, params))}
          onsaveartifact={() => {
            const hex = compiledOpeningHex ?? encodeOpeningHex(activeOpening);
            const activeFile = workspace.files.find((f) => f.id === workspace.activeFileId);
            const label = (activeFile?.name ?? template.filename).replace(/\.pruv$/, '');
            saveWs(
              saveOpeningArtifact(workspace, label, hex, {
                address: compiledAddress ?? undefined,
                codeId: compiledCodeId ?? undefined
              })
            );
            showToast(`Saved ${label}.opening.json`);
          }}
          onloadartifact={handleLoadArtifact}
          onexportbundle={handleExportBundle}
          onimportbundle={handleImportBundle}
          onopengithubimport={() => {
            mobileWorkspaceOpen = false;
            ghModalOpen = true;
          }}
        />
      </div>
    </div>
  {/if}

  <ApiStatusPopover
    open={apiPopoverOpen}
    {apiMode}
    onclose={() => (apiPopoverOpen = false)}
    onstatuschange={(mode, baseUrl) => {
      apiMode = mode;
      void checkApiHealth(baseUrl).then((h) => {
        localRpcProxyAvailable = Boolean(h?.localRpcProxyAvailable);
      });
      showToast(
        mode === 'online'
          ? `API online (${baseUrl || 'same-origin'})`
          : `API unreachable (${baseUrl || 'same-origin'})`
      );
    }}
  />

  <GitHubImportModal
    open={ghModalOpen}
    initialQuery={ghInitialQuery}
    onclose={() => (ghModalOpen = false)}
    onimport={handleGitHubImport}
  />

  <SecurityAuditDrawer
    open={auditOpen}
    report={auditReport}
    sourceLabel={auditSourceLabel}
    onclose={() => (auditOpen = false)}
    onopendebugger={openAuditCaseInDebugger}
  />

  {#if toast}
    <div
      role="status"
      aria-live="polite"
      data-testid="toast"
      class="toast-enter fixed top-[60px] right-3 lg:right-4 z-50 max-w-[calc(100vw-24px)] px-3.5 py-2 rounded-md bg-elevated border border-amberAccent/40 text-xs font-mono text-[#F3F4F6] shadow-lg pointer-events-none"
    >
      {toast}
    </div>
  {/if}
</div>
