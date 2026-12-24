import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { decodeShareHash, encodeShareHash, type SharePayload } from '../permalink.js';
import {
  AI_PROVIDER_PRESETS,
  AI_SETTINGS_STORAGE_KEY,
  AiClientError,
  DEFAULT_AI_CONFIG,
  DEFAULT_CUSTOM_BASE_URL,
  forgetAiKey,
  getInMemoryAiKey,
  fetchAvailableModels,
  loadAiConfig,
  redactSecrets,
  saveAiConfig,
  sendChat,
  testConnection,
  validateEndpointUrl,
  type AiConfig
} from './index.js';

const SENTINEL_KEY = 'sk-clause-sentinel-never-leak-9999';

function createMemoryStorage(): Storage {
  const store = new Map<string, string>();
  return {
    get length() {
      return store.size;
    },
    clear() {
      store.clear();
    },
    getItem(key: string) {
      return store.has(key) ? (store.get(key) as string) : null;
    },
    key(index: number) {
      return Array.from(store.keys())[index] ?? null;
    },
    removeItem(key: string) {
      store.delete(key);
    },
    setItem(key: string, value: string) {
      store.set(key, String(value));
    }
  };
}

function makeConfig(overrides: Partial<AiConfig> = {}): AiConfig {
  return {
    ...DEFAULT_AI_CONFIG,
    ...overrides
  };
}

function captureFetch(
  responseFactory: (url: string, init: RequestInit) => Response | Promise<Response>
) {
  const calls: Array<{ url: string; init: RequestInit }> = [];
  const fetchImpl = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    const reqInit = init ?? {};
    calls.push({ url, init: reqInit });
    return responseFactory(url, reqInit);
  }) as unknown as typeof fetch;
  return { calls, fetchImpl };
}

function getHeader(init: RequestInit, name: string): string | undefined {
  const headers = init.headers as Record<string, string> | undefined;
  return headers?.[name];
}

describe('validateEndpointUrl (fail-closed)', () => {
  it('accepts https URLs and strict loopback http URLs', () => {
    expect(validateEndpointUrl('https://openrouter.ai/api/v1/chat/completions')).toBe(
      'https://openrouter.ai/api/v1/chat/completions'
    );
    expect(validateEndpointUrl('https://my-proxy.example.com/v1/chat/completions')).toBe(
      'https://my-proxy.example.com/v1/chat/completions'
    );
    expect(validateEndpointUrl('http://127.0.0.1:11434/v1/chat/completions')).toBe(
      'http://127.0.0.1:11434/v1/chat/completions'
    );
    expect(validateEndpointUrl('http://localhost:11434/v1/chat/completions')).toBe(
      'http://localhost:11434/v1/chat/completions'
    );
    expect(validateEndpointUrl('http://[::1]:11434/v1/chat/completions')).toBe(
      'http://[::1]:11434/v1/chat/completions'
    );
  });

  it('rejects remote http URLs, lookalike loopback hosts, and non-http schemes', () => {
    const blocked = [
      '',
      'not-a-url',
      'http://example.com/v1/chat/completions',
      'http://api.openai.com/v1/chat/completions',
      'http://192.168.1.50:11434/v1/chat/completions',
      'http://127.0.0.2:11434/v1/chat/completions',
      'http://0.0.0.0:11434/v1/chat/completions',
      'http://localhost.evil.com/v1/chat/completions',
      'http://127.0.0.1.nip.io/v1/chat/completions',
      'ftp://example.com/v1/chat/completions',
      'javascript:alert(1)',
      'file:///etc/passwd'
    ];
    for (const url of blocked) {
      expect(() => validateEndpointUrl(url)).toThrow(AiClientError);
      try {
        validateEndpointUrl(url);
      } catch (err) {
        expect(err).toBeInstanceOf(AiClientError);
        expect((err as AiClientError).code).toBe('invalid_config');
        expect((err as AiClientError).retryable).toBe(false);
      }
    }
  });

  it('rejects embedded credentials in URLs', () => {
    const withCreds = [
      'https://user:pass@example.com/v1/chat/completions',
      'https://token@example.com/v1/chat/completions',
      'http://user:pass@127.0.0.1:11434/v1/chat/completions',
      'https://@example.com/v1/chat/completions'
    ];
    for (const url of withCreds) {
      expect(() => validateEndpointUrl(url)).toThrowError(AiClientError);
      try {
        validateEndpointUrl(url);
      } catch (err) {
        expect((err as AiClientError).code).toBe('invalid_config');
        expect((err as AiClientError).message).toMatch(/credentials/i);
      }
    }
  });
});

