import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { ProviderError } from './errors';
import { postOllama, type OllamaFetch } from './ollama-http';

function jsonResponse(status: number, body: unknown): Awaited<ReturnType<OllamaFetch>> {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  };
}

function fetchFailed(code: string): TypeError {
  const error = new TypeError('fetch failed') as TypeError & { cause?: unknown };
  error.cause = { code };
  return error;
}

function baseOptions(overrides: Partial<Parameters<typeof postOllama>[0]> = {}) {
  return {
    fetchImpl: (async () => jsonResponse(200, { ok: true })) as OllamaFetch,
    baseUrl: 'http://127.0.0.1:11434',
    path: '/api/chat' as const,
    body: { model: 'qwen2.5-coder:1.5b', stream: false },
    timeoutMs: 1000,
    model: 'qwen2.5-coder:1.5b',
    failureMessage: 'AI provider failed to generate a response',
    resetRetryBackoffMs: 1,
    sleep: async () => undefined,
    ...overrides,
  };
}

describe('postOllama error mapping', () => {
  it('maps ECONNREFUSED to the existing cannot-connect contract', async () => {
    await assert.rejects(
      () =>
        postOllama(
          baseOptions({
            fetchImpl: async () => {
              throw fetchFailed('ECONNREFUSED');
            },
          }),
        ),
      (error: unknown) => {
        assert.ok(error instanceof ProviderError);
        assert.equal(error.code, 'PROVIDER_ERROR');
        assert.equal(error.statusHint, 503);
        assert.match(error.message, /Cannot connect to Ollama/);
        return true;
      },
    );
  });

  it('maps ECONNRESET to a mid-request closed-connection error', async () => {
    let calls = 0;
    await assert.rejects(
      () =>
        postOllama(
          baseOptions({
            fetchImpl: async () => {
              calls += 1;
              throw fetchFailed('ECONNRESET');
            },
          }),
        ),
      (error: unknown) => {
        assert.ok(error instanceof ProviderError);
        assert.equal(error.code, 'PROVIDER_ERROR');
        assert.equal(error.statusHint, 502);
        assert.match(error.message, /closed the connection during the request/);
        assert.doesNotMatch(error.message, /Cannot connect to Ollama/);
        return true;
      },
    );
    assert.equal(calls, 2);
  });

  it('maps AbortError to PROVIDER_TIMEOUT without retrying', async () => {
    let calls = 0;
    await assert.rejects(
      () =>
        postOllama(
          baseOptions({
            fetchImpl: async () => {
              calls += 1;
              const error = new Error('This operation was aborted');
              error.name = 'AbortError';
              throw error;
            },
          }),
        ),
      (error: unknown) => {
        assert.ok(error instanceof ProviderError);
        assert.equal(error.code, 'PROVIDER_TIMEOUT');
        assert.equal(error.statusHint, 504);
        return true;
      },
    );
    assert.equal(calls, 1);
  });

  it('does not retry HTTP upstream failures', async () => {
    let calls = 0;
    await assert.rejects(
      () =>
        postOllama(
          baseOptions({
            fetchImpl: async () => {
              calls += 1;
              return jsonResponse(500, { error: 'internal' });
            },
          }),
        ),
      (error: unknown) => {
        assert.ok(error instanceof ProviderError);
        assert.equal(error.statusHint, 502);
        assert.equal(error.message, 'AI provider failed to generate a response');
        return true;
      },
    );
    assert.equal(calls, 1);
  });

  it('does not retry malformed JSON payloads', async () => {
    let calls = 0;
    await assert.rejects(
      () =>
        postOllama(
          baseOptions({
            fetchImpl: async () => {
              calls += 1;
              return {
                ok: true,
                status: 200,
                json: async () => {
                  throw new SyntaxError('Unexpected token');
                },
              };
            },
          }),
        ),
      (error: unknown) => {
        assert.ok(error instanceof ProviderError);
        assert.match(error.message, /invalid response/);
        return true;
      },
    );
    assert.equal(calls, 1);
  });
});

describe('postOllama chat ECONNRESET retry', () => {
  it('retries /api/chat exactly once after ECONNRESET and succeeds', async () => {
    let calls = 0;
    let slept = 0;
    const payload = await postOllama(
      baseOptions({
        resetRetryBackoffMs: 17,
        sleep: async (ms) => {
          slept = ms;
        },
        fetchImpl: async () => {
          calls += 1;
          if (calls === 1) throw fetchFailed('ECONNRESET');
          return jsonResponse(200, { message: { content: 'ok' } });
        },
      }),
    );

    assert.equal(calls, 2);
    assert.equal(slept, 17);
    assert.deepEqual(payload, { message: { content: 'ok' } });
  });

  it('fails after one unsuccessful chat retry on repeated ECONNRESET', async () => {
    let calls = 0;
    await assert.rejects(
      () =>
        postOllama(
          baseOptions({
            fetchImpl: async () => {
              calls += 1;
              throw fetchFailed('ECONNRESET');
            },
          }),
        ),
      (error: unknown) => {
        assert.ok(error instanceof ProviderError);
        assert.match(error.message, /closed the connection during the request/);
        return true;
      },
    );
    assert.equal(calls, 2);
  });

  it('does not retry ECONNRESET on /api/embed', async () => {
    let calls = 0;
    await assert.rejects(
      () =>
        postOllama(
          baseOptions({
            path: '/api/embed',
            failureMessage: 'AI provider failed to generate embeddings',
            fetchImpl: async () => {
              calls += 1;
              throw fetchFailed('ECONNRESET');
            },
          }),
        ),
      (error: unknown) => {
        assert.ok(error instanceof ProviderError);
        assert.match(error.message, /closed the connection during the request/);
        return true;
      },
    );
    assert.equal(calls, 1);
  });

  it('does not retry ECONNREFUSED on /api/chat', async () => {
    let calls = 0;
    await assert.rejects(
      () =>
        postOllama(
          baseOptions({
            fetchImpl: async () => {
              calls += 1;
              throw fetchFailed('ECONNREFUSED');
            },
          }),
        ),
      (error: unknown) => {
        assert.ok(error instanceof ProviderError);
        assert.match(error.message, /Cannot connect to Ollama/);
        return true;
      },
    );
    assert.equal(calls, 1);
  });
});
