<script lang="ts">
  import {
    LOCAL_DOCKER_API_URL,
    checkApiHealth,
    getApiBaseUrl,
    getDefaultApiBaseUrl,
    resetApiBaseUrl,
    setApiBaseUrl,
    validateApiBaseUrl,
    type HealthResponse
  } from '$lib/api';

  interface Props {
    open: boolean;
    apiMode: 'online' | 'offline';
    onclose: () => void;
    onstatuschange: (mode: 'online' | 'offline', baseUrl: string) => void;
  }

  let { open, apiMode, onclose, onstatuschange }: Props = $props();

  let urlInput = $state('');
  let validationError = $state<string | null>(null);
  let testing = $state(false);
  let healthResult = $state<HealthResponse | null>(null);
  let healthChecked = $state(false);
  let healthError = $state<string | null>(null);
  let savedBanner = $state<string | null>(null);

  $effect(() => {
    if (open) {
      urlInput = getApiBaseUrl();
      validationError = null;
      savedBanner = null;
    }
  });

  const defaultUrl = $derived(getDefaultApiBaseUrl());

  function applyUrl(raw: string, banner: string) {
    validationError = null;
    savedBanner = null;
    const res = setApiBaseUrl(raw);
    if (!res.ok) {
      validationError = res.error;
      return;
    }
    urlInput = res.value;
    savedBanner = banner;
    void runHealthTest(res.value);
  }

  async function runHealthTest(targetRaw?: string) {
    const raw = targetRaw !== undefined ? targetRaw : urlInput;
    validationError = null;
    healthError = null;
    healthChecked = false;
    const check = validateApiBaseUrl(raw);
    if (!check.ok) {
      validationError = check.error;
      return;
    }
    testing = true;
    try {
      const res = await checkApiHealth(check.value);
      healthResult = res;
      healthChecked = true;
      if (res && res.ok) {
        const ready = res.pruvAvailable && res.z3Available;
        onstatuschange(ready ? 'online' : 'offline', check.value);
      } else {
        healthError = `Unable to reach ${check.value || 'same-origin'}/api/health`;
        onstatuschange('offline', check.value);
      }
    } finally {
      testing = false;
    }
  }
</script>

