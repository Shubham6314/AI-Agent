import { ProviderError, sanitizeProviderLog } from './errors';

export interface OllamaHttpResponse {
  ok: boolean;
  status: number;
  json(): Promise<unknown>;
}

export interface OllamaHttpInit {
  method: 'POST';
  headers: { 'Content-Type': 'application/json' };
  body: string;
  signal: AbortSignal;
}

export type OllamaFetch = (url: string, init: OllamaHttpInit) => Promise<OllamaHttpResponse>;

export function defaultOllamaFetch(url: string, init: OllamaHttpInit): Promise<OllamaHttpResponse> {
  return fetch(url, init);
}

const DEFAULT_RESET_RETRY_BACKOFF_MS = 250;

/** Reject credentialed or non-http URLs without echoing the raw value. */
export function normalizeOllamaBaseUrl(value: string): string {
  const trimmed = value.trim().replace(/\/$/, '');
  if (!trimmed) {
    throw new ProviderError('OLLAMA_BASE_URL is not configured', 'PROVIDER_NOT_CONFIGURED', 503);
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new ProviderError('OLLAMA_BASE_URL is invalid', 'PROVIDER_NOT_CONFIGURED', 503);
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new ProviderError(
      'OLLAMA_BASE_URL must use http or https',
      'PROVIDER_NOT_CONFIGURED',
      503,
    );
  }
  if (parsed.username || parsed.password) {
    throw new ProviderError(
      'OLLAMA_BASE_URL must not include credentials',
      'PROVIDER_NOT_CONFIGURED',
      503,
    );
  }

  return trimmed;
}

function upstreamErrorMessage(payload: unknown): string {
  if (!payload || typeof payload !== 'object' || !('error' in payload)) return '';
  const value = (payload as { error?: unknown }).error;
  return typeof value === 'string' ? value : '';
}

function isTimeoutError(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  const name = error.name.toLowerCase();
  const message = error.message.toLowerCase();
  return (
    name === 'aborterror' ||
    name === 'timeouterror' ||
    message.includes('timeout') ||
    message.includes('timed out') ||
    message.includes('aborted')
  );
}

function collectCauseText(error: unknown, depth = 0): string {
  if (depth > 4 || !error || typeof error !== 'object') return '';
  const parts: string[] = [];
  if (error instanceof Error) {
    parts.push(error.name, error.message);
  }
  if ('code' in error && typeof (error as { code?: unknown }).code === 'string') {
    parts.push((error as { code: string }).code);
  }
  if ('cause' in error) {
    parts.push(collectCauseText((error as { cause?: unknown }).cause, depth + 1));
  }
  if ('errors' in error && Array.isArray((error as { errors?: unknown[] }).errors)) {
    for (const item of (error as { errors: unknown[] }).errors) {
      parts.push(collectCauseText(item, depth + 1));
    }
  }
  return parts.join(' ');
}

function extractCauseCode(error: unknown, depth = 0): string | undefined {
  if (depth > 4 || !error || typeof error !== 'object') return undefined;
  if ('code' in error && typeof (error as { code?: unknown }).code === 'string') {
    return (error as { code: string }).code;
  }
  if ('cause' in error) {
    return extractCauseCode((error as { cause?: unknown }).cause, depth + 1);
  }
  if ('errors' in error && Array.isArray((error as { errors?: unknown[] }).errors)) {
    for (const item of (error as { errors: unknown[] }).errors) {
      const nested = extractCauseCode(item, depth + 1);
      if (nested) return nested;
    }
  }
  return undefined;
}

function isResetError(error: unknown): boolean {
  const text = collectCauseText(error).toLowerCase();
  return text.includes('econnreset') || text.includes('socket hang up');
}

function isRefusedError(error: unknown): boolean {
  const text = collectCauseText(error).toLowerCase();
  return (
    text.includes('econnrefused') ||
    text.includes('enotfound') ||
    text.includes('ehostunreach') ||
    text.includes('enetunreach')
  );
}

/** True connect / transport failures that are not mid-request resets. */
function isConnectError(error: unknown): boolean {
  if (isResetError(error)) return false;
  const text = collectCauseText(error).toLowerCase();
  return (
    isRefusedError(error) ||
    text.includes('fetch failed') ||
    text.includes('network')
  );
}

function isModelMissing(status: number, upstream: string): boolean {
  const message = upstream.toLowerCase();
  return (
    status === 404 ||
    (message.includes('model') &&
      (message.includes('not found') || message.includes('does not exist')))
  );
}

