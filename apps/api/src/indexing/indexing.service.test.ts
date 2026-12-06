import assert from 'node:assert/strict';
import { BadRequestException, NotFoundException } from '@nestjs/common';
import { before, describe, it } from 'node:test';
import { AiEngineClient, AiEngineRequestError } from '../ai-engine/ai-engine.client';
import { PrismaService } from '../prisma/prisma.service';
import { CodeChunkRepository } from './code-chunk.repository';
import { IndexingService } from './indexing.service';

before(() => {
  process.env.DATABASE_URL ??=
    'postgresql://USER:PASSWORD@localhost:5432/devpilot_db?schema=public';
  process.env.EMBEDDING_MODEL = 'gemini-embedding-001';
  process.env.EMBEDDING_DIMENSIONS = '768';
  process.env.INDEX_EMBED_BATCH_SIZE = '8';
  process.env.INDEX_EMBED_BATCH_DELAY_MS = '0';
});

function basePrisma(updates: unknown[] = []) {
  return {
    workspace: {
      findUnique: async () => ({
        id: 'w1',
        rootPath: 'D:\\projects\\demo',
        indexStatus: 'NEVER_INDEXED',
        lastIndexedAt: null,
        indexError: null,
        indexStats: null,
      }),
      update: async ({ data }: { data: unknown }) => {
        updates.push(data);
        return {
          id: 'w1',
          indexStatus: (data as { indexStatus?: string }).indexStatus ?? 'SUCCEEDED',
          lastIndexedAt: new Date(),
          indexError: (data as { indexError?: string | null }).indexError ?? null,
          indexStats: (data as { indexStats?: unknown }).indexStats ?? null,
        };
      },
    },
  } as unknown as PrismaService;
}

