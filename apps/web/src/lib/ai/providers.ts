import {
  AI_PROVIDER_PRESETS,
  AiClientError,
  DEFAULT_CUSTOM_BASE_URL,
  isAiProviderId,
  type AiChatRequest,
  type AiChatResponse,
  type AiConfig,
  type AiModelOption,
  type AiProviderId
} from './types.js';

const ANTHROPIC_VERSION = '2023-06-01';
const ANTHROPIC_DEFAULT_MAX_TOKENS = 4096;
const MAX_ERROR_DETAIL_LENGTH = 500;

const OPENROUTER_MODELS_URL = 'https://openrouter.ai/api/v1/models';
const OPENAI_MODELS_URL = 'https://api.openai.com/v1/models';
const ANTHROPIC_MODELS_URL = 'https://api.anthropic.com/v1/models?limit=100';
const GEMINI_MODELS_URL = 'https://generativelanguage.googleapis.com/v1beta/models?pageSize=100';

const OPENAI_NON_CHAT_MODEL_RE =
  /embedding|whisper|tts|dall-e|moderation|transcribe|realtime|sora|babbage|davinci/i;

const GEMINI_NON_CODING_SUBSTRINGS: readonly string[] = [
  'image',
  '-tts',
  'tts-',
  'nano-banana',
  'lyria',
  'transcribe',
  'robotics',
  'computer-use',
  'deep-research',
  'imagen',
  'veo',
  'embedding',
  'aqa',
  'audio'
];

