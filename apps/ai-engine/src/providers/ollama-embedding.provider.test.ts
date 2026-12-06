import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { ProviderError } from './errors';
import { OllamaEmbeddingProvider } from './ollama-embedding.provider';
import type { OllamaFetch } from './ollama-http';

const DIMENSIONS = 768;

function vector(fill: number): number[] {
  return Array.from({ length: DIMENSIONS }, () => fill);
}

function jsonResponse(status: number, body: unknown): Awaited<ReturnType<OllamaFetch>> {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  };
}

describe('OllamaEmbeddingProvider', () => {
  it('embeds one input and omits Gemini task types', async () => {
    let seenBody: Record<string, unknown> | undefined;
    const fetchImpl: OllamaFetch = async (url, init) => {
      assert.equal(url, 'http://127.0.0.1:11434/api/embed');
      seenBody = JSON.parse(init.body) as Record<string, unknown>;
      return jsonResponse(200, {
        model: 'embeddinggemma-2:latest',
        embeddings: [vector(0.1)],
      });
    };

    const provider = new OllamaEmbeddingProvider({
      baseUrl: 'http://127.0.0.1:11434',
      model: 'embeddinggemma-2:latest',
      dimensions: DIMENSIONS,
      timeoutMs: 1000,
      fetchImpl,
    });

    const result = await provider.embedTexts({
      texts: ['alpha'],
      taskType: 'RETRIEVAL_DOCUMENT',
    });

    assert.deepEqual(seenBody, {
      model: 'embeddinggemma-2:latest',
      input: ['alpha'],
    });
    assert.equal(JSON.stringify(seenBody).includes('RETRIEVAL_DOCUMENT'), false);
    assert.equal('taskType' in (seenBody ?? {}), false);
    assert.equal(result.provider, 'ollama');
    assert.equal(result.model, 'embeddinggemma-2:latest');
    assert.equal(result.dimensions, DIMENSIONS);
    assert.equal(result.embeddings.length, 1);
    assert.equal(result.embeddings[0]?.length, DIMENSIONS);
    assert.equal(result.embeddings[0]?.[0], 0.1);
  });

  it('embeds a batch in order and still omits task types', async () => {
    let seenBody: Record<string, unknown> | undefined;
    const fetchImpl: OllamaFetch = async (_url, init) => {
      seenBody = JSON.parse(init.body) as Record<string, unknown>;
      return jsonResponse(200, {
        model: 'embeddinggemma-2:latest',
        embeddings: [vector(0.2), vector(0.3)],
      });
    };

    const provider = new OllamaEmbeddingProvider({
      baseUrl: 'http://127.0.0.1:11434',
      model: 'embeddinggemma-2:latest',
      dimensions: DIMENSIONS,
      timeoutMs: 1000,
      fetchImpl,
    });

    const result = await provider.embedTexts({
      texts: ['first', 'second'],
      taskType: 'CODE_RETRIEVAL_QUERY',
    });

    assert.deepEqual(seenBody?.input, ['first', 'second']);
    assert.equal(JSON.stringify(seenBody).includes('CODE_RETRIEVAL_QUERY'), false);
    assert.equal(result.embeddings.length, 2);
    assert.equal(result.embeddings[0]?.[0], 0.2);
    assert.equal(result.embeddings[1]?.[0], 0.3);
    assert.equal(result.embeddings[0]?.length, DIMENSIONS);
    assert.equal(result.embeddings[1]?.length, DIMENSIONS);
  });

  it('rejects vectors that are not 768 dimensions', async () => {
    const fetchImpl: OllamaFetch = async () =>
      jsonResponse(200, {
        embeddings: [Array.from({ length: 3 }, () => 0.5)],
      });
    const provider = new OllamaEmbeddingProvider({
      baseUrl: 'http://127.0.0.1:11434',
      model: 'embeddinggemma-2:latest',
      dimensions: DIMENSIONS,
      timeoutMs: 1000,
      fetchImpl,
    });

    await assert.rejects(
      () => provider.embedTexts({ texts: ['alpha'], taskType: 'RETRIEVAL_DOCUMENT' }),
      (error: unknown) => {
        assert.ok(error instanceof ProviderError);
        assert.equal(error.code, 'PROVIDER_ERROR');
        assert.match(error.message, /expected 768, got 3/);
        return true;
      },
    );
  });

  it('rejects empty embedding input before calling Ollama', async () => {
    const fetchImpl: OllamaFetch = async () => {
      throw new Error('should not call Ollama');
    };
    const provider = new OllamaEmbeddingProvider({
      baseUrl: 'http://127.0.0.1:11434',
      model: 'embeddinggemma-2:latest',
      dimensions: DIMENSIONS,
      timeoutMs: 1000,
      fetchImpl,
    });

    await assert.rejects(
      () => provider.embedTexts({ texts: [], taskType: 'RETRIEVAL_DOCUMENT' }),
      (error: unknown) => {
        assert.ok(error instanceof ProviderError);
        assert.equal(error.statusHint, 400);
        assert.match(error.message, /must not be empty/);
        return true;
      },
    );
  });

  it('rejects an invalid embedding payload', async () => {
    const fetchImpl: OllamaFetch = async () =>
      jsonResponse(200, { model: 'embeddinggemma-2:latest' });
    const provider = new OllamaEmbeddingProvider({
      baseUrl: 'http://127.0.0.1:11434',
      model: 'embeddinggemma-2:latest',
      dimensions: DIMENSIONS,
      timeoutMs: 1000,
      fetchImpl,
    });

    await assert.rejects(
      () => provider.embedTexts({ texts: ['alpha'], taskType: 'RETRIEVAL_DOCUMENT' }),
      (error: unknown) => {
        assert.ok(error instanceof ProviderError);
        assert.match(error.message, /invalid embedding response/);
        return true;
      },
    );
  });

  it('maps embedding connection failures', async () => {
    const fetchImpl: OllamaFetch = async () => {
      const error = new TypeError('fetch failed') as TypeError & { cause?: unknown };
      error.cause = { code: 'ECONNREFUSED' };
      throw error;
    };
    const provider = new OllamaEmbeddingProvider({
      baseUrl: 'http://127.0.0.1:11434',
      model: 'embeddinggemma-2:latest',
      dimensions: DIMENSIONS,
      timeoutMs: 1000,
      fetchImpl,
    });

    await assert.rejects(
      () => provider.embedTexts({ texts: ['alpha'], taskType: 'CODE_RETRIEVAL_QUERY' }),
      (error: unknown) => {
        assert.ok(error instanceof ProviderError);
        assert.equal(error.statusHint, 503);
        assert.match(error.message, /Cannot connect to Ollama/);
        return true;
      },
    );
  });

  it('maps embedding ECONNRESET without retrying', async () => {
    let calls = 0;
    const fetchImpl: OllamaFetch = async () => {
      calls += 1;
      const error = new TypeError('fetch failed') as TypeError & { cause?: unknown };
      error.cause = { code: 'ECONNRESET' };
      throw error;
    };
    const provider = new OllamaEmbeddingProvider({
      baseUrl: 'http://127.0.0.1:11434',
      model: 'embeddinggemma-2:latest',
      dimensions: DIMENSIONS,
      timeoutMs: 1000,
      fetchImpl,
    });

    await assert.rejects(
      () => provider.embedTexts({ texts: ['alpha'], taskType: 'CODE_RETRIEVAL_QUERY' }),
      (error: unknown) => {
        assert.ok(error instanceof ProviderError);
        assert.equal(error.statusHint, 502);
        assert.match(error.message, /closed the connection during the request/);
        return true;
      },
    );
    assert.equal(calls, 1);
  });
});
