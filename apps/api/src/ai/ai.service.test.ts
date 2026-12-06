import assert from 'node:assert/strict';
import {
  BadRequestException,
  GatewayTimeoutException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { describe, it } from 'node:test';
import {
  AiEngineClient,
  AiEngineRequestError,
  AiEngineUnavailableError,
} from '../ai-engine/ai-engine.client';
import { AiService } from './ai.service';

describe('AiService', () => {
  it('rejects empty messages before calling the AI engine', async () => {
    const client = {
      generateText: async () => {
        throw new Error('should not be called');
      },
    } as unknown as AiEngineClient;

    const service = new AiService(client);
    await assert.rejects(
      () => service.chat({ message: '  ' }),
      (error: unknown) => error instanceof BadRequestException,
    );
  });

  it('returns provider response on success', async () => {
    const client = {
      generateText: async () => ({
        provider: 'gemini',
        model: 'gemini-3.8-flash',
        text: 'Hello from Gemini',
        usage: { inputTokens: 3, outputTokens: 4 },
      }),
    } as unknown as AiEngineClient;

    const service = new AiService(client);
    const result = await service.chat({ message: 'Hi' });
    assert.equal(result.text, 'Hello from Gemini');
  });

  it('maps unavailable AI engine errors', async () => {
    const client = {
      generateText: async () => {
        throw new AiEngineUnavailableError('AI engine is unavailable');
      },
    } as unknown as AiEngineClient;

    const service = new AiService(client);
    await assert.rejects(
      () => service.chat({ message: 'Hi' }),
      (error: unknown) => error instanceof ServiceUnavailableException,
    );
  });

  it('maps AI engine timeouts', async () => {
    const client = {
      generateText: async () => {
        throw new AiEngineUnavailableError('AI engine timed out after 20ms');
      },
    } as unknown as AiEngineClient;

    const service = new AiService(client);
    await assert.rejects(
      () => service.chat({ message: 'Hi' }),
      (error: unknown) => error instanceof GatewayTimeoutException,
    );
  });

  it('maps upstream validation failures', async () => {
    const client = {
      generateText: async () => {
        throw new AiEngineRequestError('message must not be empty', 400);
      },
    } as unknown as AiEngineClient;

    const service = new AiService(client);
    await assert.rejects(
      () => service.chat({ message: 'Hi' }),
      (error: unknown) => error instanceof BadRequestException,
    );
  });
});
