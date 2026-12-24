<script lang="ts">
  import { onDestroy } from 'svelte';
  import {
    AI_PROVIDER_PRESETS,
    DEFAULT_CUSTOM_BASE_URL,
    forgetAiKey,
    redactSecrets,
    saveAiConfig,
    testConnection,
    type AiConfig,
    type AiProviderId
  } from '$lib/ai';

  interface Props {
    config: AiConfig;
    onChange: (next: AiConfig) => void;
  }

  let { config, onChange }: Props = $props();

  const PROVIDER_ORDER: readonly AiProviderId[] = [
    'openrouter',
    'openai',
    'anthropic',
    'gemini',
    'custom'
  ];

  let showKey = $state(false);
  let testing = $state(false);
  let testStatus = $state<'idle' | 'ok' | 'error'>('idle');
  let testMessage = $state('');
  let testController: AbortController | null = null;
  let modelManuallyEdited = $state(false);

  const preset = $derived(AI_PROVIDER_PRESETS[config.provider]);
  const isCustom = $derived(config.provider === 'custom');

  function updateConfig(patch: Partial<AiConfig>) {
    const saved = saveAiConfig({ ...config, ...patch });
    onChange(saved);
  }

  function handleProviderChange(nextProvider: AiProviderId) {
    const prevDefault = AI_PROVIDER_PRESETS[config.provider].defaultModel;
    const nextPreset = AI_PROVIDER_PRESETS[nextProvider];
    const shouldSwapModel =
      !modelManuallyEdited || config.model.trim() === '' || config.model === prevDefault;
    if (shouldSwapModel) {
      modelManuallyEdited = false;
    }
    testStatus = 'idle';
    testMessage = '';
    updateConfig({
      provider: nextProvider,
      model: shouldSwapModel ? nextPreset.defaultModel : config.model,
      customBaseUrl: config.customBaseUrl.trim() || DEFAULT_CUSTOM_BASE_URL
    });
  }

  function handleModelInput(value: string) {
    modelManuallyEdited = value.trim() !== '' && value.trim() !== preset.defaultModel;
    updateConfig({ model: value });
  }

  function handleBaseUrlInput(value: string) {
    testStatus = 'idle';
    testMessage = '';
    updateConfig({ customBaseUrl: value });
  }

  function handleApiKeyInput(value: string) {
    testStatus = 'idle';
    testMessage = '';
    updateConfig({ apiKey: value });
  }

  function handleRememberKeyChange(checked: boolean) {
    updateConfig({ rememberKey: checked });
  }

  function handleAutoRepairChange(checked: boolean) {
    updateConfig({ autoRepair: checked });
  }

  function handleForgetKey() {
    if (testController) {
      testController.abort();
      testController = null;
    }
    forgetAiKey();
    showKey = false;
    testStatus = 'idle';
    testMessage = '';
    onChange({ ...config, apiKey: '', rememberKey: false });
  }

  async function handleTestConnection() {
    if (testing && testController) {
      testController.abort();
      testController = null;
      testing = false;
      testStatus = 'idle';
      testMessage = '';
      return;
    }

    const controller = new AbortController();
    testController = controller;
    testing = true;
    testStatus = 'idle';
    testMessage = '';

    try {
      const res = await testConnection(config, controller.signal);
      if (controller.signal.aborted) return;
      testStatus = 'ok';
      testMessage = `Connected (${res.model})`;
    } catch (err) {
      if (controller.signal.aborted) return;
      const raw = err instanceof Error ? err.message : String(err);
      testStatus = 'error';
      testMessage = redactSecrets(raw, config.apiKey);
    } finally {
      if (testController === controller) {
        testController = null;
        testing = false;
      }
    }
  }

  onDestroy(() => {
    if (testController) {
      testController.abort();
      testController = null;
    }
  });
</script>

<section
  data-testid="ai-settings-panel"
  aria-label="AI Provider Settings"
  class="bg-[#0C0F15] border-b border-hairline px-4 py-3 space-y-3 text-xs"