function isExcludedGeminiModel(id: string, displayName: string): boolean {
  const idLower = id.toLowerCase();
  const nameLower = displayName.toLowerCase();
  return GEMINI_NON_CODING_SUBSTRINGS.some(
    (token) => idLower.includes(token) || nameLower.includes(token)
  );
}

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]']);
const RAW_CREDENTIALS_RE = /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\/[^/?#]*@/;

/**
 * Redacts an API key (raw, trimmed, and URI-encoded forms) from error/diagnostic text.
 */
export function redactSecrets(text: string, apiKey?: string): string {
  if (!text) return text;
  let result = text;
  const candidates = new Set<string>();

  if (apiKey) {
    candidates.add(apiKey);
    const trimmed = apiKey.trim();
    if (trimmed) {
      candidates.add(trimmed);
      const encoded = encodeURIComponent(trimmed);
      if (encoded !== trimmed) {
        candidates.add(encoded);
      }
    }
  }

  for (const secret of candidates) {
    if (secret.length > 0 && result.includes(secret)) {
      result = result.split(secret).join('[REDACTED]');
    }
  }

  return result;
}

/**
 * Fail-closed endpoint URL validator:
 * - Allows `https:` URLs generally.
 * - Allows `http:` ONLY for strict loopback hosts (`127.0.0.1`, `localhost`, `[::1]`).
 * - Rejects embedded credentials and malformed/non-http(s) URLs.
 */
export function validateEndpointUrl(url: string): string {
  const trimmed = url.trim();
  if (!trimmed) {
    throw new AiClientError('invalid_config', 'Endpoint URL must not be empty.', {
      retryable: false
    });
  }

  if (RAW_CREDENTIALS_RE.test(trimmed)) {
    throw new AiClientError('invalid_config', 'Endpoint URL must not contain embedded credentials.', {
      retryable: false
    });
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new AiClientError('invalid_config', 'Endpoint URL is invalid.', {
      retryable: false
    });
  }

  if (parsed.username !== '' || parsed.password !== '') {
    throw new AiClientError('invalid_config', 'Endpoint URL must not contain embedded credentials.', {
      retryable: false
    });
  }

  if (parsed.protocol === 'https:') {
    return parsed.toString();
  }

  if (parsed.protocol === 'http:') {
    const host = parsed.hostname.toLowerCase();
    if (LOOPBACK_HOSTS.has(host)) {
      return parsed.toString();
    }
    throw new AiClientError(
      'invalid_config',
      'Insecure http:// endpoints are blocked for remote hosts. Use https://, or http:// with loopback (127.0.0.1, localhost, [::1]) for local models.',
      { retryable: false }
    );
  }

  throw new AiClientError('invalid_config', 'Endpoint URL must use https:// (or loopback http://).', {
    retryable: false
  });
}

function getLocationOrigin(): string | undefined {
  const origin = (globalThis as { location?: { origin?: unknown } }).location?.origin;
  if (typeof origin === 'string' && origin.length > 0 && origin !== 'null') {
    return origin;
  }
  return undefined;
}

function buildOpenAiCompatibleBody(req: AiChatRequest, model: string): Record<string, unknown> {
  const messages: Array<{ role: 'system' | 'user' | 'assistant'; content: string }> = [];
  if (req.system) {
    messages.push({ role: 'system', content: req.system });
  }
  for (const msg of req.messages) {
    messages.push({ role: msg.role, content: msg.content });
  }
  const body: Record<string, unknown> = { model, messages };
  if (req.temperature !== undefined) {
    body.temperature = req.temperature;
  }
  if (req.maxTokens !== undefined) {
    body.max_tokens = req.maxTokens;
  }
  return body;
}

interface PreparedRequest {
  url: string;
  headers: Record<string, string>;
  body: Record<string, unknown>;
}

function prepareProviderRequest(req: AiChatRequest, model: string, apiKey: string): PreparedRequest {
  const { config } = req;
  const provider = config.provider;

  switch (provider) {
    case 'openrouter': {
      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`,
        'X-Title': 'Clause IDE'
      };
      const origin = getLocationOrigin();
      if (origin) {
        headers['HTTP-Referer'] = origin;
      }
      return {
        url: validateEndpointUrl(AI_PROVIDER_PRESETS.openrouter.endpoint),
        headers,
        body: buildOpenAiCompatibleBody(req, model)
      };
    }

    case 'openai': {
      return {
        url: validateEndpointUrl(AI_PROVIDER_PRESETS.openai.endpoint),
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${apiKey}`
        },
        body: buildOpenAiCompatibleBody(req, model)
      };
    }

    case 'anthropic': {
      const body: Record<string, unknown> = {
        model,
        max_tokens: req.maxTokens ?? ANTHROPIC_DEFAULT_MAX_TOKENS,
        system: req.system,
        messages: req.messages.map((m) => ({ role: m.role, content: m.content }))
      };
      if (req.temperature !== undefined) {
        body.temperature = req.temperature;
      }
      return {
        url: validateEndpointUrl(AI_PROVIDER_PRESETS.anthropic.endpoint),
        headers: {
          'Content-Type': 'application/json',
          'x-api-key': apiKey,
          'anthropic-version': ANTHROPIC_VERSION,
          'anthropic-dangerous-direct-browser-access': 'true'
        },
        body
      };
    }

    case 'gemini': {
      const generationConfig: Record<string, unknown> = {};
      if (req.temperature !== undefined) {
        generationConfig.temperature = req.temperature;
      }
      if (req.maxTokens !== undefined) {
        generationConfig.maxOutputTokens = req.maxTokens;
      }
      const body: Record<string, unknown> = {
        contents: req.messages.map((m) => ({
          role: m.role === 'assistant' ? 'model' : 'user',
          parts: [{ text: m.content }]
        })),
        generationConfig
      };
      if (req.system) {
        body.systemInstruction = { parts: [{ text: req.system }] };
      }
      const rawUrl = `${AI_PROVIDER_PRESETS.gemini.endpoint}/${encodeURIComponent(model)}:generateContent`;
      return {
        url: validateEndpointUrl(rawUrl),
        headers: {
          'Content-Type': 'application/json',
          'x-goog-api-key': apiKey
        },
        body
      };
    }

    case 'custom': {
      const baseUrl = config.customBaseUrl.trim() || DEFAULT_CUSTOM_BASE_URL;
      const headers: Record<string, string> = {
        'Content-Type': 'application/json'
      };
      if (apiKey.length > 0) {
        headers.Authorization = `Bearer ${apiKey}`;
      }
      return {
        url: validateEndpointUrl(baseUrl),
        headers,
        body: buildOpenAiCompatibleBody(req, model)
      };
    }
  }
}

