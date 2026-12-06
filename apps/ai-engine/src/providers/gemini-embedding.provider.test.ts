import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { ProviderError } from './errors';
import {
  GeminiEmbeddingProvider,
  type EmbedContentInput,
  type GeminiEmbeddingSdkClient,
} from './gemini-embedding.provider';

function mockClient(
  impl: GeminiEmbeddingSdkClient['models']['embedContent'],
): GeminiEmbeddingSdkClient {
  return { models: { embedContent: impl } };
}

function vector(n: number, fill = 0.1): number[] {
  return Array.from({ length: n }, () => fill);
}

describe('GeminiEmbeddingProvider', () => {
  it('returns one embedding per input in order', async () => {
    const seen: EmbedContentInput[][] = [];
    const provider = new GeminiEmbeddingProvider({
      apiKey: 'test-key',
      model: 'gemini-embedding-001',
      dimensions: 3,
      timeoutMs: 1000,
      client: mockClient(async (params) => {
        const contents = Array.isArray(params.contents) ? params.contents : [params.contents];
        seen.push(contents);
        const fills = [0.1, 0.2, 0.4];
        return {
          embeddings: contents.map((_, index) => ({
            values: vector(3, fills[index] ?? 0),
          })),
        };
      }),
    });

    const result = await provider.embedTexts({
      texts: ['alpha', 'beta', 'gamma'],
      taskType: 'RETRIEVAL_DOCUMENT',
    });
    assert.equal(result.embeddings.length, 3);
    assert.deepEqual(result.embeddings[0], [0.1, 0.1, 0.1]);
    assert.deepEqual(result.embeddings[1], [0.2, 0.2, 0.2]);
    assert.deepEqual(result.embeddings[2], [0.4, 0.4, 0.4]);
    assert.equal(seen[0]?.length, 3);
    assert.equal(seen[0]?.[0]?.parts[0]?.text, 'alpha');
  });

  it('falls back to per-text embeds when batch count mismatches', async () => {
    let calls = 0;
    const provider = new GeminiEmbeddingProvider({
      apiKey: 'test-key',
      model: 'gemini-embedding-001',
      dimensions: 2,
      timeoutMs: 1000,
      maxRetries: 0,
      client: mockClient(async (params) => {
        calls += 1;
        const contents = Array.isArray(params.contents) ? params.contents : [params.contents];
        if (contents.length > 1) {
          return { embeddings: [{ values: vector(2, 0.9) }] };
        }
        return { embeddings: [{ values: vector(2, calls * 0.1) }] };
      }),
    });

    const result = await provider.embedTexts({
      texts: ['a', 'b'],
      taskType: 'RETRIEVAL_DOCUMENT',
    });
    assert.equal(result.embeddings.length, 2);
    assert.ok(calls >= 3);
  });

  it('throws when single-text embed still mismatches after fallback', async () => {
    const provider = new GeminiEmbeddingProvider({
      apiKey: 'test-key',
      model: 'gemini-embedding-001',
      dimensions: 2,
      timeoutMs: 1000,
      maxRetries: 0,
      client: mockClient(async () => ({
        embeddings: [],
      })),
    });

    await assert.rejects(
      () => provider.embedTexts({ texts: ['a', 'b'], taskType: 'RETRIEVAL_DOCUMENT' }),
      (error: unknown) => {
        assert.ok(error instanceof ProviderError);
        assert.match(error.message, /Expected 1 embedding, received 0/);
        return true;
      },
    );
  });

  it('rejects dimension mismatches', async () => {
    const provider = new GeminiEmbeddingProvider({
      apiKey: 'test-key',
      model: 'gemini-embedding-001',
      dimensions: 768,
      timeoutMs: 1000,
      maxRetries: 0,
      client: mockClient(async () => ({
        embeddings: [{ values: [1, 2, 3] }],
      })),
    });

    await assert.rejects(
      () => provider.embedTexts({ texts: ['a'], taskType: 'RETRIEVAL_DOCUMENT' }),
      (error: unknown) => {
        assert.ok(error instanceof ProviderError);
        assert.match(error.message, /dimension/i);
        return true;
      },
    );
  });

  it('retries rate limits then succeeds', async () => {
    let attempts = 0;
    const provider = new GeminiEmbeddingProvider({
      apiKey: 'test-key',
      model: 'gemini-embedding-001',
      dimensions: 2,
      timeoutMs: 1000,
      maxRetries: 3,
      baseDelayMs: 1,
      maxDelayMs: 5,
      client: mockClient(async () => {
        attempts += 1;
        if (attempts < 3) {
          const error = new Error('RESOURCE_EXHAUSTED rate limit') as Error & { status?: number };
          error.status = 429;
          throw error;
        }
        return { embeddings: [{ values: vector(2) }] };
      }),
    });

    const result = await provider.embedTexts({
      texts: ['ok'],
      taskType: 'RETRIEVAL_DOCUMENT',
    });
    assert.equal(result.embeddings.length, 1);
    assert.equal(attempts, 3);
  });

  it('exhausts retries on persistent rate limits', async () => {
    let attempts = 0;
    const provider = new GeminiEmbeddingProvider({
      apiKey: 'test-key',
      model: 'gemini-embedding-001',
      dimensions: 2,
      timeoutMs: 1000,
      maxRetries: 2,
      baseDelayMs: 1,
      maxDelayMs: 5,
      client: mockClient(async () => {
        attempts += 1;
        const error = new Error('rate limit') as Error & { status?: number };
        error.status = 429;
        throw error;
      }),
    });

    await assert.rejects(
      () => provider.embedTexts({ texts: ['a'], taskType: 'RETRIEVAL_DOCUMENT' }),
      (error: unknown) => {
        assert.ok(error instanceof ProviderError);
        assert.equal(error.code, 'PROVIDER_RATE_LIMIT');
        return true;
      },
    );
    assert.equal(attempts, 3);
  });

  it('does not retry permanent authentication failures', async () => {
    let attempts = 0;
    const provider = new GeminiEmbeddingProvider({
      apiKey: 'test-key',
      model: 'gemini-embedding-001',
      dimensions: 2,
      timeoutMs: 1000,
      maxRetries: 4,
      client: mockClient(async () => {
        attempts += 1;
        const error = new Error('API key not valid') as Error & { status?: number };
        error.status = 401;
        throw error;
      }),
    });

    await assert.rejects(
      () => provider.embedTexts({ texts: ['a'], taskType: 'RETRIEVAL_DOCUMENT' }),
      (error: unknown) => {
        assert.ok(error instanceof ProviderError);
        assert.equal(error.code, 'PROVIDER_AUTH');
        assert.equal(JSON.stringify(error).includes('test-key'), false);
        return true;
      },
    );
    assert.equal(attempts, 1);
  });

  it('retries HTTP 503 then succeeds', async () => {
    let attempts = 0;
    const provider = new GeminiEmbeddingProvider({
      apiKey: 'test-key',
      model: 'gemini-embedding-001',
      dimensions: 2,
      timeoutMs: 1000,
      maxRetries: 2,
      baseDelayMs: 1,
      maxDelayMs: 5,
      client: mockClient(async () => {
        attempts += 1;
        if (attempts === 1) {
          const error = new Error('unavailable') as Error & { status?: number };
          error.status = 503;
          throw error;
        }
        return { embeddings: [{ values: vector(2) }] };
      }),
    });

    const result = await provider.embedTexts({
      texts: ['ok'],
      taskType: 'RETRIEVAL_DOCUMENT',
    });
    assert.equal(result.embeddings.length, 1);
    assert.equal(attempts, 2);
  });
});
