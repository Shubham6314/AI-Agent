export interface RetryOptions {
  maxRetries: number;
  baseDelayMs: number;
  maxDelayMs: number;
  retryAfterMs?: number;
}

export function isRetryableStatus(status: number | undefined): boolean {
  return status === 429 || status === 500 || status === 503 || status === 504;
}

export function computeBackoffMs(attempt: number, options: RetryOptions): number {
  if (options.retryAfterMs !== undefined && options.retryAfterMs > 0) {
    return Math.min(options.retryAfterMs, options.maxDelayMs);
  }
  const exp = Math.min(options.maxDelayMs, options.baseDelayMs * 2 ** attempt);
  const jitter = Math.floor(Math.random() * Math.min(250, exp * 0.2));
  return Math.min(options.maxDelayMs, exp + jitter);
}

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function extractRetryAfterMs(error: unknown): number | undefined {
  if (!error || typeof error !== 'object') return undefined;
  const headers =
    'headers' in error && error.headers && typeof error.headers === 'object'
      ? (error.headers as Record<string, unknown>)
      : undefined;
  const retryAfter =
    headers && typeof headers['retry-after'] === 'string'
      ? headers['retry-after']
      : headers && typeof headers['Retry-After'] === 'string'
        ? headers['Retry-After']
        : undefined;
  if (!retryAfter) return undefined;
  const asNumber = Number(retryAfter);
  if (Number.isFinite(asNumber) && asNumber >= 0) {
    return asNumber * 1000;
  }
  const dateMs = Date.parse(retryAfter);
  if (!Number.isNaN(dateMs)) {
    return Math.max(0, dateMs - Date.now());
  }
  return undefined;
}
