export type ProviderErrorCode =
  | 'PROVIDER_NOT_CONFIGURED'
  | 'PROVIDER_AUTH'
  | 'PROVIDER_RATE_LIMIT'
  | 'PROVIDER_TIMEOUT'
  | 'PROVIDER_ERROR';

/**
 * Safe provider errors for HTTP mapping.
 * Never attach API keys or raw upstream payloads to `message`.
 */
export class ProviderError extends Error {
  constructor(
    message: string,
    readonly code: ProviderErrorCode,
    readonly statusHint: number = 502,
  ) {
    super(message);
    this.name = 'ProviderError';
  }
}

export function sanitizeProviderLog(error: unknown): string {
  if (!(error instanceof Error)) {
    return 'unknown provider error';
  }
  // Strip anything that looks like an API key fragment from logs.
  return error.message
    .replace(/key[=:\s][A-Za-z0-9_\-]{8,}/gi, 'key=[redacted]')
    .replace(/gsk_[A-Za-z0-9]{8,}/g, 'gsk_[redacted]');
}
