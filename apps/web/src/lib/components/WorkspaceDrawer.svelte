<script lang="ts">
  import type {
    WorkspaceContractFile,
    WorkspaceOpeningArtifact,
    WorkspaceParamProfile,
    WorkspaceState
  } from '$lib/workspace';

  interface Props {
    workspace: WorkspaceState;
    collapsed: boolean;
    sharedSnapshotActive?: boolean;
    sharedSnapshotLabel?: string;
    onsavesnapshot?: () => void;
    ontoggle: () => void;
    onselectfile: (fileId: string) => void;
    onnewfile: (name: string) => void;
    onrenamefile: (fileId: string, name: string) => void;
    onduplicatefile: (fileId: string) => void;
    ondeletefile: (fileId: string) => void;
    onselectprofile: (profileId: string) => void;
    onnewprofile: (name: string) => void;
    onsaveartifact: () => void;
    onloadartifact: (artifact: WorkspaceOpeningArtifact) => void;
    onexportbundle: () => void;
    onimportbundle: (rawJson: string) => void;
    onopengithubimport?: () => void;
    mobileMode?: boolean;
  }

  let {
    workspace,
    collapsed,
    sharedSnapshotActive = false,
    sharedSnapshotLabel = '',
    onsavesnapshot,
    ontoggle,
    onselectfile,
    onnewfile,
    onrenamefile,
    onduplicatefile,
    ondeletefile,
    onselectprofile,
    onnewprofile,
    onsaveartifact,
    onloadartifact,
    onexportbundle,
    onimportbundle,
    onopengithubimport,
    mobileMode = false
  }: Props = $props();

  let newFileName = $state('');
  let addingFile = $state(false);
  let renamingFileId = $state<string | null>(null);
  let renameValue = $state('');
  let newProfileName = $state('');
  let addingProfile = $state(false);
  let importInputEl = $state<HTMLInputElement | null>(null);

  const activeFile = $derived<WorkspaceContractFile | undefined>(
    workspace.files.find((f) => f.id === workspace.activeFileId)
  );

  const activeProfiles = $derived<WorkspaceParamProfile[]>(
    workspace.profiles.filter((p) => p.contractId === workspace.activeFileId)
  );

  function submitNewFile() {
    const trimmed = newFileName.trim();
    if (!trimmed) return;
    onnewfile(trimmed);
    newFileName = '';
    addingFile = false;
  }

  function startRename(file: WorkspaceContractFile) {
    renamingFileId = file.id;
    renameValue = file.name;
  }

  function submitRename() {
    if (renamingFileId && renameValue.trim()) {
      onrenamefile(renamingFileId, renameValue.trim());
    }
    renamingFileId = null;
    renameValue = '';
  }

  function submitNewProfile() {
    const trimmed = newProfileName.trim();
    if (!trimmed) return;
    onnewprofile(trimmed);
    newProfileName = '';
    addingProfile = false;
  }

  function handleImportFile(event: Event) {
    const input = event.currentTarget as HTMLInputElement;
    const file = input.files?.[0];
    if (!file) return;
    void file.text().then((text) => {
      onimportbundle(text);
      input.value = '';
    });
  }
</script>

