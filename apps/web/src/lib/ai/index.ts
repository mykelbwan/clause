export {
  AI_PROVIDER_PRESETS,
  AiClientError,
  DEFAULT_CUSTOM_BASE_URL,
  isAiProviderId,
  type AiChatRequest,
  type AiChatResponse,
  type AiConfig,
  type AiErrorCode,
  type AiMessage,
  type AiModelOption,
  type AiProviderId,
  type AiProviderPreset
} from './types.js';

export {
  fetchAvailableModels,
  redactSecrets,
  sendChat,
  testConnection,
  validateEndpointUrl
} from './providers.js';

export {
  AI_SETTINGS_STORAGE_KEY,
  DEFAULT_AI_CONFIG,
  forgetAiKey,
  getInMemoryAiKey,
  loadAiConfig,
  saveAiConfig
} from './storage.js';

export {
  PRUV_ABI3_REFERENCE,
  PRUV_REFERENCE_VERSION
} from './pruv-reference.js';

export {
  buildDecodedOpeningContext,
  buildPromptPayload,
  buildRepairPrompt,
  type AiAuditFindingInput,
  type AiContextFlags,
  type AiContextInput,
  type AiContextManifestItem,
  type AiDecodedOpeningContext,
  type AiDisassemblySlot,
  type AiTaskKind,
  type AiZ3Context,
  type BuildPromptPayloadInput,
  type BuildRepairPromptInput,
  type PromptPayload
} from './prompts.js';

export {
  computeLineDiff,
  isCanonicalU64String,
  parseAiResponse,
  type LineDiffEntry,
  type LineDiffResult,
  type ParamKind,
  type ParsedAiResponse
} from './patch-parser.js';

export {
  parseInlineMarkdown,
  parseMarkdown,
  type MarkdownBlock,
  type MarkdownInlineToken
} from './markdown.js';

export {
  createDefaultAuditAdapter,
  createDefaultVerifyAdapter,
  runVerifiedAiTurn,
  type AuditAdapter,
  type DefaultVerifyAdapterOptions,
  type RunVerifiedAiTurnInput,
  type SendChatAdapter,
  type VerifyAdapter,
  type VerifyAttemptRecord,
  type VerifyCandidateInput,
  type VerifyCandidateResult,
  type VerifyLoopPhase,
  type VerifyLoopProgress,
  type VerifyLoopResult,
  type VerifyLoopStatus,
  type VerifyLoopVerification,
  type VerifyZ3Status
} from './verify-loop.js';