describe('sendChat & testConnection (all 5 providers)', () => {
  const originalLocation = Object.getOwnPropertyDescriptor(globalThis, 'location');

  afterEach(() => {
    if (originalLocation) {
      Object.defineProperty(globalThis, 'location', originalLocation);
    } else {
      delete (globalThis as { location?: unknown }).location;
    }
  });

  it('OpenRouter: sends exact URL, auth, X-Title, conditional HTTP-Referer, and parses response', async () => {
    Object.defineProperty(globalThis, 'location', {
      value: { origin: 'https://clause.local' },
      configurable: true
    });

    const { calls, fetchImpl } = captureFetch(() =>
      new Response(
        JSON.stringify({
          model: 'anthropic/claude-sonnet-4',
          choices: [{ message: { content: 'Hello from OpenRouter' } }],
          usage: { prompt_tokens: 12, completion_tokens: 5 }
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )
    );

    const res = await sendChat(
      {
        config: makeConfig({
          provider: 'openrouter',
          model: 'anthropic/claude-sonnet-4',
          apiKey: SENTINEL_KEY
        }),
        system: 'You are a Pruv assistant.',
        messages: [{ role: 'user', content: 'Hi' }],
        temperature: 0.2,
        maxTokens: 256
      },
      fetchImpl
    );

    expect(calls).toHaveLength(1);
    const call = calls[0]!;
    expect(call.url).toBe('https://openrouter.ai/api/v1/chat/completions');
    expect(call.init.method).toBe('POST');
    expect(getHeader(call.init, 'Authorization')).toBe(`Bearer ${SENTINEL_KEY}`);
    expect(getHeader(call.init, 'Content-Type')).toBe('application/json');
    expect(getHeader(call.init, 'X-Title')).toBe('Clause IDE');
    expect(getHeader(call.init, 'HTTP-Referer')).toBe('https://clause.local');

    const body = JSON.parse(String(call.init.body)) as Record<string, unknown>;
    expect(body).toEqual({
      model: 'anthropic/claude-sonnet-4',
      messages: [
        { role: 'system', content: 'You are a Pruv assistant.' },
        { role: 'user', content: 'Hi' }
      ],
      temperature: 0.2,
      max_tokens: 256
    });

    expect(res).toEqual({
      text: 'Hello from OpenRouter',
      model: 'anthropic/claude-sonnet-4',
      provider: 'openrouter',
      usage: { inputTokens: 12, outputTokens: 5 }
    });
  });

  it('OpenAI: sends exact URL, Bearer auth, payload, and parses response', async () => {
    const { calls, fetchImpl } = captureFetch(() =>
      new Response(
        JSON.stringify({
          model: 'gpt-4o-2024-08-06',
          choices: [{ message: { content: 'Hello from OpenAI' } }],
          usage: { prompt_tokens: 20, completion_tokens: 8 }
        }),
        { status: 200 }
      )
    );

    const res = await sendChat(
      {
        config: makeConfig({ provider: 'openai', model: 'gpt-4o', apiKey: SENTINEL_KEY }),
        system: 'Be concise.',
        messages: [
          { role: 'user', content: 'Explain u64.' },
          { role: 'assistant', content: 'Unsigned 64-bit integer.' },
          { role: 'user', content: 'Max value?' }
        ]
      },
      fetchImpl
    );

    const call = calls[0]!;
    expect(call.url).toBe('https://api.openai.com/v1/chat/completions');
    expect(getHeader(call.init, 'Authorization')).toBe(`Bearer ${SENTINEL_KEY}`);
    expect(getHeader(call.init, 'X-Title')).toBeUndefined();

    const body = JSON.parse(String(call.init.body)) as Record<string, unknown>;
    expect(body).toEqual({
      model: 'gpt-4o',
      messages: [
        { role: 'system', content: 'Be concise.' },
        { role: 'user', content: 'Explain u64.' },
        { role: 'assistant', content: 'Unsigned 64-bit integer.' },
        { role: 'user', content: 'Max value?' }
      ]
    });

    expect(res).toEqual({
      text: 'Hello from OpenAI',
      model: 'gpt-4o-2024-08-06',
      provider: 'openai',
      usage: { inputTokens: 20, outputTokens: 8 }
    });
  });

  it('Anthropic: sends required direct-browser header, top-level system, default max_tokens=4096, and joins text blocks', async () => {
    const { calls, fetchImpl } = captureFetch(() =>
      new Response(
        JSON.stringify({
          model: 'claude-sonnet-4-20250514',
          content: [
            { type: 'thinking', thinking: 'internal' },
            { type: 'text', text: 'Part 1 ' },
            { type: 'text', text: 'Part 2' }
          ],
          usage: { input_tokens: 30, output_tokens: 14 }
        }),
        { status: 200 }
      )
    );

    const res = await sendChat(
      {
        config: makeConfig({
          provider: 'anthropic',
          model: 'claude-sonnet-4-20250514',
          apiKey: SENTINEL_KEY
        }),
        system: 'Pruv expert.',
        messages: [{ role: 'user', content: 'Draft a vault.' }]
      },
      fetchImpl
    );

    const call = calls[0]!;
    expect(call.url).toBe('https://api.anthropic.com/v1/messages');
    expect(getHeader(call.init, 'x-api-key')).toBe(SENTINEL_KEY);
    expect(getHeader(call.init, 'anthropic-version')).toBe('2023-06-01');
    expect(getHeader(call.init, 'anthropic-dangerous-direct-browser-access')).toBe('true');
    expect(getHeader(call.init, 'Authorization')).toBeUndefined();

    const body = JSON.parse(String(call.init.body)) as Record<string, unknown>;
    expect(body).toEqual({
      model: 'claude-sonnet-4-20250514',
      max_tokens: 4096,
      system: 'Pruv expert.',
      messages: [{ role: 'user', content: 'Draft a vault.' }]
    });

    expect(res).toEqual({
      text: 'Part 1 Part 2',
      model: 'claude-sonnet-4-20250514',
      provider: 'anthropic',
      usage: { inputTokens: 30, outputTokens: 14 }
    });
  });

  it('Gemini: sends x-goog-api-key header (NEVER in query string), maps assistant->model, and parses candidates', async () => {
    const { calls, fetchImpl } = captureFetch(() =>
      new Response(
        JSON.stringify({
          modelVersion: 'gemini-2.5-flash',
          candidates: [
            {
              content: {
                parts: [{ text: 'Hello ' }, { text: 'Gemini' }]
              }
            }
          ],
          usageMetadata: { promptTokenCount: 15, candidatesTokenCount: 6 }
        }),
        { status: 200 }
      )
    );

    const res = await sendChat(
      {
        config: makeConfig({
          provider: 'gemini',
          model: 'gemini-2.5-flash',
          apiKey: SENTINEL_KEY
        }),
        system: 'System rules.',
        messages: [
          { role: 'user', content: 'First' },
          { role: 'assistant', content: 'Reply' },
          { role: 'user', content: 'Second' }
        ],
        temperature: 0.4,
        maxTokens: 100
      },
      fetchImpl
    );

    const call = calls[0]!;
    expect(call.url).toBe(
      'https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent'
    );
    expect(call.url).not.toContain('?');
    expect(call.url).not.toContain(SENTINEL_KEY);
    expect(getHeader(call.init, 'x-goog-api-key')).toBe(SENTINEL_KEY);
    expect(getHeader(call.init, 'Authorization')).toBeUndefined();

    const body = JSON.parse(String(call.init.body)) as Record<string, unknown>;
    expect(body).toEqual({
      systemInstruction: { parts: [{ text: 'System rules.' }] },
      contents: [
        { role: 'user', parts: [{ text: 'First' }] },
        { role: 'model', parts: [{ text: 'Reply' }] },
        { role: 'user', parts: [{ text: 'Second' }] }
      ],
      generationConfig: { temperature: 0.4, maxOutputTokens: 100 }
    });

    expect(res).toEqual({
      text: 'Hello Gemini',
      model: 'gemini-2.5-flash',
      provider: 'gemini',
      usage: { inputTokens: 15, outputTokens: 6 }
    });
  });

  it('Custom / Local (Ollama): omits Authorization header when apiKey is empty and allows loopback http', async () => {
    const { calls, fetchImpl } = captureFetch(() =>
      new Response(
        JSON.stringify({
          model: 'qwen2.5-coder:14b',
          choices: [{ message: { content: 'Local OK' } }]
        }),
        { status: 200 }
      )
    );

    const res = await sendChat(
      {
        config: makeConfig({
          provider: 'custom',
          model: 'qwen2.5-coder:14b',
          apiKey: '',
          customBaseUrl: DEFAULT_CUSTOM_BASE_URL
        }),
        system: 'Local assistant.',
        messages: [{ role: 'user', content: 'ping' }]
      },
      fetchImpl
    );

    const call = calls[0]!;
    expect(call.url).toBe('http://127.0.0.1:11434/v1/chat/completions');
    expect(getHeader(call.init, 'Authorization')).toBeUndefined();
    expect('Authorization' in (call.init.headers as Record<string, string>)).toBe(false);
    expect(res.text).toBe('Local OK');
    expect(res.provider).toBe('custom');
  });

  it('Custom / Local: rejects remote http URL before calling fetch', async () => {
    const { calls, fetchImpl } = captureFetch(() => new Response('{}', { status: 200 }));
    await expect(
      sendChat(
        {
          config: makeConfig({
            provider: 'custom',
            model: 'llama3',
            apiKey: SENTINEL_KEY,
            customBaseUrl: 'http://remote.example.com:11434/v1/chat/completions'
          }),
          system: 'sys',
          messages: [{ role: 'user', content: 'hi' }]
        },
        fetchImpl
      )
    ).rejects.toMatchObject({ code: 'invalid_config', retryable: false });
    expect(calls).toHaveLength(0);
  });

  it('testConnection forwards AbortSignal and returns parsed response', async () => {
    const controller = new AbortController();
    const { calls, fetchImpl } = captureFetch(() =>
      new Response(
        JSON.stringify({
          model: 'gpt-4o',
          choices: [{ message: { content: 'OK' } }]
        }),
        { status: 200 }
      )
    );

    const res = await testConnection(
      makeConfig({ provider: 'openai', model: 'gpt-4o', apiKey: SENTINEL_KEY }),
      controller.signal,
      fetchImpl
    );
    expect(calls[0]?.init.signal).toBe(controller.signal);
    expect(res.text).toBe('OK');
  });

  it('validates provider preset metadata', () => {
    expect(AI_PROVIDER_PRESETS.custom.requiresApiKey).toBe(false);
    expect(AI_PROVIDER_PRESETS.openrouter.requiresApiKey).toBe(true);
    expect(AI_PROVIDER_PRESETS.openai.requiresApiKey).toBe(true);
    expect(AI_PROVIDER_PRESETS.anthropic.requiresApiKey).toBe(true);
    expect(AI_PROVIDER_PRESETS.gemini.requiresApiKey).toBe(true);
    expect(AI_PROVIDER_PRESETS.gemini.defaultModel).toBe('gemini-flash-latest');
    expect(AI_PROVIDER_PRESETS.gemini.modelPlaceholder).toContain('gemini-flash-latest');
    for (const preset of Object.values(AI_PROVIDER_PRESETS)) {
      if (preset.id !== 'gemini') {
        expect(preset.defaultModel).toBe('');
      }
      expect(preset.exampleModels).toEqual([]);
    }
  });
});

describe('fetchAvailableModels (all 5 providers)', () => {
  const originalLocation = Object.getOwnPropertyDescriptor(globalThis, 'location');

  afterEach(() => {
    if (originalLocation) {
      Object.defineProperty(globalThis, 'location', originalLocation);
    } else {
      delete (globalThis as { location?: unknown }).location;
    }
  });

  it('OpenRouter: fetches /api/v1/models with optional Bearer auth, X-Title, HTTP-Referer, dedupes & sorts', async () => {
    Object.defineProperty(globalThis, 'location', {
      value: { origin: 'https://clause.local' },
      configurable: true
    });

    const { calls, fetchImpl } = captureFetch(() =>
      new Response(
        JSON.stringify({
          data: [
            { id: 'openai/gpt-4o', name: 'GPT-4o', context_length: 128000 },
            { id: 'anthropic/claude-sonnet-4', name: 'Claude Sonnet 4', context_length: 200000 },
            { id: 'openai/gpt-4o', name: 'Duplicate GPT-4o', context_length: 64000 },
            { id: 'google/gemini-2.5-flash' }
          ]
        }),
        { status: 200 }
      )
    );

    const models = await fetchAvailableModels(
      makeConfig({ provider: 'openrouter', apiKey: SENTINEL_KEY }),
      undefined,
      fetchImpl
    );

    expect(calls).toHaveLength(1);
    const call = calls[0]!;
    expect(call.url).toBe('https://openrouter.ai/api/v1/models');
    expect(call.init.method).toBe('GET');
    expect(getHeader(call.init, 'Authorization')).toBe(`Bearer ${SENTINEL_KEY}`);
    expect(getHeader(call.init, 'X-Title')).toBe('Clause IDE');
    expect(getHeader(call.init, 'HTTP-Referer')).toBe('https://clause.local');

    expect(models).toEqual([
      { id: 'anthropic/claude-sonnet-4', label: 'Claude Sonnet 4', contextLength: 200000 },
      { id: 'google/gemini-2.5-flash', label: 'google/gemini-2.5-flash' },
      { id: 'openai/gpt-4o', label: 'GPT-4o', contextLength: 128000 }
    ]);

    // Also omits Authorization when apiKey is empty
    const noKey = captureFetch(() => new Response(JSON.stringify({ data: [] }), { status: 200 }));
    await fetchAvailableModels(makeConfig({ provider: 'openrouter', apiKey: '' }), undefined, noKey.fetchImpl);
    expect(getHeader(noKey.calls[0]!.init, 'Authorization')).toBeUndefined();
    expect(getHeader(noKey.calls[0]!.init, 'X-Title')).toBe('Clause IDE');
  });

  it('OpenAI: sends Bearer auth and filters out non-chat/non-text models while keeping chat/reasoning', async () => {
    const { calls, fetchImpl } = captureFetch(() =>
      new Response(
        JSON.stringify({
          data: [
            { id: 'gpt-4o' },
            { id: 'o3-mini' },
            { id: 'o1-preview' },
            { id: 'o4-mini' },
            { id: 'chatgpt-4o-latest' },
            { id: 'text-embedding-3-large' },
            { id: 'whisper-1' },
            { id: 'tts-1-hd' },
            { id: 'dall-e-3' },
            { id: 'omni-moderation-latest' },
            { id: 'gpt-4o-transcribe' },
            { id: 'gpt-4o-realtime-preview' },
            { id: 'sora-1' },
            { id: 'babbage-002' },
            { id: 'davinci-002' }
          ]
        }),
        { status: 200 }
      )
    );

    const models = await fetchAvailableModels(
      makeConfig({ provider: 'openai', apiKey: SENTINEL_KEY }),
      undefined,
      fetchImpl
    );

    expect(calls[0]!.url).toBe('https://api.openai.com/v1/models');
    expect(calls[0]!.init.method).toBe('GET');
    expect(getHeader(calls[0]!.init, 'Authorization')).toBe(`Bearer ${SENTINEL_KEY}`);

    expect(models.map((m) => m.id)).toEqual([
      'chatgpt-4o-latest',
      'gpt-4o',
      'o1-preview',
      'o3-mini',
      'o4-mini'
    ]);
  });

  it('Anthropic: sends required direct-browser header and parses id/display_name', async () => {
    const { calls, fetchImpl } = captureFetch(() =>
      new Response(
        JSON.stringify({
          data: [
            { id: 'claude-sonnet-4-20250514', display_name: 'Claude Sonnet 4' },
            { id: 'claude-3-5-haiku-20241022', display_name: 'Claude 3.5 Haiku' }
          ]
        }),
        { status: 200 }
      )
    );

    const models = await fetchAvailableModels(
      makeConfig({ provider: 'anthropic', apiKey: SENTINEL_KEY }),
      undefined,
      fetchImpl
    );

    const call = calls[0]!;
    expect(call.url).toBe('https://api.anthropic.com/v1/models?limit=100');
    expect(call.init.method).toBe('GET');
    expect(getHeader(call.init, 'x-api-key')).toBe(SENTINEL_KEY);
    expect(getHeader(call.init, 'anthropic-version')).toBe('2023-06-01');
    expect(getHeader(call.init, 'anthropic-dangerous-direct-browser-access')).toBe('true');

    expect(models).toEqual([
      { id: 'claude-3-5-haiku-20241022', label: 'Claude 3.5 Haiku' },
      { id: 'claude-sonnet-4-20250514', label: 'Claude Sonnet 4' }
    ]);
  });

  it('Gemini: sends x-goog-api-key header (NEVER in URL), filters to generateContent, strips models/ prefix, and excludes non-coding models', async () => {
    const { calls, fetchImpl } = captureFetch(() =>
      new Response(
        JSON.stringify({
          models: [
            {
              name: 'models/gemini-2.5-pro',
              displayName: 'Gemini 2.5 Pro',
              inputTokenLimit: 1048576,
              supportedGenerationMethods: ['generateContent', 'countTokens']
            },
            {
              name: 'models/gemini-flash-latest',
              displayName: 'Gemini Flash Latest',
              inputTokenLimit: 1048576,
              supportedGenerationMethods: ['generateContent']
            },
            {
              name: 'models/nano-banana-pro-preview',
              displayName: 'Nano Banana Pro',
              supportedGenerationMethods: ['generateContent']
            },
            {
              name: 'models/gemini-2.5-flash-preview-tts',
              displayName: 'Gemini 2.5 Flash TTS',
              supportedGenerationMethods: ['generateContent']
            },
            {
              name: 'models/tts-experimental',
              displayName: 'TTS Experimental',
              supportedGenerationMethods: ['generateContent']
            },
            {
              name: 'models/gemini-2.5-flash-image-preview',
              displayName: 'Gemini 2.5 Flash Image',
              supportedGenerationMethods: ['generateContent']
            },
            {
              name: 'models/lyria-realtime-exp',
              displayName: 'Lyria Realtime',
              supportedGenerationMethods: ['generateContent']
            },
            {
              name: 'models/gemini-robotics-er-1.5-preview',
              displayName: 'Gemini Robotics ER 1.5',
              supportedGenerationMethods: ['generateContent']
            },
            {
              name: 'models/deep-research-pro-preview-12-2025',
              displayName: 'Deep Research Pro',
              supportedGenerationMethods: ['generateContent']
            },
            {
              name: 'models/gemini-2.5-computer-use-preview',
              displayName: 'Gemini Computer Use',
              supportedGenerationMethods: ['generateContent']
            },
            {
              name: 'models/gemini-2.5-flash-native-audio',
              displayName: 'Gemini Native Audio',
              supportedGenerationMethods: ['generateContent']
            },
            {
              name: 'models/gemini-custom-preview',
              displayName: 'Experimental Image Generator',
              supportedGenerationMethods: ['generateContent']
            },
            {
              name: 'models/veo-2.0-generate-001',
              displayName: 'Veo 2.0',
              supportedGenerationMethods: ['generateContent']
            },
            {
              name: 'models/aqa',
              displayName: 'Attributed Question Answering',
              supportedGenerationMethods: ['generateContent']
            },
            {
              name: 'models/text-embedding-004',
              displayName: 'Text Embedding 004',
              supportedGenerationMethods: ['embedContent']
            },
            {
              name: 'models/imagen-3.0-generate-002',
              displayName: 'Imagen 3',
              supportedGenerationMethods: ['predict']
            }
          ]
        }),
        { status: 200 }
      )
    );

    const models = await fetchAvailableModels(
      makeConfig({ provider: 'gemini', apiKey: SENTINEL_KEY }),
      undefined,
      fetchImpl
    );

    const call = calls[0]!;
    expect(call.url).toBe('https://generativelanguage.googleapis.com/v1beta/models?pageSize=100');
    expect(call.url).not.toContain(SENTINEL_KEY);
    expect(call.url).not.toContain('key=');
    expect(getHeader(call.init, 'x-goog-api-key')).toBe(SENTINEL_KEY);

    expect(models).toEqual([
      { id: 'gemini-2.5-pro', label: 'Gemini 2.5 Pro', contextLength: 1048576 },
      { id: 'gemini-flash-latest', label: 'Gemini Flash Latest', contextLength: 1048576 }
    ]);
  });

  it('Custom / Local Ollama: derives /v1/models from /v1/chat/completions and /v1, omitting empty Authorization', async () => {
    const first = captureFetch(() =>
      new Response(JSON.stringify({ data: [{ id: 'qwen2.5-coder:14b' }] }), { status: 200 })
    );
    const models1 = await fetchAvailableModels(
      makeConfig({
        provider: 'custom',
        apiKey: '',
        customBaseUrl: 'http://127.0.0.1:11434/v1/chat/completions'
      }),
      undefined,
      first.fetchImpl
    );
    expect(first.calls).toHaveLength(1);
    expect(first.calls[0]!.url).toBe('http://127.0.0.1:11434/v1/models');
    expect(getHeader(first.calls[0]!.init, 'Authorization')).toBeUndefined();
    expect(models1).toEqual([{ id: 'qwen2.5-coder:14b', label: 'qwen2.5-coder:14b' }]);

    const second = captureFetch(() =>
      new Response(JSON.stringify({ data: [{ id: 'llama3.1:8b' }] }), { status: 200 })
    );
    const models2 = await fetchAvailableModels(
      makeConfig({
        provider: 'custom',
        apiKey: '',
        customBaseUrl: 'http://127.0.0.1:11434/v1'
      }),
      undefined,
      second.fetchImpl
    );
    expect(second.calls[0]!.url).toBe('http://127.0.0.1:11434/v1/models');
    expect(models2).toEqual([{ id: 'llama3.1:8b', label: 'llama3.1:8b' }]);
  });

  it('Custom / Local Ollama: falls back to /api/tags on 404, non-JSON, or empty /v1/models', async () => {
    for (const primaryFactory of [
      () => new Response('Not Found', { status: 404 }),
      () => new Response('<html>not json</html>', { status: 200 }),
      () => new Response(JSON.stringify({ data: [] }), { status: 200 })
    ]) {
      const { calls, fetchImpl } = captureFetch((url) => {
        if (url.endsWith('/v1/models')) return primaryFactory();
        return new Response(
          JSON.stringify({
            models: [{ name: 'deepseek-r1:14b' }, { name: 'qwen2.5-coder:7b' }]
          }),
          { status: 200 }
        );
      });

      const models = await fetchAvailableModels(
        makeConfig({
          provider: 'custom',
          apiKey: '',
          customBaseUrl: DEFAULT_CUSTOM_BASE_URL
        }),
        undefined,
        fetchImpl
      );

      expect(calls.map((c) => c.url)).toEqual([
        'http://127.0.0.1:11434/v1/models',
        'http://127.0.0.1:11434/api/tags'
      ]);
      expect(models).toEqual([
        { id: 'deepseek-r1:14b', label: 'deepseek-r1:14b' },
        { id: 'qwen2.5-coder:7b', label: 'qwen2.5-coder:7b' }
      ]);
    }
  });

  it('Custom / Local Ollama: rejects remote http URL and does not mask 401 with /api/tags fallback', async () => {
    const remote = captureFetch(() => new Response('{}', { status: 200 }));
    await expect(
      fetchAvailableModels(
        makeConfig({
          provider: 'custom',
          customBaseUrl: 'http://remote.example.com:11434/v1/chat/completions'
        }),
        undefined,
        remote.fetchImpl
      )
    ).rejects.toMatchObject({ code: 'invalid_config', retryable: false });
    expect(remote.calls).toHaveLength(0);

    const authFail = captureFetch(() =>
      new Response(JSON.stringify({ error: `bad key ${SENTINEL_KEY}` }), { status: 401 })
    );
    await expect(
      fetchAvailableModels(
        makeConfig({
          provider: 'custom',
          apiKey: SENTINEL_KEY,
          customBaseUrl: DEFAULT_CUSTOM_BASE_URL
        }),
        undefined,
        authFail.fetchImpl
      )
    ).rejects.toSatisfy((err: unknown) => {
      if (!(err instanceof AiClientError)) return false;
      expect(err.code).toBe('auth');
      expect(err.message).not.toContain(SENTINEL_KEY);
      expect(err.message).toContain('[REDACTED]');
      return true;
    });
    expect(authFail.calls).toHaveLength(1);
  });

  it('classifies missing key, 401, 429, AbortError, and CORS TypeError with secret redaction', async () => {
    await expect(
      fetchAvailableModels(makeConfig({ provider: 'openai', apiKey: '' }), undefined, vi.fn())
    ).rejects.toMatchObject({ code: 'invalid_config', retryable: false });

    const rate = captureFetch(() =>
      new Response(JSON.stringify({ error: `limit for ${SENTINEL_KEY}` }), { status: 429 })
    );
    await expect(
      fetchAvailableModels(makeConfig({ provider: 'openai', apiKey: SENTINEL_KEY }), undefined, rate.fetchImpl)
    ).rejects.toSatisfy((err: unknown) => {
      return (
        err instanceof AiClientError &&
        err.code === 'rate_limit' &&
        err.retryable === true &&
        !err.message.includes(SENTINEL_KEY)
      );
    });

    const abort = captureFetch(() => {
      const e = new Error('aborted');
      e.name = 'AbortError';
      throw e;
    });
    await expect(
      fetchAvailableModels(makeConfig({ provider: 'anthropic', apiKey: SENTINEL_KEY }), undefined, abort.fetchImpl)
    ).rejects.toMatchObject({ code: 'aborted', retryable: false });

    const net = captureFetch(() => {
      throw new TypeError(`CORS error ${SENTINEL_KEY}`);
    });
    await expect(
      fetchAvailableModels(makeConfig({ provider: 'gemini', apiKey: SENTINEL_KEY }), undefined, net.fetchImpl)
    ).rejects.toSatisfy((err: unknown) => {
      return (
        err instanceof AiClientError &&
        err.code === 'cors_or_network' &&
        err.retryable === true &&
        !err.message.includes(SENTINEL_KEY)
      );
    });
  });
});

describe('error classification & secret redaction', () => {
  it('redacts raw, trimmed, and URI-encoded secrets safely', () => {
    const specialKey = 'sk+test/key=abc$123';
    const encoded = encodeURIComponent(specialKey);
    const input = `raw=${specialKey} enc=${encoded} trimmed=${specialKey}`;
    const out = redactSecrets(input, `  ${specialKey}  `);
    expect(out).not.toContain(specialKey);
    expect(out).not.toContain(encoded);
    expect(out).toBe('raw=[REDACTED] enc=[REDACTED] trimmed=[REDACTED]');
    expect(redactSecrets('unchanged', '')).toBe('unchanged');
  });

  it('classifies 401/403 as auth and redacts echoed sentinel API key', async () => {
    const { fetchImpl } = captureFetch(() =>
      new Response(
        JSON.stringify({ error: { message: `Incorrect API key provided: ${SENTINEL_KEY}` } }),
        { status: 401 }
      )
    );
    await expect(
      sendChat(
        {
          config: makeConfig({ provider: 'openai', model: 'gpt-4o', apiKey: SENTINEL_KEY }),
          system: 'sys',
          messages: [{ role: 'user', content: 'hi' }]
        },
        fetchImpl
      )
    ).rejects.toSatisfy((err: unknown) => {
      if (!(err instanceof AiClientError)) return false;
      expect(err.code).toBe('auth');
      expect(err.status).toBe(401);
      expect(err.retryable).toBe(false);
      expect(err.message).not.toContain(SENTINEL_KEY);
      expect(err.message).toContain('[REDACTED]');
      return true;
    });
  });

  it('classifies 429 as retryable rate_limit and redacts secrets', async () => {
    const { fetchImpl } = captureFetch(() =>
      new Response(JSON.stringify({ error: `Rate limit hit for ${SENTINEL_KEY}` }), { status: 429 })
    );
    await expect(
      sendChat(
        {
          config: makeConfig({ provider: 'openrouter', model: 'anthropic/claude-sonnet-4', apiKey: SENTINEL_KEY }),
          system: 'sys',
          messages: [{ role: 'user', content: 'hi' }]
        },
        fetchImpl
      )
    ).rejects.toSatisfy((err: unknown) => {
      if (!(err instanceof AiClientError)) return false;
      expect(err.code).toBe('rate_limit');
      expect(err.status).toBe(429);
      expect(err.retryable).toBe(true);
      expect(err.message).not.toContain(SENTINEL_KEY);
      return true;
    });
  });

  it('classifies AbortError as aborted', async () => {
    const { fetchImpl } = captureFetch(() => {
      const abortErr = new Error('The operation was aborted.');
      abortErr.name = 'AbortError';
      throw abortErr;
    });
    await expect(
      sendChat(
        {
          config: makeConfig({ provider: 'openai', model: 'gpt-4o', apiKey: SENTINEL_KEY }),
          system: 'sys',
          messages: [{ role: 'user', content: 'hi' }]
        },
        fetchImpl
      )
    ).rejects.toMatchObject({ code: 'aborted', retryable: false });
  });

  it('classifies CORS TypeError as cors_or_network and hints OLLAMA_ORIGINS without wildcard for custom', async () => {
    const { fetchImpl } = captureFetch(() => {
      throw new TypeError(`Failed to fetch with key ${SENTINEL_KEY}`);
    });
    await expect(
      sendChat(
        {
          config: makeConfig({
            provider: 'custom',
            model: 'qwen2.5-coder:14b',
            apiKey: SENTINEL_KEY,
            customBaseUrl: DEFAULT_CUSTOM_BASE_URL
          }),
          system: 'sys',
          messages: [{ role: 'user', content: 'hi' }]
        },
        fetchImpl
      )
    ).rejects.toSatisfy((err: unknown) => {
      if (!(err instanceof AiClientError)) return false;
      expect(err.code).toBe('cors_or_network');
      expect(err.retryable).toBe(true);
      expect(err.message).toContain('OLLAMA_ORIGINS');
      expect(err.message).not.toContain('*');
      expect(err.message).not.toContain(SENTINEL_KEY);
      return true;
    });
  });

  it('classifies empty/missing assistant response as empty_response', async () => {
    const { fetchImpl } = captureFetch(() =>
      new Response(JSON.stringify({ choices: [{ message: { content: '   ' } }] }), { status: 200 })
    );
    await expect(
      sendChat(
        {
          config: makeConfig({ provider: 'openai', model: 'gpt-4o', apiKey: SENTINEL_KEY }),
          system: 'sys',
          messages: [{ role: 'user', content: 'hi' }]
        },
        fetchImpl
      )
    ).rejects.toMatchObject({ code: 'empty_response', retryable: false });
  });
});

describe('storage hygiene (clause.ai.settings.v1)', () => {
  const originalLocalStorage = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  let mockStorage: Storage;

  beforeEach(() => {
    mockStorage = createMemoryStorage();
    Object.defineProperty(globalThis, 'localStorage', {
      value: mockStorage,
      configurable: true
    });
    forgetAiKey();
    mockStorage.clear();
  });

  afterEach(() => {
    forgetAiKey();
    if (originalLocalStorage) {
      Object.defineProperty(globalThis, 'localStorage', originalLocalStorage);
    } else {
      delete (globalThis as { localStorage?: unknown }).localStorage;
    }
  });

  it('uses isolated default config and clamps maxRetries to 0..2', () => {
    expect(DEFAULT_AI_CONFIG.provider).toBe('openrouter');
    expect(DEFAULT_AI_CONFIG.rememberKey).toBe(false);
    expect(DEFAULT_AI_CONFIG.autoRepair).toBe(true);
    expect(DEFAULT_AI_CONFIG.maxRetries).toBe(2);
    expect(DEFAULT_AI_CONFIG.customBaseUrl).toBe('http://127.0.0.1:11434/v1/chat/completions');
    expect(DEFAULT_AI_CONFIG.apiKey).toBe('');

    expect(saveAiConfig(makeConfig({ maxRetries: 99 })).maxRetries).toBe(2);
    expect(saveAiConfig(makeConfig({ maxRetries: -3 })).maxRetries).toBe(0);
    expect(saveAiConfig(makeConfig({ maxRetries: 1.9 })).maxRetries).toBe(1);
    expect(saveAiConfig(makeConfig({ maxRetries: Number.NaN })).maxRetries).toBe(2);
  });

  it('keeps API key memory-only by default (rememberKey: false never writes key to localStorage)', () => {
    saveAiConfig(makeConfig({ apiKey: SENTINEL_KEY, rememberKey: false }));
    expect(getInMemoryAiKey()).toBe(SENTINEL_KEY);

    const raw = mockStorage.getItem(AI_SETTINGS_STORAGE_KEY);
    expect(raw).not.toBeNull();
    expect(raw).not.toContain(SENTINEL_KEY);
    const parsed = JSON.parse(raw!) as Record<string, unknown>;
    expect('apiKey' in parsed).toBe(false);
    expect(parsed.rememberKey).toBe(false);
  });

  it('persists key only under clause.ai.settings.v1 when rememberKey=true, and wipes immediately on false or forgetAiKey()', () => {
    saveAiConfig(makeConfig({ apiKey: SENTINEL_KEY, rememberKey: true }));
    expect(mockStorage.length).toBe(1);
    const stored = mockStorage.getItem(AI_SETTINGS_STORAGE_KEY);
    expect(stored).toContain(SENTINEL_KEY);
    expect(loadAiConfig().apiKey).toBe(SENTINEL_KEY);

    // Toggling rememberKey back to false immediately strips the persisted key
    saveAiConfig(makeConfig({ apiKey: SENTINEL_KEY, rememberKey: false }));
    const afterToggle = mockStorage.getItem(AI_SETTINGS_STORAGE_KEY);
    expect(afterToggle).not.toContain(SENTINEL_KEY);
    expect('apiKey' in (JSON.parse(afterToggle!) as Record<string, unknown>)).toBe(false);
    expect(getInMemoryAiKey()).toBe(SENTINEL_KEY);

    // Re-persist then forgetAiKey clears both memory and localStorage
    saveAiConfig(makeConfig({ apiKey: SENTINEL_KEY, rememberKey: true }));
    forgetAiKey();
    expect(getInMemoryAiKey()).toBe('');
    const afterForget = mockStorage.getItem(AI_SETTINGS_STORAGE_KEY);
    expect(afterForget).not.toContain(SENTINEL_KEY);
    expect(loadAiConfig().apiKey).toBe('');
    expect(loadAiConfig().rememberKey).toBe(false);
  });

  it('gracefully handles throwing or unavailable localStorage', () => {
    Object.defineProperty(globalThis, 'localStorage', {
      get() {
        throw new Error('SecurityError: storage disabled');
      },
      configurable: true
    });

    expect(() => saveAiConfig(makeConfig({ apiKey: SENTINEL_KEY, rememberKey: true }))).not.toThrow();
    expect(loadAiConfig().apiKey).toBe(SENTINEL_KEY);
    expect(() => forgetAiKey()).not.toThrow();
    expect(getInMemoryAiKey()).toBe('');
  });
});

describe('snapshot secret-isolation regression test', () => {
  const originalLocalStorage = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  const originalCompressionStream = Object.getOwnPropertyDescriptor(globalThis, 'CompressionStream');
  const originalDecompressionStream = Object.getOwnPropertyDescriptor(globalThis, 'DecompressionStream');

  afterEach(() => {
    forgetAiKey();
    if (originalLocalStorage) {
      Object.defineProperty(globalThis, 'localStorage', originalLocalStorage);
    } else {
      delete (globalThis as { localStorage?: unknown }).localStorage;
    }
    if (originalCompressionStream) {
      Object.defineProperty(globalThis, 'CompressionStream', originalCompressionStream);
    } else {
      delete (globalThis as { CompressionStream?: unknown }).CompressionStream;
    }
    if (originalDecompressionStream) {
      Object.defineProperty(globalThis, 'DecompressionStream', originalDecompressionStream);
    } else {
      delete (globalThis as { DecompressionStream?: unknown }).DecompressionStream;
    }
  });

  it('never leaks sentinel API key or storage key into #s=z.… or #s=r.… snapshots', async () => {
    const mockStorage = createMemoryStorage();
    Object.defineProperty(globalThis, 'localStorage', {
      value: mockStorage,
      configurable: true
    });

    saveAiConfig(
      makeConfig({
        provider: 'openrouter',
        apiKey: SENTINEL_KEY,
        rememberKey: true
      })
    );
    expect(getInMemoryAiKey()).toBe(SENTINEL_KEY);
    expect(mockStorage.getItem(AI_SETTINGS_STORAGE_KEY)).toContain(SENTINEL_KEY);

    const payload: SharePayload = {
      v: 1,
      preset: 'budget',
      source: 'contract SpendingBudget { state remaining: u64 = 100; }',
      params: { budget: '1000000', recover_at: '450000' }
    };

    // 1. Compressed #s=z.… snapshot format
    const zHash = await encodeShareHash(payload);
    expect(zHash.startsWith('#s=z.')).toBe(true);
    expect(zHash).not.toContain(SENTINEL_KEY);
    expect(zHash).not.toContain(AI_SETTINGS_STORAGE_KEY);
    const zDecoded = await decodeShareHash(zHash);
    expect(JSON.stringify(zDecoded)).not.toContain(SENTINEL_KEY);
    expect(JSON.stringify(zDecoded)).not.toContain(AI_SETTINGS_STORAGE_KEY);

    // 2. Raw fallback #s=r.… snapshot format
    Object.defineProperty(globalThis, 'CompressionStream', {
      value: undefined,
      configurable: true
    });
    const rHash = await encodeShareHash(payload);
    expect(rHash.startsWith('#s=r.')).toBe(true);
    expect(rHash).not.toContain(SENTINEL_KEY);
    expect(rHash).not.toContain(AI_SETTINGS_STORAGE_KEY);
    const rDecoded = await decodeShareHash(rHash);
    expect(JSON.stringify(rDecoded)).not.toContain(SENTINEL_KEY);
    expect(JSON.stringify(rDecoded)).not.toContain(AI_SETTINGS_STORAGE_KEY);
  });
});
