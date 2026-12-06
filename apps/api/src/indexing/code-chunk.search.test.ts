import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { PrismaService } from '../prisma/prisma.service';
import { CodeChunkRepository } from './code-chunk.repository';

describe('CodeChunkRepository.searchSimilar', () => {
  it('uses parameterized SQL scoped to the workspace', async () => {
    let sql = '';
    let params: unknown[] = [];
    const prisma = {
      $queryRawUnsafe: async (query: string, ...args: unknown[]) => {
        sql = query;
        params = args;
        return [
          {
            filePath: 'src/a.ts',
            language: 'TypeScript',
            content: 'const x = 1;',
            startLine: 1,
            endLine: 2,
            similarity: 0.77,
          },
        ];
      },
    } as unknown as PrismaService;

    const repo = new CodeChunkRepository(prisma);
    const embedding = [0.1, 0.2, 0.3];
    const rows = await repo.searchSimilar({
      workspaceId: 'ws-a',
      embedding,
      topK: 5,
      embeddingModel: 'gemini-embedding-001',
      embeddingDimensions: 3,
    });

    assert.equal(rows.length, 1);
    assert.equal(rows[0]?.similarity, 0.77);
    assert.match(sql, /"workspaceId" = \$2/);
    assert.match(sql, /<=> \$1::vector/);
    assert.match(sql, /LIMIT \$5/);
    assert.equal(params[1], 'ws-a');
    assert.equal(params[2], 'gemini-embedding-001');
    assert.equal(params[3], 3);
    assert.equal(params[4], 5);
    assert.equal(params[0], '[0.1,0.2,0.3]');
    assert.equal(sql.includes('$queryRaw'), false);
  });

  it('rejects embedding dimension mismatches before querying', async () => {
    const prisma = {
      $queryRawUnsafe: async () => {
        throw new Error('should not query');
      },
    } as unknown as PrismaService;
    const repo = new CodeChunkRepository(prisma);
    await assert.rejects(() =>
      repo.searchSimilar({
        workspaceId: 'ws-a',
        embedding: [1, 2],
        topK: 3,
        embeddingModel: 'gemini-embedding-001',
        embeddingDimensions: 3,
      }),
    );
  });
});