>
  <div class="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
    <div class="space-y-1 min-w-0">
      <label for="ai-provider-select" class="block text-[10px] font-mono uppercase tracking-wider text-[#94A3B8]">
        Provider
      </label>
      <select
        id="ai-provider-select"
        data-testid="ai-provider-select"
        value={config.provider}
        onchange={(e) => handleProviderChange((e.currentTarget as HTMLSelectElement).value as AiProviderId)}
        class="w-full bg-obsidian border border-hairline hover:border-hairlineHover rounded px-2 py-1.5 text-[11.5px] font-mono text-[#F1F5F9] focus:outline-none focus:border-amberAccent cursor-pointer"
      >
        {#each PROVIDER_ORDER as id (id)}
          <option value={id}>{AI_PROVIDER_PRESETS[id].label}</option>
        {/each}
      </select>
    </div>

    <div class="space-y-1 min-w-0">
      <label for="ai-model-input" class="block text-[10px] font-mono uppercase tracking-wider text-[#94A3B8]">
        Model ID
      </label>
      <input
        id="ai-model-input"
        data-testid="ai-model-input"
        type="text"
        list={`ai-model-hints-${config.provider}`}
        value={config.model}
        oninput={(e) => handleModelInput((e.currentTarget as HTMLInputElement).value)}
        placeholder={preset.defaultModel}
        autocomplete="off"
        spellcheck="false"
        class="w-full bg-obsidian border border-hairline hover:border-hairlineHover rounded px-2 py-1.5 text-[11.5px] font-mono text-[#F1F5F9] placeholder:text-[#475569] focus:outline-none focus:border-amberAccent"
      />
      <datalist id={`ai-model-hints-${config.provider}`}>
        {#each preset.exampleModels as example (example)}
          <option value={example}></option>
        {/each}
      </datalist>
    </div>
  </div>

  {#if isCustom}
    <div class="space-y-1">
      <label for="ai-base-url-input" class="block text-[10px] font-mono uppercase tracking-wider text-[#94A3B8]">
        Custom / Ollama Base URL
      </label>
      <input
        id="ai-base-url-input"
        data-testid="ai-base-url-input"
        type="url"
        value={config.customBaseUrl}
        oninput={(e) => handleBaseUrlInput((e.currentTarget as HTMLInputElement).value)}
        placeholder={DEFAULT_CUSTOM_BASE_URL}
        autocomplete="off"
        spellcheck="false"
        class="w-full bg-obsidian border border-hairline hover:border-hairlineHover rounded px-2 py-1.5 text-[11.5px] font-mono text-[#F1F5F9] placeholder:text-[#475569] focus:outline-none focus:border-amberAccent"
      />
      <p class="text-[10.5px] text-[#64748B] leading-snug">
        OpenAI-compatible endpoint. From a hosted origin, set <code class="text-[#94A3B8] font-mono">OLLAMA_ORIGINS</code> to this exact origin (not <code class="text-[#94A3B8] font-mono">*</code>).
      </p>
    </div>
  {/if}

  <div class="space-y-1.5">
    <div class="flex items-center justify-between gap-2">
      <label for="ai-api-key-input" class="text-[10px] font-mono uppercase tracking-wider text-[#94A3B8]">
        API Key {#if isCustom}<span class="text-[#5B677D] normal-case">(optional for local Ollama)</span>{/if}
      </label>
      <button
        type="button"
        data-testid="btn-ai-forget-key"
        onclick={handleForgetKey}
        disabled={!config.apiKey && !config.rememberKey}
        class="text-[10px] font-mono text-[#94A3B8] hover:text-crimsonErr disabled:opacity-40 disabled:hover:text-[#94A3B8] transition cursor-pointer disabled:cursor-default"
      >
        Forget Key
      </button>
    </div>

    <div class="flex items-center gap-1.5">
      <div class="relative flex-1 min-w-0">
        <input
          id="ai-api-key-input"
          data-testid="ai-api-key-input"
          type={showKey ? 'text' : 'password'}
          value={config.apiKey}
          oninput={(e) => handleApiKeyInput((e.currentTarget as HTMLInputElement).value)}
          placeholder={isCustom ? 'Optional bearer token' : 'Paste provider API key'}
          autocomplete="off"
          spellcheck="false"
          class="w-full bg-obsidian border border-hairline hover:border-hairlineHover rounded pl-2 pr-12 py-1.5 text-[11.5px] font-mono text-[#F1F5F9] placeholder:text-[#475569] focus:outline-none focus:border-amberAccent"
        />
        <button
          type="button"
          data-testid="btn-ai-toggle-key"
          onclick={() => (showKey = !showKey)}
          aria-label={showKey ? 'Hide API key' : 'Show API key'}
          class="absolute right-1.5 top-1/2 -translate-y-1/2 px-1.5 py-0.5 rounded text-[10px] font-mono text-[#64748B] hover:text-[#E2E8F0] transition cursor-pointer"
        >
          {showKey ? 'Hide' : 'Show'}
        </button>
      </div>

      <button
        type="button"
        data-testid="btn-ai-test-connection"
        onclick={handleTestConnection}
        class="clause-btn-secondary shrink-0 px-2.5 py-1.5 rounded bg-elevated hover:bg-[#1B222F] text-[#E2E8F0] border border-hairline hover:border-hairlineHover text-[11px] font-mono cursor-pointer whitespace-nowrap"
      >
        {testing ? 'Cancel' : 'Test Connection'}
      </button>
    </div>

    {#if testStatus === 'ok'}
      <p data-testid="ai-test-status" class="text-[10.5px] font-mono text-emeraldOk">
        ✓ {testMessage}
      </p>
    {:else if testStatus === 'error'}
      <p data-testid="ai-test-status" class="text-[10.5px] font-mono text-crimsonErr break-words">
        ✕ {testMessage}
      </p>
    {/if}
  </div>

  <div class="space-y-1.5 pt-0.5 border-t border-hairline/70">
    <label class="flex items-start gap-2 cursor-pointer select-none">
      <input
        type="checkbox"
        data-testid="ai-remember-key"
        checked={config.rememberKey}
        onchange={(e) => handleRememberKeyChange((e.currentTarget as HTMLInputElement).checked)}
        class="mt-0.5 accent-[#F59E0B] cursor-pointer"
      />
      <span class="text-[11px] text-[#CBD5E1] leading-snug">
        Remember key in this browser <span class="text-[#64748B] font-mono text-[10px]">(localStorage)</span>
      </span>
    </label>

    <label class="flex items-start gap-2 cursor-pointer select-none">
      <input
        type="checkbox"
        data-testid="ai-auto-repair"
        checked={config.autoRepair}
        onchange={(e) => handleAutoRepairChange((e.currentTarget as HTMLInputElement).checked)}
        class="mt-0.5 accent-[#F59E0B] cursor-pointer"
      />
      <span class="text-[11px] text-[#CBD5E1] leading-snug">
        Auto-repair with pruv + Z3 <span class="text-[#64748B] font-mono text-[10px]">(max 2 retries)</span>
      </span>
    </label>

    <p class="text-[10px] text-[#5B677D] leading-relaxed">
      Keys stay in memory only unless checked above. Requests go directly from your browser to {preset.label} — never through Clause servers.
    </p>
  </div>
</section>
