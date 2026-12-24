import {
  AI_PROVIDER_PRESETS,
  DEFAULT_CUSTOM_BASE_URL,
  isAiProviderId,
  type AiConfig
} from './types.js';

export const AI_SETTINGS_STORAGE_KEY = 'clause.ai.settings.v1';

export const DEFAULT_AI_CONFIG: AiConfig = {
  provider: 'openrouter',
  model: AI_PROVIDER_PRESETS.openrouter.defaultModel,
  apiKey: '',
  customBaseUrl: DEFAULT_CUSTOM_BASE_URL,
  rememberKey: false,
  autoRepair: true,
  maxRetries: 2
};

let memoryApiKey = '';

function clampMaxRetries(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return DEFAULT_AI_CONFIG.maxRetries;
  }
  return Math.min(2, Math.max(0, Math.trunc(value)));
}

function getSafeLocalStorage(): Storage | null {
  try {
    const storage = (globalThis as { localStorage?: Storage }).localStorage;
    if (!storage || typeof storage.getItem !== 'function' || typeof storage.setItem !== 'function') {
      return null;
    }
    return storage;
  } catch {
    return null;
  }
}

function normalizeConfig(input: AiConfig): AiConfig {
  const provider = isAiProviderId(input.provider) ? input.provider : DEFAULT_AI_CONFIG.provider;
  const preset = AI_PROVIDER_PRESETS[provider];
  const model = typeof input.model === 'string' && input.model.trim() ? input.model.trim() : preset.defaultModel;
  const customBaseUrl =
    typeof input.customBaseUrl === 'string' && input.customBaseUrl.trim()
      ? input.customBaseUrl.trim()
      : DEFAULT_CUSTOM_BASE_URL;
  return {
    provider,
    model,
    apiKey: typeof input.apiKey === 'string' ? input.apiKey : '',
    customBaseUrl,
    rememberKey: input.rememberKey === true,
    autoRepair: typeof input.autoRepair === 'boolean' ? input.autoRepair : DEFAULT_AI_CONFIG.autoRepair,
    maxRetries: clampMaxRetries(input.maxRetries)
  };
}

/**
 * Loads AI settings from the isolated `clause.ai.settings.v1` key.
 * Keys remain memory-only unless `rememberKey === true` was persisted.
 */
export function loadAiConfig(): AiConfig {
  const storage = getSafeLocalStorage();
  if (!storage) {
    return { ...DEFAULT_AI_CONFIG, apiKey: memoryApiKey };
  }

  let raw: string | null = null;
  try {
    raw = storage.getItem(AI_SETTINGS_STORAGE_KEY);
  } catch {
    return { ...DEFAULT_AI_CONFIG, apiKey: memoryApiKey };
  }

  if (!raw) {
    return { ...DEFAULT_AI_CONFIG, apiKey: memoryApiKey };
  }

  try {
    const parsed = JSON.parse(raw) as Partial<Record<keyof AiConfig, unknown>>;
    const provider = isAiProviderId(parsed.provider) ? parsed.provider : DEFAULT_AI_CONFIG.provider;
    const preset = AI_PROVIDER_PRESETS[provider];
    const rememberKey = parsed.rememberKey === true;

    let apiKey = memoryApiKey;
    if (rememberKey && typeof parsed.apiKey === 'string') {
      apiKey = parsed.apiKey;
      memoryApiKey = parsed.apiKey;
    }

    return {
      provider,
      model: typeof parsed.model === 'string' && parsed.model.trim() ? parsed.model.trim() : preset.defaultModel,
      apiKey,
      customBaseUrl:
        typeof parsed.customBaseUrl === 'string' && parsed.customBaseUrl.trim()
          ? parsed.customBaseUrl.trim()
          : DEFAULT_CUSTOM_BASE_URL,
      rememberKey,
      autoRepair: typeof parsed.autoRepair === 'boolean' ? parsed.autoRepair : DEFAULT_AI_CONFIG.autoRepair,
      maxRetries: clampMaxRetries(parsed.maxRetries)
    };
  } catch {
    return { ...DEFAULT_AI_CONFIG, apiKey: memoryApiKey };
  }
}

/**
 * Saves AI settings to the isolated `clause.ai.settings.v1` key.
 * - Updates in-memory API key state.
 * - Only persists `apiKey` to `localStorage` when `config.rememberKey === true`.
 * - Explicitly strips any previously stored `apiKey` when `config.rememberKey === false`.
 */
export function saveAiConfig(config: AiConfig): AiConfig {
  const normalized = normalizeConfig(config);
  memoryApiKey = normalized.apiKey;

  const storage = getSafeLocalStorage();
  if (storage) {
    const persisted: Record<string, unknown> = {
      provider: normalized.provider,
      model: normalized.model,
      customBaseUrl: normalized.customBaseUrl,
      rememberKey: normalized.rememberKey,
      autoRepair: normalized.autoRepair,
      maxRetries: normalized.maxRetries
    };
    if (normalized.rememberKey && normalized.apiKey.length > 0) {
      persisted.apiKey = normalized.apiKey;
    }
    try {
      storage.setItem(AI_SETTINGS_STORAGE_KEY, JSON.stringify(persisted));
    } catch {
      // Gracefully ignore unavailable/quota-exceeded localStorage.
    }
  }

  return { ...normalized };
}

/**
 * Clears the in-memory API key and removes any persisted key from `clause.ai.settings.v1`.
 */
export function forgetAiKey(): void {
  memoryApiKey = '';

  const storage = getSafeLocalStorage();
  if (!storage) return;

  try {
    const raw = storage.getItem(AI_SETTINGS_STORAGE_KEY);
    if (!raw) return;
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      delete parsed.apiKey;
      parsed.rememberKey = false;
      storage.setItem(AI_SETTINGS_STORAGE_KEY, JSON.stringify(parsed));
    } else {
      storage.removeItem(AI_SETTINGS_STORAGE_KEY);
    }
  } catch {
    try {
      storage.removeItem(AI_SETTINGS_STORAGE_KEY);
    } catch {
      // Gracefully ignore unavailable storage.
    }
  }
}

/** Returns the current in-memory API key (without touching `localStorage`). */
export function getInMemoryAiKey(): string {
  return memoryApiKey;
}
