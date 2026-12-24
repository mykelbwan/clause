export type AiProviderId = 'openrouter' | 'openai' | 'anthropic' | 'gemini' | 'custom';

export interface AiConfig {
  provider: AiProviderId;
  model: string;
  apiKey: string;
  customBaseUrl: string;
  rememberKey: boolean;
  autoRepair: boolean;
  maxRetries: number;
}

export interface AiMessage {
  role: 'user' | 'assistant';
  content: string;
}

export interface AiChatRequest {
  config: AiConfig;
  system: string;
  messages: AiMessage[];
  temperature?: number;
  maxTokens?: number;
  signal?: AbortSignal;
}

export interface AiChatResponse {
  text: string;
  model: string;
  provider: AiProviderId;
  usage?: {
    inputTokens?: number;
    outputTokens?: number;
  };
}

export type AiErrorCode =
  | 'invalid_config'
  | 'auth'
  | 'rate_limit'
  | 'cors_or_network'
  | 'aborted'
  | 'provider_error'
  | 'empty_response';

export class AiClientError extends Error {
  readonly code: AiErrorCode;
  readonly status?: number;
  readonly retryable: boolean;

  constructor(
    code: AiErrorCode,
    message: string,
    options?: { status?: number; retryable?: boolean; cause?: unknown }
  ) {
    super(message, options?.cause !== undefined ? { cause: options.cause } : undefined);
    this.name = 'AiClientError';
    this.code = code;
    this.status = options?.status;
    this.retryable = options?.retryable ?? (code === 'rate_limit' || code === 'cors_or_network');
  }
}

export interface AiModelOption {
  id: string;
  label: string;
  contextLength?: number;
}

export interface AiProviderPreset {
  readonly id: AiProviderId;
  readonly label: string;
  readonly description: string;
  readonly endpoint: string;
  readonly defaultModel: string;
  readonly modelPlaceholder: string;
  readonly exampleModels: readonly string[];
  readonly requiresApiKey: boolean;
}

export const DEFAULT_CUSTOM_BASE_URL = 'http://127.0.0.1:11434/v1/chat/completions';

export const AI_PROVIDER_PRESETS: Readonly<Record<AiProviderId, AiProviderPreset>> = {
  openrouter: {
    id: 'openrouter',
    label: 'OpenRouter',
    description: 'Access multiple frontier models through a single OpenRouter API key.',
    endpoint: 'https://openrouter.ai/api/v1/chat/completions',
    defaultModel: '',
    modelPlaceholder: 'Fetch models or enter slug',
    exampleModels: [],
    requiresApiKey: true
  },
  openai: {
    id: 'openai',
    label: 'OpenAI',
    description: 'Direct browser access to the OpenAI Chat Completions API.',
    endpoint: 'https://api.openai.com/v1/chat/completions',
    defaultModel: '',
    modelPlaceholder: 'Fetch models or enter ID',
    exampleModels: [],
    requiresApiKey: true
  },
  anthropic: {
    id: 'anthropic',
    label: 'Anthropic',
    description: 'Direct browser access to the Anthropic Messages API.',
    endpoint: 'https://api.anthropic.com/v1/messages',
    defaultModel: '',
    modelPlaceholder: 'Fetch models or enter ID',
    exampleModels: [],
    requiresApiKey: true
  },
  gemini: {
    id: 'gemini',
    label: 'Google Gemini',
    description: 'Direct browser access to the Gemini REST API (key sent via header).',
    endpoint: 'https://generativelanguage.googleapis.com/v1beta/models',
    defaultModel: 'gemini-flash-latest',
    modelPlaceholder: 'Fetch models or enter ID (e.g. gemini-flash-latest)',
    exampleModels: [],
    requiresApiKey: true
  },
  custom: {
    id: 'custom',
    label: 'Custom / Local (Ollama)',
    description: 'OpenAI-compatible endpoint (loopback http:// allowed for local Ollama).',
    endpoint: DEFAULT_CUSTOM_BASE_URL,
    defaultModel: '',
    modelPlaceholder: 'Fetch local models or enter tag',
    exampleModels: [],
    requiresApiKey: false
  }
};

export function isAiProviderId(value: unknown): value is AiProviderId {
  return typeof value === 'string' && Object.prototype.hasOwnProperty.call(AI_PROVIDER_PRESETS, value);
}
