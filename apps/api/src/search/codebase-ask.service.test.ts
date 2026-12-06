import assert from 'node:assert/strict';
import { BadRequestException } from '@nestjs/common';
import { describe, it } from 'node:test';
import { AiEngineClient } from '../ai-engine/ai-engine.client';
import { CodebaseAskService } from './codebase-ask.service';
import { SemanticSearchService } from './semantic-search.service';

describe('CodebaseAskService', () => {
  it('rejects invalid questions', async () => {
    const service = new CodebaseAskService({} as SemanticSearchService, {} as AiEngineClient);
    await assert.rejects(
      () => service.ask('w1', { question: '   ' }),
      (error: unknown) => error instanceof BadRequestException,
    );
  });

  it('returns insufficient context when search finds nothing', async () => {
    const search = {
      search: async () => ({ results: [] }),
    } as unknown as SemanticSearchService;
    const aiEngine = {
      generateCodebaseAnswer: async () => {
        throw new Error('should not call Gemini');
      },
    } as unknown as AiEngineClient;

    const service = new CodebaseAskService(search, aiEngine);
    const result = await service.ask('w1', { question: 'Where is auth?' });
    assert.equal(result.insufficientContext, true);
    assert.equal(result.sources.length, 0);
    assert.match(result.answer, /enough relevant indexed code/i);
  });

  it('filters weak matches and skips Gemini when none remain', async () => {
    const search = {
      search: async () => ({
        results: [
          {
            filePath: 'src/a.ts',
            language: 'TypeScript',
            startLine: 1,
            endLine: 2,
            content: 'x',
            similarity: 0.05,
          },
        ],
      }),
    } as unknown as SemanticSearchService;
    const aiEngine = {
      generateCodebaseAnswer: async () => {
        throw new Error('should not call Gemini');
      },
    } as unknown as AiEngineClient;

    const service = new CodebaseAskService(search, aiEngine);
    const result = await service.ask('w1', { question: 'auth?' });
    assert.equal(result.insufficientContext, true);
  });

  it('grounds answers with retrieved sources', async () => {
    const search = {
      search: async () => ({
        results: [
          {
            filePath: 'src/auth/auth.service.ts',
            language: 'TypeScript',
            startLine: 10,
            endLine: 45,
            content: 'class AuthService {}',
            similarity: 0.88,
          },
        ],
      }),
    } as unknown as SemanticSearchService;

    let ragRequest: unknown;
    const aiEngine = {
      generateCodebaseAnswer: async (request: unknown) => {
        ragRequest = request;
        return {
          provider: 'gemini',
          model: 'gemini-test',
          answer: 'Authentication lives in AuthService.',
        };
      },
    } as unknown as AiEngineClient;

    const service = new CodebaseAskService(search, aiEngine);
    const result = await service.ask('w1', { question: 'Where is authentication implemented?' });
    assert.equal(result.insufficientContext, false);
    assert.equal(result.answer, 'Authentication lives in AuthService.');
    assert.deepEqual(result.sources, [
      { filePath: 'src/auth/auth.service.ts', startLine: 10, endLine: 45 },
    ]);
    assert.equal(
      (ragRequest as { contexts: Array<{ filePath: string }> }).contexts[0]?.filePath,
      'src/auth/auth.service.ts',
    );
  });
});
