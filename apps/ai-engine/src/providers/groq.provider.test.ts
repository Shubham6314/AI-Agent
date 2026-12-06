import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { ProviderError } from './errors';
import { GroqProvider, type GroqSdkClient } from './groq.provider';

function mockClient(
  impl: GroqSdkClient['chat']['completions']['create'],
): GroqSdkClient {
  return {
    chat: {
      completions: {
        create: impl,
      },
    },
  };
}

describe('GroqProvider', () => {
  it('returns text and usage metadata on success', async () => {
    let seenMessages: unknown;
    let seenResponseFormat: unknown;
    const provider = new GroqProvider({
      apiKey: 'test-key',
      model: 'llama-3.3-70b-versatile',
      timeoutMs: 1000,
      client: mockClient(async (params) => {
        seenMessages = params.messages;
        seenResponseFormat = params.response_format;
        return {
          choices: [{ message: { content: 'NestJS is a Node.js framework.' } }],
          usage: { prompt_tokens: 10, completion_tokens: 20 },
        };
      }),
    });

    const result = await provider.generateText({
      message: 'Explain NestJS',
      systemInstruction: 'Be concise.',
    });
    assert.equal(result.provider, 'groq');
    assert.equal(result.model, 'llama-3.3-70b-versatile');
    assert.match(result.text, /NestJS/);
    assert.equal(result.usage.inputTokens, 10);
    assert.equal(result.usage.outputTokens, 20);
    assert.equal(seenResponseFormat, undefined);
    assert.deepEqual(seenMessages, [
      { role: 'system', content: 'Be concise.' },
      { role: 'user', content: 'Explain NestJS' },
    ]);
  });

  it('passes response_format json_object when requested', async () => {
    let seenResponseFormat: unknown;
    const provider = new GroqProvider({
      apiKey: 'test-key',
      model: 'llama-3.3-70b-versatile',
      timeoutMs: 1000,
      client: mockClient(async (params) => {
        seenResponseFormat = params.response_format;
        return {
          choices: [{ message: { content: '{"ok":true}' } }],
        };
      }),
    });

    const result = await provider.generateText({
      message: 'Return JSON',
      responseFormat: 'json_object',
    });
    assert.equal(result.text, '{"ok":true}');
    assert.deepEqual(seenResponseFormat, { type: 'json_object' });
  });

  it('fails when API key is missing', () => {
    assert.throws(
      () =>
        new GroqProvider({
          apiKey: '',
          model: 'llama-3.3-70b-versatile',
          timeoutMs: 1000,
          client: mockClient(async () => ({ choices: [{ message: { content: 'x' } }] })),
        }),
      (error: unknown) => {
        assert.ok(error instanceof ProviderError);
        assert.equal(error.code, 'PROVIDER_NOT_CONFIGURED');
        return true;
      },
    );
  });

  it('maps invalid credentials without leaking the key', async () => {
    const provider = new GroqProvider({
      apiKey: 'secret-groq-key',
      model: 'llama-3.3-70b-versatile',
      timeoutMs: 1000,
      client: mockClient(async () => {
        const error = new Error('Invalid API Key') as Error & { status?: number };
        error.status = 401;
        throw error;
      }),
    });

    await assert.rejects(
      () => provider.generateText({ message: 'Hi' }),
      (error: unknown) => {
        assert.ok(error instanceof ProviderError);
        assert.equal(error.code, 'PROVIDER_AUTH');
        assert.equal(error.message.includes('secret-groq-key'), false);
        return true;
      },
    );
  });

  it('maps rate-limit responses', async () => {
    const provider = new GroqProvider({
      apiKey: 'test-key',
      model: 'llama-3.3-70b-versatile',
      timeoutMs: 1000,
      client: mockClient(async () => {
        const error = new Error('Rate limit exceeded') as Error & { status?: number };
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

  it('maps invalid model errors', async () => {
    const provider = new GroqProvider({
      apiKey: 'test-key',
      model: 'not-a-real-model',
      timeoutMs: 1000,
      client: mockClient(async () => {
        const error = new Error('The model `not-a-real-model` does not exist') as Error & {
          status?: number;
        };
        error.status = 400;
        throw error;
      }),
    });

    await assert.rejects(
      () => provider.generateText({ message: 'Hi' }),
      (error: unknown) => {
        assert.ok(error instanceof ProviderError);
        assert.equal(error.code, 'PROVIDER_ERROR');
        assert.equal(error.statusHint, 400);
        return true;
      },
    );
  });

  it('rejects empty model responses', async () => {
    const provider = new GroqProvider({
      apiKey: 'test-key',
      model: 'llama-3.3-70b-versatile',
      timeoutMs: 1000,
      client: mockClient(async () => ({
        choices: [{ message: { content: '   ' } }],
      })),
    });

    await assert.rejects(
      () => provider.generateText({ message: 'Hi' }),
      (error: unknown) => {
        assert.ok(error instanceof ProviderError);
        assert.equal(error.code, 'PROVIDER_ERROR');
        return true;
      },
    );
  });
});