{#if collapsed}
  <aside
    class="w-9 shrink-0 bg-panel border-r border-hairline flex flex-col items-center py-2 gap-2"
    aria-label="Workspace sidebar (collapsed)"
  >
    <button
      type="button"
      data-testid="btn-workspace-toggle"
      onclick={ontoggle}
      title="Expand Workspace Files"
      class="w-6 h-6 rounded flex items-center justify-center text-[#9CA3AF] hover:text-amberAccent hover:bg-elevated transition cursor-pointer"
    >
      <svg class="w-3.5 h-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
        <path d="M9 18l6-6-6-6" />
      </svg>
    </button>
    <span class="font-mono text-[9px] text-[#64748B] [writing-mode:vertical-rl] tracking-widest uppercase select-none">
      Files ({workspace.files.length})
    </span>
  </aside>
{:else}
  <aside
    data-testid={mobileMode ? 'mobile-workspace-drawer' : 'workspace-drawer'}
    class="{mobileMode ? 'w-full h-full' : 'w-[188px] xl:w-[228px] shrink-0 border-r border-hairline'} bg-[#0D1015] flex flex-col overflow-hidden"
    aria-label="Workspace project sidebar"
  >
    <div class="h-9 shrink-0 px-2.5 border-b border-hairline flex items-center justify-between gap-1 bg-panel/60">
      <span class="text-[10.5px] font-mono font-semibold uppercase tracking-[0.06em] text-[#94A3B8]">Workspace</span>
      <div class="flex items-center gap-1">
        <button
          type="button"
          data-testid="btn-workspace-new-file"
          onclick={() => (addingFile = !addingFile)}
          title="New .pruv contract file"
          class="clause-btn-secondary px-1.5 py-0.5 rounded text-[10px] font-mono text-amberAccent bg-elevated hover:bg-[#1B222F] border border-hairline hover:border-amberAccent/40 cursor-pointer"
        >
          + File
        </button>
        <button
          type="button"
          data-testid="btn-workspace-toggle"
          onclick={ontoggle}
          title="Collapse Workspace Sidebar"
          class="w-6 h-6 rounded flex items-center justify-center text-[#64748B] hover:text-[#F3F4F6] hover:bg-elevated transition cursor-pointer"
        >
          <svg class="w-3.5 h-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
            <path d="M15 18l-6-6 6-6" />
          </svg>
        </button>
      </div>
    </div>

    <div class="flex-1 overflow-auto divide-y divide-hairline/70">
      <!-- Contracts (.pruv) -->
      <div class="p-2 space-y-1">
        <div class="text-[10px] font-mono uppercase tracking-wider text-[#64748B] px-1">Contracts (.pruv)</div>

        {#if addingFile}
          <form
            onsubmit={(e) => {
              e.preventDefault();
              submitNewFile();
            }}
            class="flex gap-1 py-1"
          >
            <input
              type="text"
              data-testid="input-new-file-name"
              bind:value={newFileName}
              placeholder="escrow.pruv"
              class="flex-1 min-w-0 bg-obsidian border border-amberAccent/60 rounded px-1.5 py-0.5 text-[11px] font-mono text-[#F3F4F6] focus:outline-none"
            />
            <button
              type="submit"
              data-testid="btn-confirm-new-file"
              class="px-1.5 py-0.5 rounded bg-amberAccent text-[#0B0D10] text-[10px] font-mono font-semibold cursor-pointer"
            >
              Add
            </button>
          </form>
        {/if}

        {#if sharedSnapshotActive}
          <div
            data-testid="ws-shared-snapshot"
            class="rounded border border-cyanCtx/50 bg-cyanCtx/10 px-1.5 py-1 mb-1 space-y-1"
          >
            <div class="flex items-center justify-between gap-1">
              <div class="flex items-center gap-1.5 min-w-0">
                <span class="w-1.5 h-1.5 rounded-full shrink-0 bg-cyanCtx"></span>
                <span class="text-[10.5px] font-mono font-semibold text-cyanCtx truncate">Shared Snapshot</span>
              </div>
              {#if onsavesnapshot}
                <button
                  type="button"
                  data-testid="btn-save-snapshot"
                  onclick={onsavesnapshot}
                  class="px-1.5 py-0.5 rounded bg-cyanCtx/20 hover:bg-cyanCtx/30 text-[9.5px] font-mono text-cyanCtx cursor-pointer shrink-0"
                >
                  Save
                </button>
              {/if}
            </div>
            {#if sharedSnapshotLabel}
              <div class="text-[10px] font-mono text-[#D1D5DB] truncate pl-3">{sharedSnapshotLabel}</div>
            {/if}
          </div>
        {/if}

        {#each workspace.files as file (file.id)}
          {@const isActive = !sharedSnapshotActive && file.id === workspace.activeFileId}
          <div
            data-active={isActive ? 'true' : 'false'}
            class="group relative rounded-md border transition duration-150 {isActive
              ? 'bg-elevated border-hairlineHover shadow-[inset_0_1px_0_rgba(255,255,255,0.03)]'
              : 'border-transparent hover:bg-elevated/50'}"
          >
            {#if isActive}
              <span class="absolute left-0 top-1.5 bottom-1.5 w-[2px] rounded-r bg-amberAccent" aria-hidden="true"></span>
            {/if}
            {#if renamingFileId === file.id}
              <form
                onsubmit={(e) => {
                  e.preventDefault();
                  submitRename();
                }}
                class="flex gap-1 p-1"
              >
                <input
                  type="text"
                  bind:value={renameValue}
                  class="flex-1 min-w-0 bg-obsidian border border-amberAccent/60 rounded px-1 py-0.5 text-[11px] font-mono text-[#F3F4F6] focus:outline-none"
                />
                <button
                  type="submit"
                  class="px-1 py-0.5 rounded bg-amberAccent text-[#0B0D10] text-[9.5px] font-mono cursor-pointer"
                >
                  OK
                </button>
              </form>
            {:else}
              <div class="flex items-center justify-between gap-1 {isActive ? 'pl-2.5 pr-1.5' : 'px-1.5'} py-1">
                <button
                  type="button"
                  data-testid={`ws-file-${file.name}`}
                  onclick={() => onselectfile(file.id)}
                  class="flex-1 min-w-0 text-left flex items-center gap-1.5 cursor-pointer"
                >
                  <span class="w-1.5 h-1.5 rounded-full shrink-0 {isActive ? 'bg-amberAccent' : 'bg-[#4B5563]'}"></span>
                  <span class="text-[11px] font-mono truncate {isActive ? 'text-[#F3F4F6]' : 'text-[#9CA3AF]'}">
                    {file.name}
                  </span>
                </button>
                <div class="hidden group-hover:flex group-focus-within:flex items-center gap-0.5 shrink-0">
                  <button
                    type="button"
                    title="Rename"
                    onclick={() => startRename(file)}
                    class="px-1 text-[10px] text-[#64748B] hover:text-[#F3F4F6] cursor-pointer"
                  >
                    ✎
                  </button>
                  <button
                    type="button"
                    title="Duplicate"
                    onclick={() => onduplicatefile(file.id)}
                    class="px-1 text-[10px] text-[#64748B] hover:text-cyanCtx cursor-pointer"
                  >
                    ⧉
                  </button>
                  {#if workspace.files.length > 1}
                    <button
                      type="button"
                      title="Delete"
                      onclick={() => ondeletefile(file.id)}
                      class="px-1 text-[10px] text-[#64748B] hover:text-crimsonErr cursor-pointer"
                    >
                      ✕
                    </button>
                  {/if}
                </div>
              </div>
            {/if}
          </div>
        {/each}
      </div>

      <!-- Param Profiles -->
      <div class="p-2 space-y-1">
        <div class="flex items-center justify-between px-1">
          <span class="text-[10px] font-mono uppercase tracking-wider text-[#64748B]">Params Profiles</span>
          <button
            type="button"
            onclick={() => (addingProfile = !addingProfile)}
            class="text-[10px] font-mono text-cyanCtx hover:text-cyan-300 cursor-pointer"
          >
            +
          </button>
        </div>

        {#if addingProfile}
          <form
            onsubmit={(e) => {
              e.preventDefault();
              submitNewProfile();
            }}
            class="flex gap-1 py-1"
          >
            <input
              type="text"
              bind:value={newProfileName}
              placeholder="testnet"
              class="flex-1 min-w-0 bg-obsidian border border-cyanCtx/50 rounded px-1.5 py-0.5 text-[11px] font-mono text-[#F3F4F6] focus:outline-none"
            />
            <button
              type="submit"
              class="px-1.5 py-0.5 rounded bg-cyanCtx text-[#0B0D10] text-[10px] font-mono font-semibold cursor-pointer"
            >
              Add
            </button>
          </form>
        {/if}

        {#if sharedSnapshotActive}
          <div class="px-1 py-1 text-[10px] font-mono text-[#9CA3AF]">
            Snapshot params (unsaved)
          </div>
        {:else}
          <div class="flex flex-wrap gap-1 px-0.5">
            {#each activeProfiles as profile (profile.id)}
              {@const isSelected = activeFile?.activeProfileId === profile.id}
              <button
                type="button"
                onclick={() => onselectprofile(profile.id)}
                class="px-2 py-0.5 rounded text-[10px] font-mono border transition cursor-pointer {isSelected
                  ? 'bg-cyanCtx/15 text-cyanCtx border-cyanCtx/40'
                  : 'bg-obsidian text-[#9CA3AF] border-hairline hover:border-hairlineHover'}"
              >
                {profile.name}
              </button>
            {/each}
          </div>
        {/if}
      </div>

      <!-- Saved Openings -->
      <div class="p-2 space-y-1">
        <div class="flex items-center justify-between px-1">
          <span class="text-[10px] font-mono uppercase tracking-wider text-[#64748B]">Openings</span>
          <button
            type="button"
            onclick={onsaveartifact}
            class="text-[10px] font-mono text-emeraldOk hover:text-emerald-300 cursor-pointer"
            title="Save current opening snapshot"
          >
            Save
          </button>
        </div>
        {#each workspace.artifacts.slice(0, 8) as art (art.id)}
          <button
            type="button"
            onclick={() => onloadartifact(art)}
            class="w-full text-left px-1.5 py-1 rounded hover:bg-elevated/60 text-[10.5px] font-mono text-[#9CA3AF] hover:text-[#F3F4F6] truncate transition cursor-pointer"
            title={art.address ?? art.name}
          >
            {art.name}
          </button>
        {/each}
      </div>
    </div>

    <!-- Bundle Export / Import Footer -->
    <div class="shrink-0 p-2 border-t border-hairline bg-obsidian/70 space-y-1.5">
      {#if onopengithubimport}
        <button
          type="button"
          data-testid={mobileMode ? 'btn-mobile-gh-import' : 'btn-open-github-import'}
          onclick={onopengithubimport}
          class="clause-btn-secondary w-full py-1.5 rounded-md text-[10.5px] font-mono bg-elevated hover:bg-[#1B222F] text-cyanCtx border border-cyanCtx/30 hover:border-cyanCtx/50 cursor-pointer"
        >
          Import from GitHub
        </button>
      {/if}
      <div class="grid grid-cols-2 gap-1.5">
        <button
          type="button"
          data-testid="btn-ws-export"
          onclick={onexportbundle}
          class="clause-btn-secondary py-1 rounded-md text-[10px] font-mono bg-elevated hover:bg-[#1B222F] text-[#CBD5E1] border border-hairline hover:border-hairlineHover cursor-pointer"
        >
          Export .json
        </button>
        <button
          type="button"
          data-testid="btn-ws-import"
          onclick={() => importInputEl?.click()}
          class="clause-btn-secondary py-1 rounded-md text-[10px] font-mono bg-elevated hover:bg-[#1B222F] text-[#CBD5E1] border border-hairline hover:border-hairlineHover cursor-pointer"
        >
          Import .json
        </button>
      </div>
      <input
        bind:this={importInputEl}
        type="file"
        accept=".json,application/json"
        class="hidden"
        onchange={handleImportFile}
      />
    </div>
  </aside>
{/if}
