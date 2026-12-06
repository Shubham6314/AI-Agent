import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { ProviderError } from './errors';
import type { OllamaFetch } from './ollama-http';
import { OllamaProvider } from './ollama.provider';

function jsonResponse(status: number, body: unknown): Awaited<ReturnType<OllamaFetch>> {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  };
}

describe('OllamaProvider', () => {
  it('returns chat text for system and user messages', async () => {
    let seenUrl = '';
    let seenBody: Record<string, unknown> | undefined;
    const fetchImpl: OllamaFetch = async (url, init) => {
      seenUrl = url;
      seenBody = JSON.parse(init.body) as Record<string, unknown>;
      assert.equal(init.method, 'POST');
      assert.equal(init.headers['Content-Type'], 'application/json');
      assert.ok(init.signal);
      return jsonResponse(200, {
        model: 'qwen2.5-coder:1.5b',
        message: { role: 'assistant', content: '  NestJS is a Node.js framework.  ' },
        prompt_eval_count: 11,
        eval_count: 22,
      });
    };

    const provider = new OllamaProvider({
      baseUrl: 'http://127.0.0.1:11434/',
      model: 'qwen2.5-coder:1.5b',
      timeoutMs: 1500,
      fetchImpl,
    });

    const result = await provider.generateText({
      systemInstruction: 'Be concise.',
      message: 'Explain NestJS',
    });

    assert.equal(seenUrl, 'http://127.0.0.1:11434/api/chat');
    assert.equal(seenBody?.model, 'qwen2.5-coder:1.5b');
    assert.equal(seenBody?.stream, false);
    assert.equal(seenBody?.format, undefined);
    assert.deepEqual(seenBody?.messages, [
      { role: 'system', content: 'Be concise.' },
      { role: 'user', content: 'Explain NestJS' },
    ]);
    assert.equal(result.provider, 'ollama');
    assert.equal(result.model, 'qwen2.5-coder:1.5b');
    assert.equal(result.text, 'NestJS is a Node.js framework.');
    assert.equal(result.usage.inputTokens, 11);
    assert.equal(result.usage.outputTokens, 22);
  });

  it('passes format json when json_object response is requested', async () => {
    let seenBody: Record<string, unknown> | undefined;
    const fetchImpl: OllamaFetch = async (_url, init) => {
      seenBody = JSON.parse(init.body) as Record<string, unknown>;
      return jsonResponse(200, {
        message: { role: 'assistant', content: '{"ok":true}' },
      });
    };

    const provider = new OllamaProvider({
      baseUrl: 'http://127.0.0.1:11434',
      model: 'qwen2.5-coder:1.5b',
      timeoutMs: 1500,
      fetchImpl,
    });

    const result = await provider.generateText({
      message: 'Return JSON',
      responseFormat: 'json_object',
    });

    assert.equal(seenBody?.format, 'json');
    assert.equal(result.text, '{"ok":true}');
  });

  it('maps connection failures without falling back or leaking secrets', async () => {
    const fetchImpl: OllamaFetch = async () => {
      const error = new TypeError('fetch failed') as TypeError & { cause?: unknown };
      error.cause = { code: 'ECONNREFUSED' };
      throw error;
    };
    const provider = new OllamaProvider({
      baseUrl: 'http://127.0.0.1:11434',
      model: 'qwen2.5-coder:1.5b',
      timeoutMs: 1000,
      fetchImpl,
    });

    await assert.rejects(
      () => provider.generateText({ message: 'Hi' }),
      (error: unknown) => {
        assert.ok(error instanceof ProviderError);
        assert.equal(error.code, 'PROVIDER_ERROR');
        assert.equal(error.statusHint, 503);
        assert.match(error.message, /Cannot connect to Ollama/);
        assert.doesNotMatch(error.message, /gemini|groq|api[_-]?key/i);
        return true;
      },
    );
  });

  it('maps a model-not-found response', async () => {
    const fetchImpl: OllamaFetch = async () =>
      jsonResponse(404, { error: "model 'missing:latest' not found key=supersecret" });
    const provider = new OllamaProvider({
      baseUrl: 'http://127.0.0.1:11434',
      model: 'qwen2.5-coder:1.5b',
      timeoutMs: 1000,
      fetchImpl,
    });

    await assert.rejects(
      () => provider.generateText({ message: 'Hi' }),
      (error: unknown) => {
        assert.ok(error instanceof ProviderError);
        assert.equal(error.code, 'PROVIDER_ERROR');
        assert.equal(error.statusHint, 404);
        assert.equal(error.message, 'Ollama model not found: qwen2.5-coder:1.5b');
        assert.doesNotMatch(error.message, /supersecret/);
        return true;
      },
    );
  });

  it('maps an aborted request to a timeout', async () => {
    const fetchImpl: OllamaFetch = async () => {
      const error = new Error('The operation was aborted');
      error.name = 'AbortError';
      throw error;
    };
    const provider = new OllamaProvider({
      baseUrl: 'http://127.0.0.1:11434',
      model: 'qwen2.5-coder:1.5b',
      timeoutMs: 25,
      fetchImpl,
    });

    await assert.rejects(
      () => provider.generateText({ message: 'Hi' }),
      (error: unknown) => {
        assert.ok(error instanceof ProviderError);
        assert.equal(error.code, 'PROVIDER_TIMEOUT');
        assert.equal(error.statusHint, 504);
        return true;
      },
    );
  });

  it('retries once when Ollama resets the chat connection mid-request', async () => {
    let calls = 0;
    const fetchImpl: OllamaFetch = async () => {
      calls += 1;
      if (calls === 1) {
        const error = new TypeError('fetch failed') as TypeError & { cause?: unknown };
        error.cause = { code: 'ECONNRESET' };
        throw error;
      }
      return jsonResponse(200, {
        message: { role: 'assistant', content: 'recovered' },
      });
    };
    const provider = new OllamaProvider({
      baseUrl: 'http://127.0.0.1:11434',
      model: 'qwen2.5-coder:1.5b',
      timeoutMs: 1000,
      fetchImpl,
    });

    const result = await provider.generateText({ message: 'Hi' });
    assert.equal(calls, 2);
    assert.equal(result.text, 'recovered');
  });

  it('maps exhausted chat ECONNRESET retries without the connect message', async () => {
    let calls = 0;
    const fetchImpl: OllamaFetch = async () => {
      calls += 1;
      const error = new TypeError('fetch failed') as TypeError & { cause?: unknown };
      error.cause = { code: 'ECONNRESET' };
      throw error;
    };
    const provider = new OllamaProvider({
      baseUrl: 'http://127.0.0.1:11434',
      model: 'qwen2.5-coder:1.5b',
      timeoutMs: 1000,
      fetchImpl,
    });

    await assert.rejects(
      () => provider.generateText({ message: 'Hi' }),
      (error: unknown) => {
        assert.ok(error instanceof ProviderError);
        assert.equal(error.statusHint, 502);
        assert.match(error.message, /closed the connection during the request/);
        return true;
      },
    );
    assert.equal(calls, 2);
  });
});