function isAbortError(err: unknown, signal?: AbortSignal): boolean {
  if (signal?.aborted) return true;
  if (err && typeof err === 'object' && 'name' in err) {
    return (err as { name?: unknown }).name === 'AbortError';
  }
  return false;
}

function truncateText(value: string, maxLen = MAX_ERROR_DETAIL_LENGTH): string {
  const normalized = value.replace(/\s+/g, ' ').trim();
  if (normalized.length <= maxLen) return normalized;
  return `${normalized.slice(0, maxLen)}…`;
}

function extractErrorDetail(rawText: string): string {
  const trimmed = rawText.trim();
  if (!trimmed) return '';
  try {
    const parsed = JSON.parse(trimmed) as {
      error?: string | { message?: unknown };
      message?: unknown;
    };
    if (typeof parsed.error === 'string' && parsed.error.trim()) {
      return truncateText(parsed.error);
    }
    if (parsed.error && typeof parsed.error === 'object' && typeof parsed.error.message === 'string') {
      return truncateText(parsed.error.message);
    }
    if (typeof parsed.message === 'string' && parsed.message.trim()) {
      return truncateText(parsed.message);
    }
  } catch {
    // Non-JSON error body; fall through to raw text.
  }
  return truncateText(trimmed);
}

function buildNetworkErrorMessage(provider: AiProviderId): string {
  const base = 'Network or CORS error while contacting the AI provider.';
  if (provider === 'custom') {
    return `${base} For local Ollama, set OLLAMA_ORIGINS to this site's exact origin (e.g. http://127.0.0.1:5173) and restart Ollama.`;
  }
  return base;
}

function asOptionalNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

function parseProviderResponse(
  provider: AiProviderId,
  requestedModel: string,
  payload: unknown,
  status: number
): AiChatResponse {
  if (!payload || typeof payload !== 'object') {
    throw new AiClientError('provider_error', 'Provider returned an unexpected response payload.', {
      status,
      retryable: false
    });
  }

  let text = '';
  let resolvedModel = requestedModel;
  let inputTokens: number | undefined;
  let outputTokens: number | undefined;

  if (provider === 'anthropic') {
    const data = payload as {
      model?: unknown;
      content?: Array<{ type?: unknown; text?: unknown }>;
      usage?: { input_tokens?: unknown; output_tokens?: unknown };
    };
    if (typeof data.model === 'string' && data.model.trim()) {
      resolvedModel = data.model;
    }
    if (Array.isArray(data.content)) {
      text = data.content
        .filter((block) => block && block.type === 'text' && typeof block.text === 'string')
        .map((block) => block.text as string)
        .join('');
    }
    inputTokens = asOptionalNumber(data.usage?.input_tokens);
    outputTokens = asOptionalNumber(data.usage?.output_tokens);
  } else if (provider === 'gemini') {
    const data = payload as {
      modelVersion?: unknown;
      candidates?: Array<{
        content?: { parts?: Array<{ text?: unknown }> };
      }>;
      usageMetadata?: { promptTokenCount?: unknown; candidatesTokenCount?: unknown };
    };
    if (typeof data.modelVersion === 'string' && data.modelVersion.trim()) {
      resolvedModel = data.modelVersion;
    }
    const parts = data.candidates?.[0]?.content?.parts;
    if (Array.isArray(parts)) {
      text = parts
        .filter((part) => part && typeof part.text === 'string')
        .map((part) => part.text as string)
        .join('');
    }
    inputTokens = asOptionalNumber(data.usageMetadata?.promptTokenCount);
    outputTokens = asOptionalNumber(data.usageMetadata?.candidatesTokenCount);
  } else {
    const data = payload as {
      model?: unknown;
      choices?: Array<{
        message?: {
          content?: string | Array<{ type?: unknown; text?: unknown }>;
        };
      }>;
      usage?: { prompt_tokens?: unknown; completion_tokens?: unknown };
    };
    if (typeof data.model === 'string' && data.model.trim()) {
      resolvedModel = data.model;
    }
    const content = data.choices?.[0]?.message?.content;
    if (typeof content === 'string') {
      text = content;
    } else if (Array.isArray(content)) {
      text = content
        .filter((part) => part && typeof part.text === 'string')
        .map((part) => part.text as string)
        .join('');
    }
    inputTokens = asOptionalNumber(data.usage?.prompt_tokens);
    outputTokens = asOptionalNumber(data.usage?.completion_tokens);
  }

  if (text.trim().length === 0) {
    throw new AiClientError('empty_response', 'Provider returned an empty assistant response.', {
      status,
      retryable: false
    });
  }

  const response: AiChatResponse = {
    text,
    model: resolvedModel,
    provider
  };
  if (inputTokens !== undefined || outputTokens !== undefined) {
    response.usage = {
      ...(inputTokens !== undefined ? { inputTokens } : {}),
      ...(outputTokens !== undefined ? { outputTokens } : {})
    };
  }
  return response;
}

