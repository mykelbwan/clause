<script lang="ts">
  export type TabId = 'workbench' | 'debugger' | 'decompiler' | 'export';

  interface Props {
    activeTab: TabId;
    mode?: 'desktop' | 'mobile';
    onselect: (tab: TabId) => void;
  }

  let { activeTab, mode = 'desktop', onselect }: Props = $props();

  const items: Array<{ id: TabId; label: string; shortLabel: string; title: string }> = [
    { id: 'workbench', label: 'Workbench', shortLabel: 'Workbench', title: 'Workbench — Editor, ABI 3 & Z3' },
    { id: 'debugger', label: 'Step Debugger', shortLabel: 'Debugger', title: 'Step Debugger & Attack Lab' },
    { id: 'decompiler', label: 'Decompiler', shortLabel: 'Decompiler', title: '699-Byte Opening Decompiler' },
    { id: 'export', label: 'Export & Node', shortLabel: 'Export', title: 'Export & Optional Local Node' }
  ];

  function handleKeydown(event: KeyboardEvent, index: number) {
    if (event.key === 'ArrowDown' || event.key === 'ArrowRight') {
      event.preventDefault();
      const next = items[(index + 1) % items.length];
      onselect(next.id);
    } else if (event.key === 'ArrowUp' || event.key === 'ArrowLeft') {
      event.preventDefault();
      const prev = items[(index - 1 + items.length) % items.length];
      onselect(prev.id);
    }
  }
</script>

{#if mode === 'desktop'}
<!-- Desktop vertical icon rail -->
<aside
  class="hidden lg:flex w-[54px] shrink-0 bg-[#0C0F14] border-r border-hairline flex-col items-center py-2.5 gap-1.5 z-10"
  aria-label="Workspace navigation"
>
  <div role="tablist" aria-orientation="vertical" aria-label="Clause views" class="flex flex-col items-center gap-1.5">
    {#each items as item, idx}
      {@const selected = activeTab === item.id}
      <button
        type="button"
        role="tab"
        id={`tab-${item.id}`}
        data-testid={`nav-${item.id}`}
        aria-selected={selected}
        tabindex={selected ? 0 : -1}
        title={item.title}
        aria-label={item.label}
        onclick={() => onselect(item.id)}
        onkeydown={(e) => handleKeydown(e, idx)}
        class="relative w-9 h-9 rounded-md flex items-center justify-center transition duration-150 cursor-pointer border {selected
          ? 'text-amberAccent bg-elevated border-hairlineHover shadow-[inset_0_1px_0_rgba(255,255,255,0.05)]'
          : 'text-[#5B677D] border-transparent hover:text-[#E2E8F0] hover:bg-elevated/60'}"
      >
        {#if selected}
          <span class="absolute -left-[8px] top-2 bottom-2 w-[3px] rounded-r bg-amberAccent" aria-hidden="true"></span>
        {/if}
        {#if item.id === 'workbench'}
          <svg class="w-[18px] h-[18px]" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <polyline points="16 18 22 12 16 6" />
            <polyline points="8 6 2 12 8 18" />
          </svg>
        {:else if item.id === 'debugger'}
          <svg class="w-[18px] h-[18px]" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <path d="m8 2 1.88 1.88" /><path d="M14.12 3.88 16 2" />
            <path d="M9 7.13v-1a3.003 3.003 0 1 1 6 0v1" />
            <path d="M12 20c-3.3 0-6-2.7-6-6v-3a4 4 0 0 1 4-4h4a4 4 0 0 1 4 4v3c0 3.3-2.7 6-6 6" />
            <path d="M12 20v-9" />
            <path d="M6.53 9C4.6 8.8 3 7.1 3 5" /><path d="M6 13H2" /><path d="M3 21c0-2.1 1.7-3.9 3.8-4" />
            <path d="M20.97 5c0 2.1-1.6 3.8-3.5 4" /><path d="M22 13h-4" /><path d="M17.2 17c2.1.1 3.8 1.9 3.8 4" />
          </svg>
        {:else if item.id === 'decompiler'}
          <svg class="w-[18px] h-[18px]" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <rect width="18" height="18" x="3" y="3" rx="2" />
            <path d="M7 7h10" /><path d="M7 12h10" /><path d="M7 17h6" />
          </svg>
        {:else}
          <svg class="w-[18px] h-[18px]" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
            <polyline points="7 10 12 15 17 10" />
            <line x1="12" x2="12" y1="15" y2="3" />
          </svg>
        {/if}
      </button>
    {/each}
  </div>

  <div class="flex-1"></div>
  <div class="hidden sm:block text-[9px] font-mono text-[#64748B] rotate-180 [writing-mode:vertical-rl] tracking-widest pb-1 select-none">
    PARANO1D
  </div>
</aside>
{:else}
<!-- Mobile / tablet touch-friendly bottom navigation bar -->
<nav
  class="lg:hidden shrink-0 bg-panel border-t border-hairline grid grid-cols-4 z-20"
  aria-label="Mobile navigation"
>
  {#each items as item}
    {@const selected = activeTab === item.id}
    <button
      type="button"
      data-testid={`mobile-nav-${item.id}`}
      aria-current={selected ? 'page' : undefined}
      onclick={() => onselect(item.id)}
      class="relative flex flex-col items-center justify-center gap-0.5 min-h-[48px] px-1 py-1.5 text-[10px] font-mono transition cursor-pointer {selected
        ? 'text-amberAccent bg-elevated/80'
        : 'text-[#64748B] hover:text-[#F3F4F6]'}"
    >
      {#if selected}
        <span class="absolute top-0 left-3 right-3 h-[2px] bg-amberAccent rounded-b" aria-hidden="true"></span>
      {/if}
      {#if item.id === 'workbench'}
        <svg class="w-4 h-4 shrink-0" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <polyline points="16 18 22 12 16 6" />
          <polyline points="8 6 2 12 8 18" />
        </svg>
      {:else if item.id === 'debugger'}
        <svg class="w-4 h-4 shrink-0" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <path d="m8 2 1.88 1.88" /><path d="M14.12 3.88 16 2" />
          <path d="M9 7.13v-1a3.003 3.003 0 1 1 6 0v1" />
          <path d="M12 20c-3.3 0-6-2.7-6-6v-3a4 4 0 0 1 4-4h4a4 4 0 0 1 4 4v3c0 3.3-2.7 6-6 6" />
        </svg>
      {:else if item.id === 'decompiler'}
        <svg class="w-4 h-4 shrink-0" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <rect width="18" height="18" x="3" y="3" rx="2" />
          <path d="M7 7h10" /><path d="M7 12h10" /><path d="M7 17h6" />
        </svg>
      {:else}
        <svg class="w-4 h-4 shrink-0" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
          <polyline points="7 10 12 15 17 10" />
          <line x1="12" x2="12" y1="15" y2="3" />
        </svg>
      {/if}
      <span class="truncate max-w-full">{item.shortLabel}</span>
    </button>
  {/each}
</nav>
{/if}
