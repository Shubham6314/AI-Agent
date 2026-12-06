import assert from 'node:assert/strict';
import { BadRequestException, NotFoundException } from '@nestjs/common';
import { before, describe, it } from 'node:test';
import { AiEngineClient } from '../ai-engine/ai-engine.client';
import { CodeChunkRepository } from '../indexing/code-chunk.repository';
import { PrismaService } from '../prisma/prisma.service';
import { SemanticSearchService } from './semantic-search.service';

before(() => {
  process.env.DATABASE_URL ??=
    'postgresql://USER:PASSWORD@localhost:5432/devpilot_db?schema=public';
});

function vector(fill: number): number[] {
  return [fill, fill + 0.1, fill + 0.2];
}

describe('SemanticSearchService', () => {
  before(() => {
    process.env.EMBEDDING_MODEL = 'gemini-embedding-001';
    process.env.EMBEDDING_DIMENSIONS = '3';
  });

  it('rejects invalid requests', async () => {
    const service = new SemanticSearchService(
      { workspace: { findUnique: async () => ({ id: 'w1' }) } } as unknown as PrismaService,
      {} as AiEngineClient,
      {} as CodeChunkRepository,
    );
    await assert.rejects(
      () => service.search('w1', { query: '' }),
      (error: unknown) => error instanceof BadRequestException,
    );
  });

  it('rejects unknown workspaces', async () => {
    const service = new SemanticSearchService(
      { workspace: { findUnique: async () => null } } as unknown as PrismaService,
      {} as AiEngineClient,
      {} as CodeChunkRepository,
    );
    await assert.rejects(
      () => service.search('missing', { query: 'auth' }),
      (error: unknown) => error instanceof NotFoundException,
    );
  });

  it('returns empty results for workspaces without embeddings', async () => {
    const aiEngine = {
      embedTexts: async () => {
        throw new Error('should not embed');
      },
    } as unknown as AiEngineClient;
    const chunks = {
      countWithEmbedding: async () => 0,
      searchSimilar: async () => {
        throw new Error('should not search');
      },
    } as unknown as CodeChunkRepository;

    const service = new SemanticSearchService(
      { workspace: { findUnique: async () => ({ id: 'w1' }) } } as unknown as PrismaService,
      aiEngine,
      chunks,
    );
    const result = await service.search('w1', { query: 'auth' });
    assert.deepEqual(result.results, []);
  });

  it('embeds with CODE_RETRIEVAL_QUERY and ranks similar chunks', async () => {
    let taskType: string | undefined;
    let searchInput: unknown;
    const aiEngine = {
      embedTexts: async (request: { texts: string[]; taskType: string }) => {
        taskType = request.taskType;
        assert.deepEqual(request.texts, ['Where is auth?']);
        return {
          provider: 'gemini',
          model: 'gemini-embedding-001',
          dimensions: 3,
          embeddings: [vector(0.1)],
        };
      },
    } as unknown as AiEngineClient;

    const chunks = {
      countWithEmbedding: async () => 2,
      searchSimilar: async (input: unknown) => {
        searchInput = input;
        return [
          {
            filePath: 'src/auth/auth.service.ts',
            language: 'TypeScript',
            content: 'login()',
            startLine: 10,
            endLine: 20,
            similarity: 0.91,
          },
          {
            filePath: 'src/other.ts',
            language: 'TypeScript',
            content: 'noop',
            startLine: 1,
            endLine: 2,
            similarity: 0.4,
          },
        ];
      },
    } as unknown as CodeChunkRepository;

    const service = new SemanticSearchService(
      { workspace: { findUnique: async () => ({ id: 'w1' }) } } as unknown as PrismaService,
      aiEngine,
      chunks,
    );
    const result = await service.search('w1', { query: 'Where is auth?', topK: 5 });
    assert.equal(taskType, 'CODE_RETRIEVAL_QUERY');
    assert.equal(result.results.length, 2);
    assert.equal(result.results[0]?.filePath, 'src/auth/auth.service.ts');
    assert.equal(result.results[0]?.similarity, 0.91);
    assert.equal((searchInput as { workspaceId: string }).workspaceId, 'w1');
    assert.equal((searchInput as { topK: number }).topK, 5);
    assert.equal(
      (searchInput as { embeddingModel: string }).embeddingModel,
      'gemini-embedding-001',
    );
    assert.equal((searchInput as { embeddingDimensions: number }).embeddingDimensions, 3);
  });

  it('rejects topK above the maximum', async () => {
    const service = new SemanticSearchService(
      { workspace: { findUnique: async () => ({ id: 'w1' }) } } as unknown as PrismaService,
      {} as AiEngineClient,
      {} as CodeChunkRepository,
    );
    await assert.rejects(
      () => service.search('w1', { query: 'auth', topK: 11 }),
      (error: unknown) => error instanceof BadRequestException,
    );
  });
});