function wrapFetchException(
  err: unknown,
  provider: AiProviderId,
  rawApiKey: string,
  signal?: AbortSignal
): AiClientError {
  if (err instanceof AiClientError) {
    return new AiClientError(err.code, redactSecrets(err.message, rawApiKey), {
      status: err.status,
      retryable: err.retryable,
      cause: err
    });
  }
  if (isAbortError(err, signal)) {
    return new AiClientError('aborted', 'AI request was aborted.', {
      retryable: false,
      cause: err
    });
  }
  if (err instanceof TypeError) {
    return new AiClientError(
      'cors_or_network',
      redactSecrets(buildNetworkErrorMessage(provider), rawApiKey),
      { retryable: true, cause: err }
    );
  }
  const rawMsg = err instanceof Error ? err.message : String(err);
  return new AiClientError(
    'provider_error',
    redactSecrets(`AI request failed: ${rawMsg}`, rawApiKey),
    { retryable: false, cause: err }
  );
}

async function buildHttpError(res: Response, rawApiKey: string): Promise<AiClientError> {
  let rawErrorText = '';
  try {
    rawErrorText = await res.text();
  } catch {
    rawErrorText = '';
  }
  const detail = redactSecrets(extractErrorDetail(rawErrorText) || res.statusText || '', rawApiKey);
  const suffix = detail ? `: ${detail}` : '';

  if (res.status === 401 || res.status === 403) {
    return new AiClientError(
      'auth',
      redactSecrets(`Authentication failed (HTTP ${res.status})${suffix}`, rawApiKey),
      { status: res.status, retryable: false }
    );
  }
  if (res.status === 429) {
    return new AiClientError(
      'rate_limit',
      redactSecrets(`Rate limit exceeded (HTTP 429)${suffix}`, rawApiKey),
      { status: 429, retryable: true }
    );
  }
  return new AiClientError(
    'provider_error',
    redactSecrets(`Provider error (HTTP ${res.status})${suffix}`, rawApiKey),
    { status: res.status, retryable: res.status >= 500 }
  );
}

function dedupeAndSortModels(models: AiModelOption[]): AiModelOption[] {
  const byId = new Map<string, AiModelOption>();
  for (const model of models) {
    const id = model.id.trim();
    if (!id || byId.has(id)) continue;
    const label = model.label.trim() || id;
    const entry: AiModelOption = { id, label };
    if (model.contextLength !== undefined && Number.isFinite(model.contextLength)) {
      entry.contextLength = model.contextLength;
    }
    byId.set(id, entry);
  }
  return Array.from(byId.values()).sort((a, b) => a.id.localeCompare(b.id, 'en'));
}

