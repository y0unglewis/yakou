import type { TranslationProviderId } from '@yakou/shared-types';

export type TranslationErrorCode =
  | 'UNAVAILABLE_BROWSER'
  | 'UNAVAILABLE_LANGUAGE_PAIR'
  | 'NEEDS_USER_ACTIVATION'
  | 'MISSING_API_KEY'
  | 'CONSENT_REQUIRED'
  | 'AUTH_ERROR'
  | 'FORBIDDEN'
  | 'MODEL_UNAVAILABLE'
  | 'RATE_LIMITED'
  | 'QUOTA_EXCEEDED'
  | 'COOLDOWN_ACTIVE'
  | 'CONCURRENCY_LIMIT'
  | 'INPUT_TOO_LONG'
  | 'INVALID_ENDPOINT'
  | 'MALFORMED_RESPONSE'
  | 'UNSUPPORTED_OPERATION'
  | 'TIMEOUT'
  | 'CANCELLED'
  | 'NETWORK_ERROR'
  | 'SERVER_ERROR'
  | 'PROVIDER_ERROR';

export class TranslationError extends Error {
  readonly code: TranslationErrorCode;
  readonly retryable: boolean;
  readonly httpStatus?: number;
  readonly providerId?: TranslationProviderId;

  constructor(
    code: TranslationErrorCode,
    message: string,
    options?: {
      retryable?: boolean;
      httpStatus?: number;
      providerId?: TranslationProviderId;
    },
  ) {
    super(message);
    this.name = 'TranslationError';
    this.code = code;
    this.retryable = options?.retryable ?? false;
    this.httpStatus = options?.httpStatus;
    this.providerId = options?.providerId;
  }
}

export function redactSecrets(input: string, knownSecrets: string[] = []): string {
  let out = input;
  for (const secret of knownSecrets) {
    if (secret && secret.length >= 6) {
      out = out.split(secret).join('[REDACTED]');
    }
  }
  out = out.replace(/AIza[0-9A-Za-z_-]{15,}/g, '[REDACTED_KEY]');
  out = out.replace(/(x-goog-api-key["']?\s*[:=]\s*["']?)[^"',\s}]+/gi, '$1[REDACTED]');
  out = out.replace(/([?&]key=)[^&\s]+/gi, '$1[REDACTED]');
  return out;
}

export function toAbortError(providerId?: TranslationProviderId): TranslationError {
  return new TranslationError('CANCELLED', 'Yêu cầu dịch đã bị hủy.', {
    providerId,
    retryable: false,
  });
}
