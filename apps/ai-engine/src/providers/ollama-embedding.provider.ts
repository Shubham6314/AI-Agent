import { ProviderError } from './errors';
import type { EmbeddingProvider, EmbedTextsInput, EmbedTextsOutput } from './embedding-types';
import {
  defaultOllamaFetch,
  normalizeOllamaBaseUrl,
  postOllama,
  type OllamaFetch,
} from './ollama-http';

export interface OllamaEmbeddingProviderOptions {
  baseUrl: string;
  model: string;
  dimensions: number;
  timeoutMs: number;
  /** Optional injectable fetch for tests. */
  fetchImpl?: OllamaFetch;
}

/**
 * Local embeddings via Ollama `POST /api/embed`.
 * `taskType` stays on the application contract for Gemini and is not sent here.
 */
export class OllamaEmbeddingProvider implements EmbeddingProvider {
  readonly name = 'ollama' as const;
  private readonly baseUrl: string;
  private readonly model: string;
  private readonly dimensions: number;
  private readonly timeoutMs: number;
  private readonly fetchImpl: OllamaFetch;

  constructor(options: OllamaEmbeddingProviderOptions) {
    if (!options.model.trim()) {
      throw new ProviderError(
        'OLLAMA_EMBEDDING_MODEL is not configured',
        'PROVIDER_NOT_CONFIGURED',
        503,
      );
    }
    if (!Number.isInteger(options.dimensions) || options.dimensions < 1) {
      throw new ProviderError('EMBEDDING_DIMENSIONS is invalid', 'PROVIDER_NOT_CONFIGURED', 503);
    }
    this.baseUrl = normalizeOllamaBaseUrl(options.baseUrl);
    this.model = options.model.trim();
    this.dimensions = options.dimensions;
    this.timeoutMs = options.timeoutMs;
    this.fetchImpl = options.fetchImpl ?? defaultOllamaFetch;
  }

  async embedTexts(input: EmbedTextsInput): Promise<EmbedTextsOutput> {
    if (input.texts.length === 0) {
      throw new ProviderError('texts must not be empty', 'PROVIDER_ERROR', 400);
    }

    const payload = (await postOllama({
      fetchImpl: this.fetchImpl,
      baseUrl: this.baseUrl,
      path: '/api/embed',
      body: {
        model: this.model,
        input: input.texts,
      },
      timeoutMs: this.timeoutMs,
      model: this.model,
      failureMessage: 'AI provider failed to generate embeddings',
    })) as { embeddings?: unknown };

    if (!Array.isArray(payload.embeddings)) {
      throw new ProviderError(
        'Ollama returned an invalid embedding response',
        'PROVIDER_ERROR',
        502,
      );
    }
    if (payload.embeddings.length !== input.texts.length) {
      throw new ProviderError(
        `Expected ${input.texts.length} embeddings, received ${payload.embeddings.length}`,
        'PROVIDER_ERROR',
        502,
      );
    }

    const embeddings = payload.embeddings.map((vector) => this.readVector(vector));
    return {
      provider: this.name,
      model: this.model,
      dimensions: this.dimensions,
      embeddings,
    };
  }

  private readVector(vector: unknown): number[] {
    if (
      !Array.isArray(vector) ||
      vector.some((value) => typeof value !== 'number' || !Number.isFinite(value))
    ) {
      throw new ProviderError(
        'Ollama returned an invalid embedding response',
        'PROVIDER_ERROR',
        502,
      );
    }
    if (vector.length !== this.dimensions) {
      throw new ProviderError(
        `Embedding dimension mismatch: expected ${this.dimensions}, got ${vector.length}`,
        'PROVIDER_ERROR',
        502,
      );
    }
    return vector;
  }
}