function parseOpenAiCompatibleModels(payload: unknown): AiModelOption[] {
  if (!payload || typeof payload !== 'object') return [];
  const data = (payload as { data?: unknown }).data;
  if (!Array.isArray(data)) return [];
  const out: AiModelOption[] = [];
  for (const item of data) {
    if (!item || typeof item !== 'object') continue;
    const entry = item as { id?: unknown; name?: unknown; context_length?: unknown };
    if (typeof entry.id !== 'string' || !entry.id.trim()) continue;
    const id = entry.id.trim();
    const label = typeof entry.name === 'string' && entry.name.trim() ? entry.name.trim() : id;
    const contextLength = asOptionalNumber(entry.context_length);
    out.push(contextLength !== undefined ? { id, label, contextLength } : { id, label });
  }
  return dedupeAndSortModels(out);
}

function parseOllamaTagsModels(payload: unknown): AiModelOption[] {
  if (!payload || typeof payload !== 'object') return [];
  const models = (payload as { models?: unknown }).models;
  if (!Array.isArray(models)) return [];
  const out: AiModelOption[] = [];
  for (const item of models) {
    if (!item || typeof item !== 'object') continue;
    const name = (item as { name?: unknown }).name;
    if (typeof name !== 'string' || !name.trim()) continue;
    const id = name.trim();
    out.push({ id, label: id });
  }
  return dedupeAndSortModels(out);
}

function deriveCustomModelsEndpoints(customBaseUrl: string): {
  openAiModelsUrl: string;
  ollamaTagsUrl: string;
} {
  const validated = validateEndpointUrl(customBaseUrl.trim() || DEFAULT_CUSTOM_BASE_URL);
  const parsed = new URL(validated);
  const origin = parsed.origin;

  const trimmedPath = parsed.pathname.replace(/\/+$/, '');
  let modelsPath: string;
  if (/\/chat\/completions$/i.test(trimmedPath)) {
    modelsPath = trimmedPath.replace(/\/chat\/completions$/i, '/models');
  } else if (/\/models$/i.test(trimmedPath)) {
    modelsPath = trimmedPath;
  } else if (/\/v1$/i.test(trimmedPath)) {
    modelsPath = `${trimmedPath}/models`;
  } else {
    modelsPath = `${trimmedPath}/models`;
  }

  const openAiUrl = new URL(validated);
  openAiUrl.pathname = modelsPath;
  openAiUrl.search = '';
  openAiUrl.hash = '';

  return {
    openAiModelsUrl: validateEndpointUrl(openAiUrl.toString()),
    ollamaTagsUrl: validateEndpointUrl(`${origin}/api/tags`)
  };
}

/**
 * Fetches available models directly from the configured BYOK AI provider.
 * Uses fail-closed endpoint validation, redacted errors, and normalized `AiClientError` codes.
 */