function errorName(error: unknown): string {
  if (error instanceof Error && error.name) return error.name;
  return typeof error;
}

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function logOllamaDiagnostic(fields: {
  path: string;
  durationMs: number;
  errorName: string;
  causeCode?: string;
  attempt: number;
  httpStatus?: number;
  outcome: 'retrying' | 'failed';
}): void {
  console.error('[ai-engine] ollama request error', {
    path: fields.path,
    durationMs: fields.durationMs,
    errorName: fields.errorName,
    causeCode: fields.causeCode ?? null,
    attempt: fields.attempt,
    httpStatus: fields.httpStatus ?? null,
    outcome: fields.outcome,
  });
}

async function postOllamaOnce(options: {
  fetchImpl: OllamaFetch;
  baseUrl: string;
  path: '/api/chat' | '/api/embed';
  body: Record<string, unknown>;
  timeoutMs: number;
  model: string;
  failureMessage: string;
}): Promise<unknown> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), options.timeoutMs);

  try {
    const response = await options.fetchImpl(`${options.baseUrl}${options.path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(options.body),
      signal: controller.signal,
    });

    let payload: unknown;
    try {
      payload = await response.json();
    } catch {
      payload = undefined;
    }

    const upstream = upstreamErrorMessage(payload);
    if (!response.ok || isModelMissing(response.ok ? 200 : response.status, upstream)) {
      if (isModelMissing(response.status, upstream)) {
        throw new ProviderError(`Ollama model not found: ${options.model}`, 'PROVIDER_ERROR', 404);
      }
      console.error('[ai-engine] ollama request failed', {
        path: options.path,
        httpStatus: response.status,
      });
      throw new ProviderError(options.failureMessage, 'PROVIDER_ERROR', 502);
    }

    if (!payload || typeof payload !== 'object') {
      throw new ProviderError('Ollama returned an invalid response', 'PROVIDER_ERROR', 502);
    }

    return payload;
  } finally {
    clearTimeout(timer);
  }
}

function mapTransportError(
  error: unknown,
  failureMessage: string,
): ProviderError {
  if (isTimeoutError(error)) {
    return new ProviderError('AI provider request timed out', 'PROVIDER_TIMEOUT', 504);
  }
  if (isResetError(error)) {
    return new ProviderError(
      'Ollama closed the connection during the request',
      'PROVIDER_ERROR',
      502,
    );
  }
  if (isConnectError(error)) {
    return new ProviderError(
      'Cannot connect to Ollama. Confirm Ollama is running and OLLAMA_BASE_URL is correct.',
      'PROVIDER_ERROR',
      503,
    );
  }
  console.error('[ai-engine] ollama provider error', sanitizeProviderLog(error));
  return new ProviderError(failureMessage, 'PROVIDER_ERROR', 502);
}

export async function postOllama(options: {
  fetchImpl: OllamaFetch;
  baseUrl: string;
  path: '/api/chat' | '/api/embed';
  body: Record<string, unknown>;
  timeoutMs: number;
  model: string;
  failureMessage: string;
  /** Test seam: override reset-retry backoff. */
  resetRetryBackoffMs?: number;
  /** Test seam: override sleep used between chat reset retries. */
  sleep?: (ms: number) => Promise<void>;
}): Promise<unknown> {
  const maxAttempts = options.path === '/api/chat' ? 2 : 1;
  const backoffMs = options.resetRetryBackoffMs ?? DEFAULT_RESET_RETRY_BACKOFF_MS;
  const sleep = options.sleep ?? defaultSleep;
  const startedAt = Date.now();

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      return await postOllamaOnce(options);
    } catch (error: unknown) {
      if (error instanceof ProviderError) throw error;

      const causeCode = extractCauseCode(error);
      const durationMs = Date.now() - startedAt;
      const canRetry =
        options.path === '/api/chat' &&
        attempt < maxAttempts &&
        isResetError(error) &&
        !isTimeoutError(error);

      if (canRetry) {
        logOllamaDiagnostic({
          path: options.path,
          durationMs,
          errorName: errorName(error),
          causeCode,
          attempt,
          outcome: 'retrying',
        });
        await sleep(backoffMs);
        continue;
      }

      logOllamaDiagnostic({
        path: options.path,
        durationMs,
        errorName: errorName(error),
        causeCode,
        attempt,
        outcome: 'failed',
      });
      throw mapTransportError(error, options.failureMessage);
    }
  }

  // Unreachable: loop always returns or throws.
  throw new ProviderError(options.failureMessage, 'PROVIDER_ERROR', 502);
}
