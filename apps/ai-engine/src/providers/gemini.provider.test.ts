import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { ProviderError } from './errors';
import { GeminiProvider, type GeminiSdkClient } from './gemini.provider';

function mockClient(
  impl: GeminiSdkClient['models']['generateContent'],
): GeminiSdkClient {
  return {
    models: {
      generateContent: impl,
    },
  };
}

describe('GeminiProvider', () => {
  it('returns text and usage metadata on success', async () => {
    let seenConfig: unknown;
    const provider = new GeminiProvider({
      apiKey: 'test-key',
      model: 'gemini-3.8-flash',
      timeoutMs: 1000,
      client: mockClient(async (params) => {
        seenConfig = params.config;
        return {
          text: 'NestJS is a Node.js framework.',
          usageMetadata: {
            promptTokenCount: 12,
            candidatesTokenCount: 34,
          },
        };
      }),
    });

    const result = await provider.generateText({ message: 'Explain NestJS' });
    assert.equal(result.provider, 'gemini');
    assert.equal(result.model, 'gemini-3.8-flash');
    assert.match(result.text, /NestJS/);
    assert.equal(result.usage.inputTokens, 12);
    assert.equal(result.usage.outputTokens, 34);
    assert.equal(
      (seenConfig as { responseMimeType?: string } | undefined)?.responseMimeType,
      undefined,
    );
  });

  it('sets responseMimeType application/json when json_object is requested', async () => {
    let seenConfig: { responseMimeType?: string } | undefined;
    const provider = new GeminiProvider({
      apiKey: 'test-key',
      model: 'gemini-3.8-flash',
      timeoutMs: 1000,
      client: mockClient(async (params) => {
        seenConfig = params.config;
        return { text: '{"ok":true}' };
      }),
    });

    const result = await provider.generateText({
      message: 'Return JSON',
      responseFormat: 'json_object',
    });
    assert.equal(result.text, '{"ok":true}');
    assert.equal(seenConfig?.responseMimeType, 'application/json');
  });

  it('omits usage tokens when provider metadata is absent', async () => {
    const provider = new GeminiProvider({
      apiKey: 'test-key',
      model: 'gemini-3.8-flash',
      timeoutMs: 1000,
      client: mockClient(async () => ({ text: 'Hello' })),
    });

    const result = await provider.generateText({ message: 'Hi' });
    assert.equal(result.usage.inputTokens, undefined);
    assert.equal(result.usage.outputTokens, undefined);
  });

  it('fails when API key is missing', () => {
    assert.throws(
      () =>
        new GeminiProvider({
          apiKey: '',
          model: 'gemini-3.8-flash',
          timeoutMs: 1000,
          client: mockClient(async () => ({ text: 'nope' })),
        }),
      (error: unknown) => {
        assert.ok(error instanceof ProviderError);
        assert.equal(error.code, 'PROVIDER_NOT_CONFIGURED');
        return true;
      },
    );
  });

  it('maps invalid credentials', async () => {
    const provider = new GeminiProvider({
      apiKey: 'bad-key',
      model: 'gemini-3.8-flash',
      timeoutMs: 1000,
      client: mockClient(async () => {
        const error = new Error('API key not valid') as Error & { status?: number };
        error.status = 401;
        throw error;
      }),
    });

    await assert.rejects(
      () => provider.generateText({ message: 'Hi' }),
      (error: unknown) => {
        assert.ok(error instanceof ProviderError);
        assert.equal(error.code, 'PROVIDER_AUTH');
        assert.equal(error.message.includes('bad-key'), false);
        return true;
      },
    );
  });

  it('maps rate-limit responses', async () => {
    const provider = new GeminiProvider({
      apiKey: 'test-key',
      model: 'gemini-3.8-flash',
      timeoutMs: 1000,
      client: mockClient(async () => {
        const error = new Error('RESOURCE_EXHAUSTED') as Error & { status?: number };
        error.status = 429;
        throw error;
      }),
    });

    await assert.rejects(
      () => provider.generateText({ message: 'Hi' }),
      (error: unknown) => {
        assert.ok(error instanceof ProviderError);
        assert.equal(error.code, 'PROVIDER_RATE_LIMIT');
        return true;
      },
    );
  });

  it('maps provider timeouts', async () => {
    const provider = new GeminiProvider({
      apiKey: 'test-key',
      model: 'gemini-3.8-flash',
      timeoutMs: 1000,
      client: mockClient(async () => {
        const error = new Error('Request timed out');
        error.name = 'AbortError';
        throw error;
      }),
    });

    await assert.rejects(
      () => provider.generateText({ message: 'Hi' }),
      (error: unknown) => {
        assert.ok(error instanceof ProviderError);
        assert.equal(error.code, 'PROVIDER_TIMEOUT');
        return true;
      },
    );
  });
});
