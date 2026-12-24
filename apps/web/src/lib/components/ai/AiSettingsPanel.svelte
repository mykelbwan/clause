<script lang="ts">
  import { onDestroy } from 'svelte';
  import {
    AI_PROVIDER_PRESETS,
    DEFAULT_CUSTOM_BASE_URL,
    fetchAvailableModels,
    forgetAiKey,
    redactSecrets,
    saveAiConfig,
    testConnection,
    type AiConfig,
    type AiModelOption,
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

  let availableModels = $state<AiModelOption[]>([]);
  let modelSearch = $state('');
  let fetchingModels = $state(false);
  let modelsStatus = $state<'idle' | 'loading' | 'ok' | 'empty' | 'error'>('idle');
  let modelsMessage = $state('');
  let modelsController: AbortController | null = null;
  let lastFetchedSignature = '';
  let pasteTimer: ReturnType<typeof setTimeout> | null = null;

  const preset = $derived(AI_PROVIDER_PRESETS[config.provider]);
  const isCustom = $derived(config.provider === 'custom');
  const canFetchModels = $derived(
    fetchingModels ||
      !preset.requiresApiKey ||
      config.provider === 'openrouter' ||
      config.apiKey.trim().length > 0
  );

  const filteredModels = $derived.by(() => {
    const q = modelSearch.trim().toLowerCase();
    if (!q) return availableModels;
    return availableModels.filter(
      (m) => m.id.toLowerCase().includes(q) || m.label.toLowerCase().includes(q)
    );
  });

  const modelCountLabel = $derived(
    availableModels.length === 1 ? '1 model' : `${availableModels.length} models`
  );

  const currentModelInFiltered = $derived(
    filteredModels.some((m) => m.id === config.model.trim())
  );

  function fetchSignature(cfg: AiConfig = config): string {
    return `${cfg.provider}\0${cfg.provider === 'custom' ? cfg.customBaseUrl.trim() : ''}\0${cfg.apiKey.trim()}`;
  }

  function formatContextLength(tokens: number | undefined): string {
    if (!tokens || !Number.isFinite(tokens)) return '';
    if (tokens >= 1_000_000) return `${(tokens / 1_000_000).toFixed(tokens % 1_000_000 === 0 ? 0 : 1)}M`;
    if (tokens >= 1000) return `${Math.round(tokens / 1000)}k`;
    return String(tokens);
  }

  function updateConfig(patch: Partial<AiConfig>) {
    const saved = saveAiConfig({ ...config, ...patch });
    onChange(saved);
    return saved;
  }

  function abortModelsFetch() {
    if (modelsController) {
      modelsController.abort();
      modelsController = null;
    }
    fetchingModels = false;
  }

  function abortTestConnection() {
    if (testController) {
      testController.abort();
      testController = null;
    }
    testing = false;
  }

  function resetModelsState() {
    abortModelsFetch();
    availableModels = [];
    modelSearch = '';
    modelsStatus = 'idle';
    modelsMessage = '';
    lastFetchedSignature = '';
  }

  function handleProviderChange(nextProvider: AiProviderId) {
    abortTestConnection();
    resetModelsState();
    testStatus = 'idle';
    testMessage = '';
    updateConfig({
      provider: nextProvider,
      model: '',
      customBaseUrl: config.customBaseUrl.trim() || DEFAULT_CUSTOM_BASE_URL
    });
  }

  function handleModelInput(value: string) {
    updateConfig({ model: value });
  }

  function handleModelSelect(value: string) {
    if (!value) return;
    updateConfig({ model: value });
  }

  function handleBaseUrlInput(value: string) {
    abortTestConnection();
    abortModelsFetch();
    lastFetchedSignature = '';
    testStatus = 'idle';
    testMessage = '';
    modelsStatus = 'idle';
    modelsMessage = '';
    updateConfig({ customBaseUrl: value });
  }

  function handleApiKeyInput(value: string) {
    abortTestConnection();
    abortModelsFetch();
    lastFetchedSignature = '';
    testStatus = 'idle';
    testMessage = '';
    modelsStatus = 'idle';
    modelsMessage = '';
    updateConfig({ apiKey: value });
  }

  function handleApiKeyBlur() {
    if (!config.apiKey.trim()) return;
    if (fetchSignature(config) === lastFetchedSignature) return;
    void fetchModels(config, { allowToggleCancel: false });
  }

  function handleApiKeyPaste() {
    if (pasteTimer) clearTimeout(pasteTimer);
    pasteTimer = setTimeout(() => {
      pasteTimer = null;
      if (!config.apiKey.trim()) return;
      if (fetchSignature(config) === lastFetchedSignature) return;
      void fetchModels(config, { allowToggleCancel: false });
    }, 0);
  }

  function handleRememberKeyChange(checked: boolean) {
    updateConfig({ rememberKey: checked });
  }

  function handleAutoRepairChange(checked: boolean) {
    updateConfig({ autoRepair: checked });
  }

  function handleForgetKey() {
    abortTestConnection();
    resetModelsState();
    forgetAiKey();
    showKey = false;
    testStatus = 'idle';
    testMessage = '';
    onChange({ ...config, apiKey: '', rememberKey: false });
  }

  async function fetchModels(
    targetConfig: AiConfig = config,
    options: { allowToggleCancel?: boolean } = {}
  ): Promise<AiModelOption[] | null> {
    if (fetchingModels && modelsController) {
      if (options.allowToggleCancel) {
        abortModelsFetch();
        modelsStatus = availableModels.length > 0 ? 'ok' : 'idle';
        modelsMessage = '';
        return null;
      }
      abortModelsFetch();
    }

    const sig = fetchSignature(targetConfig);
    const controller = new AbortController();
    modelsController = controller;
    fetchingModels = true;
    modelsStatus = 'loading';
    modelsMessage = 'Fetching models…';

    try {
      const models = await fetchAvailableModels(targetConfig, controller.signal);
      if (controller.signal.aborted) return null;

      availableModels = models;
      lastFetchedSignature = sig;
      if (models.length === 0) {
        modelsStatus = 'empty';
        modelsMessage = 'No models returned. Enter a model ID manually.';
      } else {
        modelsStatus = 'ok';
        modelsMessage = '';
        const currentModel = targetConfig.model.trim();
        if (!currentModel || !models.some((m) => m.id === currentModel)) {
          updateConfig({ model: models[0]!.id });
        }
      }
      return models;
    } catch (err) {
      if (controller.signal.aborted) return null;
      const raw = err instanceof Error ? err.message : String(err);
      modelsStatus = 'error';
      modelsMessage = redactSecrets(raw, targetConfig.apiKey);
      return null;
    } finally {
      if (modelsController === controller) {
        modelsController = null;
        fetchingModels = false;
      }
    }
  }

  async function handleTestConnection() {
    if (testing && testController) {
      abortTestConnection();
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
      if (!config.model.trim()) {
        const models = await fetchModels(config, { allowToggleCancel: false });
        if (controller.signal.aborted) return;
        if (models && models.length > 0) {
          testStatus = 'ok';
          testMessage = `Connected (${models.length === 1 ? '1 model' : `${models.length} models`} available)`;
        } else if (models) {
          testStatus = 'ok';
          testMessage = 'Connected (no models returned; enter a model ID manually)';
        } else if (modelsStatus === 'error') {
          testStatus = 'error';
          testMessage = modelsMessage;
        }
        return;
      }

      const res = await testConnection(config, controller.signal);
      if (controller.signal.aborted) return;
      testStatus = 'ok';
      testMessage = `Connected (${res.model})`;
      if (fetchSignature(config) !== lastFetchedSignature) {
        void fetchModels(config, { allowToggleCancel: false });
      }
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
    if (pasteTimer) {
      clearTimeout(pasteTimer);
      pasteTimer = null;
    }
    abortTestConnection();
    abortModelsFetch();
  });
</script>

<section
  data-testid="ai-settings-panel"
  aria-label="AI Provider Settings"
  class="shrink-0 max-h-[42vh] overflow-y-auto bg-[#0C0F15] border-b border-hairline px-3.5 py-2.5 space-y-2 text-xs"
>
  <div class="space-y-1 min-w-0">
    <label for="ai-provider-select" class="block text-[10px] font-mono uppercase tracking-wider text-[#94A3B8]">
      Provider
    </label>
    <select
      id="ai-provider-select"
      data-testid="ai-provider-select"
      value={config.provider}
      onchange={(e) => handleProviderChange((e.currentTarget as HTMLSelectElement).value as AiProviderId)}
      class="w-full bg-obsidian border border-hairline hover:border-hairlineHover rounded px-2 py-1 text-[11.5px] font-mono text-[#F1F5F9] focus:outline-none focus:border-amberAccent cursor-pointer"
    >
      {#each PROVIDER_ORDER as id (id)}
        <option value={id}>{AI_PROVIDER_PRESETS[id].label}</option>
      {/each}
    </select>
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

  <div class="space-y-1">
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
          onblur={handleApiKeyBlur}
          onpaste={handleApiKeyPaste}
          placeholder={isCustom ? 'Optional bearer token' : 'Paste provider API key'}
          autocomplete="off"
          spellcheck="false"
          class="w-full bg-obsidian border border-hairline hover:border-hairlineHover rounded pl-2 pr-12 py-1 text-[11.5px] font-mono text-[#F1F5F9] placeholder:text-[#475569] focus:outline-none focus:border-amberAccent"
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
        class="clause-btn-secondary shrink-0 px-2.5 py-1 rounded bg-elevated hover:bg-[#1B222F] text-[#E2E8F0] border border-hairline hover:border-hairlineHover text-[11px] font-mono cursor-pointer whitespace-nowrap"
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

  <div class="space-y-1">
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
  </div>

  <div class="space-y-1 min-w-0 pt-1.5 border-t border-hairline/70">
    <div class="flex items-center justify-between gap-2">
      <div class="flex items-center gap-1.5 min-w-0">
        <label for="ai-model-input" class="text-[10px] font-mono uppercase tracking-wider text-[#94A3B8]">
          Model ID
        </label>
        {#if availableModels.length > 0}
          <span
            data-testid="ai-model-count"
            class="px-1.5 py-0.2 rounded text-[9.5px] font-mono bg-cyanCtx/10 text-cyanCtx border border-cyanCtx/30 tabular whitespace-nowrap"
          >
            {modelCountLabel}
          </span>
        {/if}
      </div>

      <button
        type="button"
        data-testid="btn-ai-fetch-models"
        disabled={!canFetchModels}
        onclick={() => fetchModels(config, { allowToggleCancel: true })}
        class="clause-btn-secondary shrink-0 px-2 py-0.5 rounded bg-elevated hover:bg-[#1B222F] text-[#CBD5E1] border border-hairline hover:border-hairlineHover text-[10px] font-mono cursor-pointer disabled:opacity-40 disabled:cursor-default whitespace-nowrap"
      >
        {fetchingModels ? 'Cancel' : 'Fetch Models'}
      </button>
    </div>

    {#if availableModels.length > 10}
      <input
        type="search"
        data-testid="ai-model-search"
        aria-label="Filter fetched models"
        value={modelSearch}
        oninput={(e) => (modelSearch = (e.currentTarget as HTMLInputElement).value)}
        placeholder="Filter models…"
        autocomplete="off"
        spellcheck="false"
        class="w-full bg-obsidian border border-hairline hover:border-hairlineHover rounded px-2 py-1 text-[11px] font-mono text-[#F1F5F9] placeholder:text-[#475569] focus:outline-none focus:border-amberAccent"
      />
    {/if}

    {#if availableModels.length > 0}
      <select
        data-testid="ai-model-select"
        aria-label="Select fetched model"
        value={currentModelInFiltered ? config.model.trim() : ''}
        onchange={(e) => handleModelSelect((e.currentTarget as HTMLSelectElement).value)}
        class="w-full bg-obsidian border border-hairline hover:border-hairlineHover rounded px-2 py-1 text-[11.5px] font-mono text-[#F1F5F9] focus:outline-none focus:border-amberAccent cursor-pointer"
      >
        {#if !currentModelInFiltered}
          <option value="">
            {filteredModels.length === 0 ? 'No matches — edit ID below' : 'Select a fetched model…'}
          </option>
        {/if}
        {#each filteredModels as option (option.id)}
          {@const ctx = formatContextLength(option.contextLength)}
          <option value={option.id}>
            {option.label !== option.id ? `${option.label} (${option.id})` : option.id}{ctx ? ` · ${ctx}` : ''}
          </option>
        {/each}
      </select>
    {/if}

    <input
      id="ai-model-input"
      data-testid="ai-model-input"
      type="text"
      list={`ai-model-hints-${config.provider}`}
      value={config.model}
      oninput={(e) => handleModelInput((e.currentTarget as HTMLInputElement).value)}
      placeholder={preset.modelPlaceholder}
      autocomplete="off"
      spellcheck="false"
      class="w-full bg-obsidian border border-hairline hover:border-hairlineHover rounded px-2 py-1 text-[11.5px] font-mono text-[#F1F5F9] placeholder:text-[#475569] focus:outline-none focus:border-amberAccent"
    />
    <datalist id={`ai-model-hints-${config.provider}`}>
      {#each availableModels as option (option.id)}
        <option value={option.id}>{option.label}</option>
      {/each}
    </datalist>

    {#if modelsStatus === 'loading'}
      <p data-testid="ai-models-status" class="text-[10.5px] font-mono text-amberAccent">
        Fetching models…
      </p>
    {:else if modelsStatus === 'empty'}
      <p data-testid="ai-models-status" class="text-[10.5px] font-mono text-[#94A3B8]">
        {modelsMessage}
      </p>
    {:else if modelsStatus === 'error'}
      <p data-testid="ai-models-status" class="text-[10.5px] font-mono text-crimsonErr break-words">
        ✕ {modelsMessage}
      </p>
    {/if}
  </div>

  <p class="text-[10px] text-[#5B677D] leading-relaxed pt-0.5 border-t border-hairline/70">
    Keys stay in memory only unless checked above. Requests go directly from your browser to {preset.label} — never through Clause servers.
  </p>
</section>
