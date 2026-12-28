/**
 * Phase 2 translation provider architecture contracts.
 *
 * No external translation requests or API key handling are executed in Phase 1.
 * Full implementations for Chrome Built-in Translator, Gemini BYOK, and Hybrid
 * routing belong in Phase 2.
 */

export type TranslationMode = 'local-only' | 'built-in' | 'gemini' | 'hybrid';

export type TranslationProviderId = 'chrome-built-in-translator' | 'gemini-byok';

export type TranslationTargetLanguage = 'vi' | 'en';

export interface TranslationRequest {
  text: string;
  sourceLanguage: 'ja';
  targetLanguage: TranslationTargetLanguage;
  contextSentence?: string;
  includeGrammarNotes?: boolean;
  userConsentedToExternalTransfer: boolean;
}

export interface TranslationResult {
  providerId: TranslationProviderId;
  translatedText: string;
  grammarNotes?: string;
  modelName?: string;
  cached: boolean;
  elapsedMs: number;
}

export type ProviderAvailabilityStatus =
  | 'available'
  | 'downloadable'
  | 'unavailable-browser'
  | 'unavailable-language-pair'
  | 'missing-api-key'
  | 'disabled-in-phase-1';

export interface ProviderAvailability {
  providerId: TranslationProviderId;
  status: ProviderAvailabilityStatus;
  reason?: string;
}

export interface TranslationProvider {
  readonly id: TranslationProviderId;
  checkAvailability(targetLanguage: TranslationTargetLanguage): Promise<ProviderAvailability>;
  translate(request: TranslationRequest): Promise<TranslationResult>;
}

/**
 * Security policy contract for Phase 2 Gemini BYOK storage.
 * - Never embed developer API keys.
 * - Never expose user API keys to content scripts.
 * - Never synchronize keys via chrome.storage.sync.
 * - Never include keys in logs, exports, or backups.
 */
export interface SecretStoragePolicy {
  persistence: 'session-only' | 'encrypted-local';
  allowSyncStorage: false;
  allowContentScriptAccess: false;
  allowExport: false;
  requireExplicitConsentBeforeTransfer: true;
  allowAutomaticPaidFallback: false;
}

export const DEFAULT_SECRET_STORAGE_POLICY: SecretStoragePolicy = {
  persistence: 'session-only',
  allowSyncStorage: false,
  allowContentScriptAccess: false,
  allowExport: false,
  requireExplicitConsentBeforeTransfer: true,
  allowAutomaticPaidFallback: false,
};

export interface TranslationQuotaConfig {
  maxRequestsPerDay: number;
  maxCharactersPerRequest: number;
  cooldownMs: number;
}

export interface TranslationCachePolicy {
  enabled: boolean;
  ttlDays: number;
  maxEntries: number;
}

export const DEFAULT_TRANSLATION_QUOTA: TranslationQuotaConfig = {
  maxRequestsPerDay: 50,
  maxCharactersPerRequest: 600,
  cooldownMs: 1200,
};

export const DEFAULT_TRANSLATION_CACHE_POLICY: TranslationCachePolicy = {
  enabled: true,
  ttlDays: 30,
  maxEntries: 500,
};
