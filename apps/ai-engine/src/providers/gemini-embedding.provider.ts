import { GoogleGenAI } from '@google/genai';
import { ProviderError, sanitizeProviderLog } from './errors';
import type { EmbeddingProvider, EmbedTextsInput, EmbedTextsOutput } from './embedding-types';
import {
  computeBackoffMs,
  extractRetryAfterMs,
  isRetryableStatus,
  sleep,
} from './retry';

/** Minimal Content shape that forces one embedding per input in Gemini APIs. */
export type EmbedContentInput = {
  role: 'user';
  parts: Array<{ text: string }>;
};

export interface GeminiEmbeddingSdkClient {
  models: {
    embedContent: (params: {
      model: string;
      contents: EmbedContentInput | EmbedContentInput[];
      config?: {
        taskType?: string;
        outputDimensionality?: number;
        httpOptions?: { timeout?: number };
      };
    }) => Promise<{
      embeddings?: Array<{ values?: number[] }>;
      embedding?: { values?: number[] };
    }>;
  };
}

export interface GeminiEmbeddingProviderOptions {
  apiKey: string;
  model: string;
  dimensions: number;
  timeoutMs: number;
  maxRetries?: number;
  baseDelayMs?: number;
  maxDelayMs?: number;
  client?: GeminiEmbeddingSdkClient;
}

function toContents(texts: string[]): EmbedContentInput[] {
  return texts.map((text) => ({
    role: 'user',
    parts: [{ text }],
  }));
}

function extractVectors(response: {
  embeddings?: Array<{ values?: number[] }>;
  embedding?: { values?: number[] };
}): number[][] {
  if (Array.isArray(response.embeddings) && response.embeddings.length > 0) {
    return response.embeddings.map((item) => item.values ?? []);
  }
  if (response.embedding?.values) {
    return [response.embedding.values];
  }
  return [];
}

function classifySdkError(error: unknown): ProviderError {
  if (error instanceof ProviderError) return error;
  const message = error instanceof Error ? error.message : 'Provider request failed';
  const lowered = message.toLowerCase();
  const status =
    error && typeof error === 'object' && 'status' in error
      ? Number((error as { status?: unknown }).status)
      : undefined;

  if (status === 401 || status === 403 || lowered.includes('api key') || lowered.includes('unauthorized')) {
    return new ProviderError('AI provider authentication failed', 'PROVIDER_AUTH', 401);
  }
  if (status === 429 || lowered.includes('resource_exhausted') || lowered.includes('rate')) {
    return new ProviderError('AI provider rate limit exceeded', 'PROVIDER_RATE_LIMIT', 429);
  }
  if (
    status === 500 ||
    status === 503 ||
    (error instanceof Error && error.name === 'AbortError') ||
    lowered.includes('timeout') ||
    lowered.includes('timed out') ||
    lowered.includes('network') ||
    lowered.includes('fetch failed')
  ) {
    const code =
      status === 500 || status === 503
        ? 'PROVIDER_ERROR'
        : lowered.includes('timeout') || (error instanceof Error && error.name === 'AbortError')
          ? 'PROVIDER_TIMEOUT'
          : 'PROVIDER_ERROR';
    const statusHint = status === 503 ? 503 : code === 'PROVIDER_TIMEOUT' ? 504 : 502;
    return new ProviderError(
      code === 'PROVIDER_TIMEOUT'
        ? 'AI provider request timed out'
        : 'AI provider failed to generate embeddings',
      code,
      statusHint,
    );
  }
  console.error('[ai-engine] gemini embedding error', sanitizeProviderLog(error));
  return new ProviderError('AI provider failed to generate embeddings', 'PROVIDER_ERROR', 502);
}

function isRetryableProviderError(error: ProviderError, original: unknown): boolean {
  if (error.code === 'PROVIDER_RATE_LIMIT' || error.code === 'PROVIDER_TIMEOUT') {
    return true;
  }
  const status =
    original && typeof original === 'object' && 'status' in original
      ? Number((original as { status?: unknown }).status)
      : undefined;
  return isRetryableStatus(status);
}

export class GeminiEmbeddingProvider implements EmbeddingProvider {
  readonly name = 'gemini' as const;
  private readonly model: string;
  private readonly dimensions: number;
  private readonly timeoutMs: number;
  private readonly maxRetries: number;
  private readonly baseDelayMs: number;
  private readonly maxDelayMs: number;
  private readonly client: GeminiEmbeddingSdkClient;

  constructor(options: GeminiEmbeddingProviderOptions) {
    if (!options.apiKey.trim()) {
      throw new ProviderError('GEMINI_API_KEY is not configured', 'PROVIDER_NOT_CONFIGURED', 503);
    }
    this.model = options.model;
    this.dimensions = options.dimensions;
    this.timeoutMs = options.timeoutMs;
    this.maxRetries = options.maxRetries ?? 4;
    this.baseDelayMs = options.baseDelayMs ?? 500;
    this.maxDelayMs = options.maxDelayMs ?? 20_000;
    this.client =
      options.client ??
      new GoogleGenAI({
        apiKey: options.apiKey,
        httpOptions: { timeout: options.timeoutMs },
      });
  }

  async embedTexts(input: EmbedTextsInput): Promise<EmbedTextsOutput> {
    if (input.texts.length === 0) {
      throw new ProviderError('texts must not be empty', 'PROVIDER_ERROR', 400);
    }

    // Prefer one Content object per text so Gemini returns N embeddings (not one aggregated vector).
    const batch = await this.embedWithRetry(input.texts, input.taskType);
    if (batch.length === input.texts.length) {
      return this.toResult(batch);
    }

    // Fallback: embed each text individually (still validates 1:1) to survive SDK/API aggregation quirks.
    const embeddings: number[][] = [];
    for (const text of input.texts) {
      const single = await this.embedWithRetry([text], input.taskType);
      if (single.length !== 1) {
        throw new ProviderError(
          `Expected 1 embedding, received ${single.length}`,
          'PROVIDER_ERROR',
          502,
        );
      }
      embeddings.push(single[0] as number[]);
    }
    return this.toResult(embeddings);
  }

  private async embedWithRetry(
    texts: string[],
    taskType: EmbedTextsInput['taskType'],
  ): Promise<number[][]> {
    let attempt = 0;
    while (true) {
      try {
        const response = await this.client.models.embedContent({
          model: this.model,
          contents: texts.length === 1 ? toContents(texts)[0]! : toContents(texts),
          config: {
            taskType,
            outputDimensionality: this.dimensions,
            httpOptions: { timeout: this.timeoutMs },
          },
        });
        const embeddings = extractVectors(response);
        for (const vector of embeddings) {
          if (vector.length !== this.dimensions) {
            throw new ProviderError(
              `Embedding dimension mismatch: expected ${this.dimensions}, got ${vector.length}`,
              'PROVIDER_ERROR',
              502,
            );
          }
        }
        return embeddings;
      } catch (error: unknown) {
        const mapped = classifySdkError(error);
        if (!isRetryableProviderError(mapped, error) || attempt >= this.maxRetries) {
          throw mapped;
        }
        const delay = computeBackoffMs(attempt, {
          maxRetries: this.maxRetries,
          baseDelayMs: this.baseDelayMs,
          maxDelayMs: this.maxDelayMs,
          retryAfterMs: extractRetryAfterMs(error),
        });
        attempt += 1;
        await sleep(delay);
      }
    }
  }

  private toResult(embeddings: number[][]): EmbedTextsOutput {
    return {
      provider: this.name,
      model: this.model,
      dimensions: this.dimensions,
      embeddings,
    };
  }
}
