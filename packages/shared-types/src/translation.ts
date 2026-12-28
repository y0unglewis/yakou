import { z } from 'zod';

export const TranslationModeSchema = z.enum(['built-in', 'gemini', 'hybrid']);
export type TranslationMode = z.infer<typeof TranslationModeSchema>;

export const TranslationProviderIdSchema = z.enum(['chrome-built-in-translator', 'gemini-byok']);
export type TranslationProviderId = z.infer<typeof TranslationProviderIdSchema>;

export const TranslationTargetLanguageSchema = z.enum(['vi', 'en']);
export type TranslationTargetLanguage = z.infer<typeof TranslationTargetLanguageSchema>;

export const TranslationOperationSchema = z.enum(['translate', 'explain']);
export type TranslationOperation = z.infer<typeof TranslationOperationSchema>;

export interface GrammarPoint {
  pattern: string;
  explanation: string;
  example?: string;
}

export interface TranslationUsage {
  estimatedInputTokens: number;
  estimatedOutputTokens: number;
  reportedPromptTokens?: number;
  reportedCandidatesTokens?: number;
  reportedThoughtsTokens?: number;
  reportedTotalTokens?: number;
}

export interface TranslationRequest {
  text: string;
  sourceLanguage: 'ja';
  targets: TranslationTargetLanguage[];
  operation: TranslationOperation;
  contextSentence?: string;
  allowContextTransmission?: boolean;
  userConsentedToExternalTransfer: boolean;
  model?: string;
  requestId?: string;
}

export interface TranslationResult {
  providerId: TranslationProviderId;
  mode: TranslationMode;
  operation: TranslationOperation;
  modelName?: string;
  translationVi?: string;
  translationEn?: string;
  partialErrors?: Partial<Record<TranslationTargetLanguage, string>>;
  grammarPoints?: GrammarPoint[];
  nuanceNotes?: string;
  summary?: string;
  cached: boolean;
  fallbackUsed: boolean;
  fallbackReason?: string;
  elapsedMs: number;
  usage?: TranslationUsage;
  aiGenerated: true;
}

export type ProviderAvailabilityStatus =
  | 'available'
  | 'downloadable'
  | 'downloading'
  | 'unavailable-browser'
  | 'unavailable-language-pair'
  | 'missing-api-key';

export interface ProviderAvailability {
  providerId: TranslationProviderId;
  status: ProviderAvailabilityStatus;
  reason?: string;
}

export type PairAvailabilityMap = Record<TranslationTargetLanguage, ProviderAvailability>;

export interface GeminiModelInfo {
  id: string;
  displayName: string;
  description?: string;
  inputTokenLimit?: number;
  outputTokenLimit?: number;
  recommendedTier?: 'flash-lite' | 'flash' | 'other';
}

export interface TranslationProviderOptions {
  signal?: AbortSignal;
  onDownloadProgress?: (target: TranslationTargetLanguage, progress: number) => void;
  requireUserActivation?: boolean;
  maxOutputTokens?: number;
  timeoutMs?: number;
  apiKey?: string;
}

export interface TranslationProvider {
  readonly id: TranslationProviderId;
  checkAvailability(targetLanguage: TranslationTargetLanguage): Promise<ProviderAvailability>;
  translate(
    request: TranslationRequest,
    options?: TranslationProviderOptions,
  ): Promise<TranslationResult>;
  explain?(
    request: TranslationRequest,
    options?: TranslationProviderOptions,
  ): Promise<TranslationResult>;
}

/**
 * Security policy contract for Gemini BYOK credential handling.
 * - Never embed developer API keys.
 * - Never expose user API keys to content scripts.
 * - Never store keys in localStorage or chrome.storage.sync.
 * - Never include keys in logs, exports, or backups.
 */
export interface SecretStoragePolicy {
  persistence: 'session-only';
  allowSyncStorage: false;
  allowLocalStorage: false;
  allowContentScriptAccess: false;
  allowExport: false;
  requireExplicitConsentBeforeTransfer: true;
  allowAutomaticPaidFallback: false;
}

export const DEFAULT_SECRET_STORAGE_POLICY: SecretStoragePolicy = {
  persistence: 'session-only',
  allowSyncStorage: false,
  allowLocalStorage: false,
  allowContentScriptAccess: false,
  allowExport: false,
  requireExplicitConsentBeforeTransfer: true,
  allowAutomaticPaidFallback: false,
};

export const TranslationQuotaConfigSchema = z.object({
  maxRequestsPerDay: z.number().int().min(1).max(2000).default(50),
  maxCharactersPerRequest: z.number().int().min(20).max(4000).default(600),
  maxOutputTokens: z.number().int().min(64).max(4096).default(1024),
  maxConcurrent: z.number().int().min(1).max(5).default(2),
  cooldownMs: z.number().int().min(0).max(30_000).default(1000),
});

export type TranslationQuotaConfig = z.infer<typeof TranslationQuotaConfigSchema>;

export const DEFAULT_TRANSLATION_QUOTA: TranslationQuotaConfig = {
  maxRequestsPerDay: 50,
  maxCharactersPerRequest: 600,
  maxOutputTokens: 1024,
  maxConcurrent: 2,
  cooldownMs: 1000,
};

export const TranslationCachePolicySchema = z.object({
  enabled: z.boolean().default(true),
  ttlDays: z.number().int().min(1).max(365).default(30),
  maxEntries: z.number().int().min(10).max(5000).default(500),
});

export type TranslationCachePolicy = z.infer<typeof TranslationCachePolicySchema>;

export const DEFAULT_TRANSLATION_CACHE_POLICY: TranslationCachePolicy = {
  enabled: true,
  ttlDays: 30,
  maxEntries: 500,
};

export const TranslationSettingsSchema = z.object({
  mode: TranslationModeSchema.default('built-in'),
  targets: z
    .array(TranslationTargetLanguageSchema)
    .min(1)
    .max(2)
    .default(['vi', 'en']),
  geminiModel: z.string().max(128).default(''),
  externalAiConsent: z.boolean().default(false),
  allowContextTransmission: z.boolean().default(false),
  hybridFallbackToBuiltIn: z.boolean().default(true),
  cacheEnabled: z.boolean().default(true),
  quota: TranslationQuotaConfigSchema.default(DEFAULT_TRANSLATION_QUOTA),
  cachePolicy: TranslationCachePolicySchema.default(DEFAULT_TRANSLATION_CACHE_POLICY),
});

export type TranslationSettings = z.infer<typeof TranslationSettingsSchema>;

export const DEFAULT_TRANSLATION_SETTINGS: TranslationSettings = {
  mode: 'built-in',
  targets: ['vi', 'en'],
  geminiModel: '',
  externalAiConsent: false,
  allowContextTransmission: false,
  hybridFallbackToBuiltIn: true,
  cacheEnabled: true,
  quota: { ...DEFAULT_TRANSLATION_QUOTA },
  cachePolicy: { ...DEFAULT_TRANSLATION_CACHE_POLICY },
};

export interface TranslationUsageSnapshot {
  dateKey: string;
  requestsToday: number;
  successfulRequests: number;
  failedRequests: number;
  cacheHits: number;
  estimatedInputTokens: number;
  estimatedOutputTokens: number;
  reportedPromptTokens: number;
  reportedCandidatesTokens: number;
  reportedThoughtsTokens: number;
  reportedTotalTokens: number;
  cacheEntries: number;
}
