import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { describe, it } from 'node:test';
import { AI_CHAT_MAX_MESSAGE_LENGTH } from '@devpilot/shared-types';
import { ProviderError } from '../providers/errors';
import type { TextGenerationProvider } from '../providers/types';
import { handleAiGenerate } from './http';

class FakeIncomingMessage extends EventEmitter {
  method = 'POST';
  constructor(private readonly payload: string) {
    super();
  }

  async *[Symbol.asyncIterator]() {
    yield Buffer.from(this.payload);
  }
}

function createResponse() {
  let statusCode = 0;
  let body = '';
  const res = {
    writeHead(code: number) {
      statusCode = code;
      return res;
    },
    end(payload?: string) {
      body = payload ?? '';
      return res;
    },
  };
  return {
    res: res as unknown as ServerResponse,
    get statusCode() {
      return statusCode;
    },
    get json() {
      return JSON.parse(body) as Record<string, unknown>;
    },
  };
}

describe('handleAiGenerate', () => {
  it('rejects empty messages', async () => {
    const req = new FakeIncomingMessage(JSON.stringify({ message: '   ' }));
    const fake = createResponse();
    await handleAiGenerate(req as unknown as IncomingMessage, fake.res);
    assert.equal(fake.statusCode, 400);
    assert.equal(fake.json.code, 'VALIDATION_FAILED');
  });

  it('rejects excessively long messages', async () => {
    const req = new FakeIncomingMessage(
      JSON.stringify({ message: 'a'.repeat(AI_CHAT_MAX_MESSAGE_LENGTH + 1) }),
    );
    const fake = createResponse();
    await handleAiGenerate(req as unknown as IncomingMessage, fake.res);
    assert.equal(fake.statusCode, 400);
    assert.equal(fake.json.code, 'VALIDATION_FAILED');
  });

  it('returns generated text from the provider', async () => {
    const provider: TextGenerationProvider = {
      name: 'gemini',
      async generateText() {
        return {
          provider: 'gemini',
          model: 'gemini-3.8-flash',
          text: 'NestJS is a progressive Node.js framework.',
          usage: { inputTokens: 5, outputTokens: 9 },
        };
      },
    };

    const req = new FakeIncomingMessage(JSON.stringify({ message: 'Explain NestJS' }));
    const fake = createResponse();
    await handleAiGenerate(req as unknown as IncomingMessage, fake.res, provider);
    assert.equal(fake.statusCode, 200);
    assert.equal(fake.json.provider, 'gemini');
    assert.equal(fake.json.model, 'gemini-3.8-flash');
    assert.match(String(fake.json.text), /NestJS/);
  });

  it('maps missing API key configuration safely', async () => {
    const provider: TextGenerationProvider = {
      name: 'gemini',
      async generateText() {
        throw new ProviderError(
          'GEMINI_API_KEY is not configured',
          'PROVIDER_NOT_CONFIGURED',
          503,
        );
      },
    };

    const req = new FakeIncomingMessage(JSON.stringify({ message: 'Hi' }));
    const fake = createResponse();
    await handleAiGenerate(req as unknown as IncomingMessage, fake.res, provider);
    assert.equal(fake.statusCode, 503);
    assert.equal(fake.json.code, 'PROVIDER_NOT_CONFIGURED');
    assert.equal(JSON.stringify(fake.json).includes('AIza'), false);
  });
});