{#if open}
  <div
    class="fixed inset-0 z-50 bg-black/50 backdrop-blur-[1px] flex items-start justify-end p-2 pt-[56px] sm:p-4 sm:pt-[58px]"
    role="dialog"
    aria-modal="true"
    aria-label="Compiler API Settings"
    onclick={(e) => {
      if (e.target === e.currentTarget) onclose();
    }}
    onkeydown={(e) => {
      if (e.key === 'Escape') onclose();
    }}
    tabindex="-1"
  >
    <div
      data-testid="api-popover"
      class="clause-card w-full max-w-[396px] rounded-xl bg-panel border border-hairlineHover shadow-[0_24px_60px_rgba(0,0,0,0.65)] overflow-hidden text-[#F1F5F9]"
    >
      <div class="px-3.5 py-2.5 bg-elevated border-b border-hairline flex items-center justify-between gap-2">
        <div class="flex items-center gap-2 min-w-0">
          <span
            class="w-2 h-2 rounded-full shrink-0 {apiMode === 'online' ? 'bg-emeraldOk' : 'bg-amberAccent'}"
          ></span>
          <h2 class="text-xs font-semibold tracking-tight truncate">Compiler API &amp; Privacy</h2>
        </div>
        <button
          type="button"
          data-testid="btn-close-api-popover"
          onclick={onclose}
          aria-label="Close API settings"
          class="px-1.5 py-0.5 rounded text-xs font-mono text-[#9CA3AF] hover:text-[#F3F4F6] hover:bg-obsidian transition cursor-pointer"
        >
          ✕
        </button>
      </div>

      <div class="p-3.5 space-y-3 text-xs">
        <div class="space-y-1.5">
          <label for="api-base-url-input" class="block text-[10.5px] font-mono uppercase tracking-wider text-[#9CA3AF]">
            API Base URL
          </label>
          <input
            id="api-base-url-input"
            data-testid="api-base-url-input"
            type="text"
            bind:value={urlInput}
            placeholder={defaultUrl || 'Same-origin (/api/*)'}
            class="w-full bg-obsidian border rounded-md px-2.5 py-1.5 text-xs font-mono text-[#F3F4F6] focus:outline-none {validationError
              ? 'border-crimsonErr focus:border-crimsonErr'
              : 'border-hairline focus:border-amberAccent'}"
          />
          <p class="text-[10px] font-mono text-[#64748B]">
            Leave empty for same-origin <code class="text-[#9CA3AF]">/api/*</code>. Persisted in localStorage.
          </p>
          {#if validationError}
            <p data-testid="api-url-error" class="text-[10.5px] font-mono text-crimsonErr">
              {validationError}
            </p>
          {/if}
          {#if savedBanner}
            <p class="text-[10.5px] font-mono text-emeraldOk">{savedBanner}</p>
          {/if}
        </div>

        <div class="flex flex-wrap gap-1.5">
          <button
            type="button"
            data-testid="btn-api-save"
            onclick={() => applyUrl(urlInput, 'Saved custom API URL.')}
            class="clause-btn-primary px-2.5 py-1.5 rounded-md text-[11px] font-mono font-semibold text-[#090B0E] cursor-pointer"
          >
            Save
          </button>
          <button
            type="button"
            data-testid="btn-api-local-docker"
            onclick={() => applyUrl(LOCAL_DOCKER_API_URL, `Switched to ${LOCAL_DOCKER_API_URL}.`)}
            class="clause-btn-secondary px-2.5 py-1.5 rounded-md text-[11px] font-mono bg-elevated hover:bg-[#1B222F] text-cyanCtx border border-cyanCtx/30 hover:border-cyanCtx/50 cursor-pointer"
          >
            Use Local Docker (http://127.0.0.1:8787)
          </button>
          <button
            type="button"
            data-testid="btn-api-reset"
            onclick={() => {
              const resetVal = resetApiBaseUrl();
              urlInput = resetVal;
              validationError = null;
              savedBanner = 'Reset to default API URL.';
              void runHealthTest(resetVal);
            }}
            class="clause-btn-secondary px-2.5 py-1.5 rounded-md text-[11px] font-mono bg-elevated hover:bg-[#1B222F] text-[#CBD5E1] border border-hairline hover:border-hairlineHover cursor-pointer"
          >
            Reset to Default
          </button>
        </div>

        <div class="pt-1 border-t border-hairline space-y-2">
          <div class="flex items-center justify-between gap-2">
            <span class="text-[10.5px] font-mono uppercase tracking-wider text-[#9CA3AF]">Toolchain Status</span>
            <button
              type="button"
              data-testid="btn-test-api-health"
              disabled={testing}
              onclick={() => void runHealthTest()}
              class="px-2.5 py-1 rounded-md text-[11px] font-mono bg-elevated hover:bg-[#1E242E] disabled:opacity-60 text-amberAccent border border-amberAccent/30 transition cursor-pointer"
            >
              {testing ? 'Testing…' : 'Test API Health'}
            </button>
          </div>

          {#if healthChecked && healthResult}
            <div data-testid="api-health-results" class="grid grid-cols-3 gap-1.5 font-mono text-[10.5px]">
              <div class="p-2 rounded bg-obsidian border {healthResult.pruvAvailable ? 'border-emeraldOk/35' : 'border-crimsonErr/35'}">
                <div class="text-[#64748B]">pruv</div>
                <div class={healthResult.pruvAvailable ? 'text-emeraldOk font-semibold' : 'text-crimsonErr font-semibold'}>
                  {healthResult.pruvAvailable ? 'OK' : 'MISSING'}
                </div>
              </div>
              <div class="p-2 rounded bg-obsidian border {healthResult.z3Available ? 'border-emeraldOk/35' : 'border-crimsonErr/35'}">
                <div class="text-[#64748B]">z3</div>
                <div class={healthResult.z3Available ? 'text-emeraldOk font-semibold' : 'text-crimsonErr font-semibold'}>
                  {healthResult.z3Available ? 'OK' : 'MISSING'}
                </div>
              </div>
              <div class="p-2 rounded bg-obsidian border {healthResult.encoderAvailable ? 'border-emeraldOk/35' : 'border-amberAccent/35'}">
                <div class="text-[#64748B]">encoder</div>
                <div class={healthResult.encoderAvailable ? 'text-emeraldOk font-semibold' : 'text-amberAccent font-semibold'}>
                  {healthResult.encoderAvailable ? 'OK' : 'MISSING'}
                </div>
              </div>
            </div>
          {:else if healthError}
            <div data-testid="api-health-error" class="p-2 rounded bg-crimsonErr/10 border border-crimsonErr/35 font-mono text-[10.5px] text-crimsonErr">
              {healthError}
            </div>
          {/if}
        </div>

        <div
          data-testid="api-privacy-note"
          class="p-2.5 rounded-md bg-obsidian border border-hairline text-[11px] leading-relaxed text-[#9CA3AF]"
        >
          Stateless compiler API — <code class="text-[#D1D5DB]">.pruv</code> source and params run in ephemeral temp folders and are deleted immediately. Never place wallet secrets in contract files; point to <code class="text-cyanCtx">http://127.0.0.1:8787</code> for 100% local execution.
        </div>
      </div>
    </div>
  </div>
{/if}