export async function fetchAvailableModels(
  config: AiConfig,
  signal?: AbortSignal,
  fetchImpl: typeof fetch = globalThis.fetch
): Promise<AiModelOption[]> {
  if (!isAiProviderId(config.provider)) {
    throw new AiClientError('invalid_config', 'Unsupported AI provider.', { retryable: false });
  }

  const preset = AI_PROVIDER_PRESETS[config.provider];
  const apiKey = config.apiKey.trim();

  // OpenRouter allows listing models with or without an API key; custom/local allows empty key.
  if (preset.requiresApiKey && config.provider !== 'openrouter' && !apiKey) {
    throw new AiClientError('invalid_config', `An API key is required for ${preset.label}.`, {
      retryable: false
    });
  }

  if (typeof fetchImpl !== 'function') {
    throw new AiClientError('cors_or_network', 'fetch is unavailable in this environment.', {
      retryable: false
    });
  }

  const getJson = async (url: string, headers: Record<string, string>): Promise<{ res: Response; json?: unknown; invalidJson: boolean }> => {
    const validatedUrl = validateEndpointUrl(url);
    let res: Response;
    try {
      res = await fetchImpl(validatedUrl, { method: 'GET', headers, signal });
    } catch (err) {
      throw wrapFetchException(err, config.provider, config.apiKey, signal);
    }

    if (!res.ok) {
      return { res, invalidJson: false };
    }

    try {
      const json: unknown = await res.json();
      return { res, json, invalidJson: false };
    } catch {
      return { res, invalidJson: true };
    }
  };

  switch (config.provider) {
    case 'openrouter': {
      const headers: Record<string, string> = {
        'X-Title': 'Clause IDE'
      };
      if (apiKey) {
        headers.Authorization = `Bearer ${apiKey}`;
      }
      const origin = getLocationOrigin();
      if (origin) {
        headers['HTTP-Referer'] = origin;
      }
      const { res, json, invalidJson } = await getJson(OPENROUTER_MODELS_URL, headers);
      if (!res.ok) throw await buildHttpError(res, config.apiKey);
      if (invalidJson) {
        throw new AiClientError('provider_error', 'Provider returned invalid JSON.', {
          status: res.status,
          retryable: false
        });
      }
      return parseOpenAiCompatibleModels(json);
    }

    case 'openai': {
      const { res, json, invalidJson } = await getJson(OPENAI_MODELS_URL, {
        Authorization: `Bearer ${apiKey}`
      });
      if (!res.ok) throw await buildHttpError(res, config.apiKey);
      if (invalidJson) {
        throw new AiClientError('provider_error', 'Provider returned invalid JSON.', {
          status: res.status,
          retryable: false
        });
      }
      return parseOpenAiCompatibleModels(json).filter(
        (m) => !OPENAI_NON_CHAT_MODEL_RE.test(m.id)
      );
    }

    case 'anthropic': {
      const { res, json, invalidJson } = await getJson(ANTHROPIC_MODELS_URL, {
        'x-api-key': apiKey,
        'anthropic-version': ANTHROPIC_VERSION,
        'anthropic-dangerous-direct-browser-access': 'true'
      });
      if (!res.ok) throw await buildHttpError(res, config.apiKey);
      if (invalidJson) {
        throw new AiClientError('provider_error', 'Provider returned invalid JSON.', {
          status: res.status,
          retryable: false
        });
      }
      if (!json || typeof json !== 'object') return [];
      const data = (json as { data?: unknown }).data;
      if (!Array.isArray(data)) return [];
      const out: AiModelOption[] = [];
      for (const item of data) {
        if (!item || typeof item !== 'object') continue;
        const entry = item as { id?: unknown; display_name?: unknown };
        if (typeof entry.id !== 'string' || !entry.id.trim()) continue;
        const id = entry.id.trim();
        const label =
          typeof entry.display_name === 'string' && entry.display_name.trim()
            ? entry.display_name.trim()
            : id;
        out.push({ id, label });
      }
      return dedupeAndSortModels(out);
    }

    case 'gemini': {
      const { res, json, invalidJson } = await getJson(GEMINI_MODELS_URL, {
        'x-goog-api-key': apiKey
      });
      if (!res.ok) throw await buildHttpError(res, config.apiKey);
      if (invalidJson) {
        throw new AiClientError('provider_error', 'Provider returned invalid JSON.', {
          status: res.status,
          retryable: false
        });
      }
      if (!json || typeof json !== 'object') return [];
      const models = (json as { models?: unknown }).models;
      if (!Array.isArray(models)) return [];
      const out: AiModelOption[] = [];
      for (const item of models) {
        if (!item || typeof item !== 'object') continue;
        const entry = item as {
          name?: unknown;
          displayName?: unknown;
          inputTokenLimit?: unknown;
          supportedGenerationMethods?: unknown;
        };
        if (
          !Array.isArray(entry.supportedGenerationMethods) ||
          !entry.supportedGenerationMethods.includes('generateContent')
        ) {
          continue;
        }
        if (typeof entry.name !== 'string' || !entry.name.trim()) continue;
        const id = entry.name.trim().replace(/^models\//, '');
        if (!id) continue;
        const displayName =
          typeof entry.displayName === 'string' && entry.displayName.trim()
            ? entry.displayName.trim()
            : '';
        if (isExcludedGeminiModel(id, displayName)) continue;
        const label = displayName || id;
        const contextLength = asOptionalNumber(entry.inputTokenLimit);
        out.push(contextLength !== undefined ? { id, label, contextLength } : { id, label });
      }
      return dedupeAndSortModels(out);
    }

    case 'custom': {
      const { openAiModelsUrl, ollamaTagsUrl } = deriveCustomModelsEndpoints(config.customBaseUrl);
      const headers: Record<string, string> = {};
      if (apiKey.length > 0) {
        headers.Authorization = `Bearer ${apiKey}`;
      }

      const primary = await getJson(openAiModelsUrl, headers);
      if (primary.res.ok && !primary.invalidJson) {
        const parsedPrimary = parseOpenAiCompatibleModels(primary.json);
        if (parsedPrimary.length > 0) {
          return parsedPrimary;
        }
        const parsedPrimaryAsTags = parseOllamaTagsModels(primary.json);
        if (parsedPrimaryAsTags.length > 0) {
          return parsedPrimaryAsTags;
        }
      } else if (!primary.res.ok && primary.res.status !== 404) {
        throw await buildHttpError(primary.res, config.apiKey);
      }

      // Fallback to native Ollama GET <origin>/api/tags when /models returns 404, non-JSON, or empty.
      const fallback = await getJson(ollamaTagsUrl, headers);
      if (!fallback.res.ok) {
        throw await buildHttpError(fallback.res, config.apiKey);
      }
      if (fallback.invalidJson) {
        throw new AiClientError('provider_error', 'Provider returned invalid JSON.', {
          status: fallback.res.status,
          retryable: false
        });
      }
      return parseOllamaTagsModels(fallback.json);
    }
  }
}

/**
 * Send a chat completion request directly from the browser to the configured AI provider.
 */
export async function sendChat(
  req: AiChatRequest,
  fetchImpl: typeof fetch = globalThis.fetch
): Promise<AiChatResponse> {
  const { config, signal } = req;
  if (!isAiProviderId(config.provider)) {
    throw new AiClientError('invalid_config', 'Unsupported AI provider.', { retryable: false });
  }

  const preset = AI_PROVIDER_PRESETS[config.provider];
  const model = config.model.trim();
  const apiKey = config.apiKey.trim();

  if (!model) {
    throw new AiClientError('invalid_config', 'Model ID is required.', { retryable: false });
  }
  if (preset.requiresApiKey && !apiKey) {
    throw new AiClientError('invalid_config', `An API key is required for ${preset.label}.`, {
      retryable: false
    });
  }
  if (!Array.isArray(req.messages) || req.messages.length === 0) {
    throw new AiClientError('invalid_config', 'At least one message is required.', {
      retryable: false
    });
  }
  if (typeof fetchImpl !== 'function') {
    throw new AiClientError('cors_or_network', 'fetch is unavailable in this environment.', {
      retryable: false
    });
  }

  const prepared = prepareProviderRequest(req, model, apiKey);

  let res: Response;
  try {
    res = await fetchImpl(prepared.url, {
      method: 'POST',
      headers: prepared.headers,
      body: JSON.stringify(prepared.body),
      signal
    });
  } catch (err) {
    throw wrapFetchException(err, config.provider, config.apiKey, signal);
  }

  if (!res.ok) {
    throw await buildHttpError(res, config.apiKey);
  }

  let json: unknown;
  try {
    json = await res.json();
  } catch (err) {
    throw new AiClientError('provider_error', 'Provider returned invalid JSON.', {
      status: res.status,
      retryable: false,
      cause: err
    });
  }

  return parseProviderResponse(config.provider, model, json, res.status);
}

/**
 * Performs a minimal live probe against the configured AI provider.
 */
export async function testConnection(
  config: AiConfig,
  signal?: AbortSignal,
  fetchImpl: typeof fetch = globalThis.fetch
): Promise<AiChatResponse> {
  return sendChat(
    {
      config,
      system: 'Reply with OK.',
      messages: [{ role: 'user', content: 'ping' }],
      temperature: 0,
      maxTokens: 16,
      signal
    },
    fetchImpl
  );
}