describe('IndexingService', () => {
  it('rejects unknown workspaces', async () => {
    const prisma = {
      workspace: {
        findUnique: async () => null,
      },
    } as unknown as PrismaService;
    const service = new IndexingService(prisma, {} as AiEngineClient, {} as CodeChunkRepository);
    await assert.rejects(
      () => service.indexWorkspace('missing'),
      (error: unknown) => error instanceof NotFoundException,
    );
  });

  it('rejects workspaces without rootPath', async () => {
    const prisma = {
      workspace: {
        findUnique: async () => ({
          id: 'w1',
          rootPath: null,
          indexStatus: 'NEVER_INDEXED',
          lastIndexedAt: null,
          indexError: null,
          indexStats: null,
        }),
      },
    } as unknown as PrismaService;
    const service = new IndexingService(prisma, {} as AiEngineClient, {} as CodeChunkRepository);
    await assert.rejects(
      () => service.indexWorkspace('w1'),
      (error: unknown) => error instanceof BadRequestException,
    );
  });

  it('skips unchanged hashes and deletes stale files', async () => {
    const updates: unknown[] = [];
    const prisma = basePrisma(updates);

    const aiEngine = {
      enumerateIndexFiles: async () => ({
        rootPath: 'D:\\projects\\demo',
        files: [{ path: 'src/a.ts', language: 'TypeScript', sizeBytes: 10 }],
        truncated: false,
        warnings: [],
      }),
      chunkIndexFile: async () => ({
        filePath: 'src/a.ts',
        language: 'TypeScript',
        chunks: [
          {
            filePath: 'src/a.ts',
            language: 'TypeScript',
            chunkIndex: 0,
            content: ' const x = 1;',
            contentHash: 'hash-same',
            startLine: 1,
            endLine: 1,
          },
        ],
      }),
      embedTexts: async () => {
        throw new Error('should not embed unchanged chunk');
      },
    } as unknown as AiEngineClient;

    const chunks = {
      listHashes: async () => [
        {
          id: 'c1',
          filePath: 'src/a.ts',
          chunkIndex: 0,
          contentHash: 'hash-same',
          embeddingModel: 'gemini-embedding-001',
          embeddingDimensions: 768,
        },
        {
          id: 'old',
          filePath: 'src/gone.ts',
          chunkIndex: 0,
          contentHash: 'old',
          embeddingModel: 'gemini-embedding-001',
          embeddingDimensions: 768,
        },
      ],
      deleteStaleChunkIndexes: async () => 0,
      deleteMissingFiles: async (_workspaceId: string, keep: string[]) => {
        assert.deepEqual(keep, ['src/a.ts']);
        return 1;
      },
      upsertChunkWithEmbedding: async () => {
        throw new Error('should not upsert');
      },
    } as unknown as CodeChunkRepository;

    const service = new IndexingService(prisma, aiEngine, chunks);
    const result = await service.indexWorkspace('w1');
    assert.equal(result.indexStatus, 'SUCCEEDED');
    assert.equal(result.indexStats?.chunksSkipped, 1);
    assert.equal(result.indexStats?.chunksDeleted, 1);
    assert.equal(result.indexStats?.filesDiscovered, 1);
    assert.ok(updates.length >= 2);
  });

  it('re-indexes changed content hashes', async () => {
    const prisma = basePrisma();
    let embedded = false;
    const aiEngine = {
      enumerateIndexFiles: async () => ({
        rootPath: 'D:\\projects\\demo',
        files: [{ path: 'src/a.ts', language: 'TypeScript', sizeBytes: 10 }],
        truncated: false,
        warnings: [],
      }),
      chunkIndexFile: async () => ({
        filePath: 'src/a.ts',
        language: 'TypeScript',
        chunks: [
          {
            filePath: 'src/a.ts',
            language: 'TypeScript',
            chunkIndex: 0,
            content: 'const x = 2;',
            contentHash: 'hash-new',
            startLine: 1,
            endLine: 1,
          },
        ],
      }),
      embedTexts: async () => {
        embedded = true;
        return {
          provider: 'gemini',
          model: 'gemini-embedding-001',
          dimensions: 768,
          embeddings: [Array.from({ length: 768 }, () => 0.01)],
        };
      },
    } as unknown as AiEngineClient;

    const chunks = {
      listHashes: async () => [
        {
          id: 'c1',
          filePath: 'src/a.ts',
          chunkIndex: 0,
          contentHash: 'hash-old',
          embeddingModel: 'gemini-embedding-001',
          embeddingDimensions: 768,
        },
      ],
      deleteStaleChunkIndexes: async () => 0,
      deleteMissingFiles: async () => 0,
      upsertChunkWithEmbedding: async () => 'updated' as const,
    } as unknown as CodeChunkRepository;

    const service = new IndexingService(prisma, aiEngine, chunks);
    const result = await service.indexWorkspace('w1');
    assert.equal(embedded, true);
    assert.equal(result.indexStats?.chunksUpdated, 1);
    assert.equal(result.indexStatus, 'SUCCEEDED');
  });

  it('re-embeds unchanged content when the embedding model changes without deleting the row', async () => {
    const previousModel = process.env.EMBEDDING_MODEL;
    process.env.EMBEDDING_MODEL = 'embeddinggemma-2:latest';
    try {
      const prisma = basePrisma();
      let upsertModel: string | undefined;
      let staleKeep: number[] | undefined;
      let missingDeleted = 0;
      const aiEngine = {
        enumerateIndexFiles: async () => ({
          rootPath: 'D:\\projects\\demo',
          files: [{ path: 'src/a.ts', language: 'TypeScript', sizeBytes: 10 }],
          truncated: false,
          warnings: [],
        }),
        chunkIndexFile: async () => ({
          filePath: 'src/a.ts',
          language: 'TypeScript',
          chunks: [
            {
              filePath: 'src/a.ts',
              language: 'TypeScript',
              chunkIndex: 0,
              content: 'const x = 1;',
              contentHash: 'hash-same',
              startLine: 1,
              endLine: 1,
            },
          ],
        }),
        embedTexts: async () => ({
          provider: 'ollama',
          model: 'embeddinggemma-2:latest',
          dimensions: 768,
          embeddings: [Array.from({ length: 768 }, () => 0.25)],
        }),
      } as unknown as AiEngineClient;

      const chunks = {
        listHashes: async () => [
          {
            id: 'c1',
            filePath: 'src/a.ts',
            chunkIndex: 0,
            contentHash: 'hash-same',
            embeddingModel: 'gemini-embedding-001',
            embeddingDimensions: 768,
          },
        ],
        deleteStaleChunkIndexes: async (
          _workspaceId: string,
          _filePath: string,
          keep: number[],
        ) => {
          staleKeep = keep;
          return 0;
        },
        deleteMissingFiles: async () => {
          missingDeleted += 1;
          return 0;
        },
        upsertChunkWithEmbedding: async (input: { embeddingModel: string }) => {
          upsertModel = input.embeddingModel;
          return 'updated' as const;
        },
      } as unknown as CodeChunkRepository;

      const service = new IndexingService(prisma, aiEngine, chunks);
      const result = await service.indexWorkspace('w1');
      assert.equal(result.indexStatus, 'SUCCEEDED');
      assert.equal(result.indexStats?.chunksSkipped, 0);
      assert.equal(result.indexStats?.chunksUpdated, 1);
      assert.equal(result.indexStats?.chunksDeleted, 0);
      assert.equal(upsertModel, 'embeddinggemma-2:latest');
      assert.deepEqual(staleKeep, [0]);
      assert.equal(missingDeleted, 1);
    } finally {
      process.env.EMBEDDING_MODEL = previousModel;
    }
  });

  it('does not replace embeddings when the engine model does not match configuration', async () => {
    const previousModel = process.env.EMBEDDING_MODEL;
    process.env.EMBEDDING_MODEL = 'embeddinggemma-2:latest';
    try {
      const prisma = basePrisma();
      let upserted = false;
      let staleDeleted = false;
      const aiEngine = {
        enumerateIndexFiles: async () => ({
          rootPath: 'D:\\projects\\demo',
          files: [{ path: 'src/a.ts', language: 'TypeScript', sizeBytes: 10 }],
          truncated: false,
          warnings: [],
        }),
        chunkIndexFile: async () => ({
          filePath: 'src/a.ts',
          language: 'TypeScript',
          chunks: [
            {
              filePath: 'src/a.ts',
              language: 'TypeScript',
              chunkIndex: 0,
              content: 'const x = 1;',
              contentHash: 'hash-same',
              startLine: 1,
              endLine: 1,
            },
          ],
        }),
        embedTexts: async () => ({
          provider: 'gemini',
          model: 'gemini-embedding-001',
          dimensions: 768,
          embeddings: [Array.from({ length: 768 }, () => 0.25)],
        }),
      } as unknown as AiEngineClient;

      const chunks = {
        listHashes: async () => [
          {
            id: 'c1',
            filePath: 'src/a.ts',
            chunkIndex: 0,
            contentHash: 'hash-same',
            embeddingModel: 'gemini-embedding-001',
            embeddingDimensions: 768,
          },
        ],
        deleteStaleChunkIndexes: async () => {
          staleDeleted = true;
          return 1;
        },
        deleteMissingFiles: async () => 0,
        upsertChunkWithEmbedding: async () => {
          upserted = true;
          return 'updated' as const;
        },
      } as unknown as CodeChunkRepository;

      const service = new IndexingService(prisma, aiEngine, chunks);
      const result = await service.indexWorkspace('w1');
      assert.equal(result.indexStatus, 'FAILED');
      assert.equal(upserted, false);
      assert.equal(staleDeleted, false);
      assert.equal(result.indexStats?.chunksDeleted, 0);
      assert.ok(
        result.indexStats?.errors.some((line) => line.includes('Embedding model mismatch')),
      );
    } finally {
      process.env.EMBEDDING_MODEL = previousModel;
    }
  });

  it('marks PARTIAL when some files fail and preserves prior chunks', async () => {
    const updates: unknown[] = [];
    const prisma = basePrisma(updates);
    let deletedStaleForFailed = false;

    const aiEngine = {
      enumerateIndexFiles: async () => ({
        rootPath: 'D:\\projects\\demo',
        files: [
          { path: 'src/ok.ts', language: 'TypeScript', sizeBytes: 10 },
          { path: 'src/bad.ts', language: 'TypeScript', sizeBytes: 10 },
        ],
        truncated: false,
        warnings: [],
      }),
      chunkIndexFile: async ({ filePath }: { filePath: string }) => {
        if (filePath === 'src/bad.ts') {
          throw new AiEngineRequestError('AI provider rate limit exceeded', 429);
        }
        return {
          filePath,
          language: 'TypeScript',
          chunks: [
            {
              filePath,
              language: 'TypeScript',
              chunkIndex: 0,
              content: 'const ok = 1;',
              contentHash: 'hash-ok',
              startLine: 1,
              endLine: 1,
            },
          ],
        };
      },
      embedTexts: async () => ({
        provider: 'gemini',
        model: 'gemini-embedding-001',
        dimensions: 768,
        embeddings: [Array.from({ length: 768 }, () => 0.02)],
      }),
    } as unknown as AiEngineClient;

    const chunks = {
      listHashes: async () => [
        {
          id: 'prior-bad',
          filePath: 'src/bad.ts',
          chunkIndex: 0,
          contentHash: 'old-bad',
          embeddingModel: 'gemini-embedding-001',
          embeddingDimensions: 768,
        },
      ],
      deleteStaleChunkIndexes: async (_workspaceId: string, filePath: string) => {
        if (filePath === 'src/bad.ts') deletedStaleForFailed = true;
        return 0;
      },
      deleteMissingFiles: async (_workspaceId: string, keep: string[]) => {
        assert.deepEqual(keep, ['src/ok.ts', 'src/bad.ts']);
        return 0;
      },
      upsertChunkWithEmbedding: async () => 'created' as const,
    } as unknown as CodeChunkRepository;

    const service = new IndexingService(prisma, aiEngine, chunks);
    const result = await service.indexWorkspace('w1');
    assert.equal(result.indexStatus, 'PARTIAL');
    assert.equal(result.indexStats?.filesProcessed, 1);
    assert.equal(result.indexStats?.filesFailed, 1);
    assert.equal(deletedStaleForFailed, false);
    assert.ok(result.indexStats?.errors.some((line) => line.includes('RATE_LIMIT')));
  });

  it('records EMBEDDING_COUNT_MISMATCH without deleting prior embeddings', async () => {
    const prisma = basePrisma();
    let deletedStale = false;

    const aiEngine = {
      enumerateIndexFiles: async () => ({
        rootPath: 'D:\\projects\\demo',
        files: [{ path: 'src/a.ts', language: 'TypeScript', sizeBytes: 10 }],
        truncated: false,
        warnings: [],
      }),
      chunkIndexFile: async () => ({
        filePath: 'src/a.ts',
        language: 'TypeScript',
        chunks: [
          {
            filePath: 'src/a.ts',
            language: 'TypeScript',
            chunkIndex: 0,
            content: 'one',
            contentHash: 'h1',
            startLine: 1,
            endLine: 1,
          },
          {
            filePath: 'src/a.ts',
            language: 'TypeScript',
            chunkIndex: 1,
            content: 'two',
            contentHash: 'h2',
            startLine: 2,
            endLine: 2,
          },
        ],
      }),
      embedTexts: async () => ({
        provider: 'gemini',
        model: 'gemini-embedding-001',
        dimensions: 768,
        embeddings: [Array.from({ length: 768 }, () => 0.01)],
      }),
    } as unknown as AiEngineClient;

    const chunks = {
      listHashes: async () => [],
      deleteStaleChunkIndexes: async () => {
        deletedStale = true;
        return 0;
      },
      deleteMissingFiles: async () => 0,
      upsertChunkWithEmbedding: async () => 'created' as const,
    } as unknown as CodeChunkRepository;

    const service = new IndexingService(prisma, aiEngine, chunks);
    const result = await service.indexWorkspace('w1');
    assert.equal(result.indexStatus, 'FAILED');
    assert.equal(deletedStale, false);
    assert.ok(
      result.indexStats?.structuredErrors.some(
        (error) => error.category === 'EMBEDDING_COUNT_MISMATCH',
      ),
    );
  });
});
