import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { PrismaService } from '../prisma/prisma.service';
import { CodeChunkRepository } from './code-chunk.repository';

describe('CodeChunkRepository.setEmbedding', () => {
  it('writes embeddings through parameterized raw SQL', async () => {
    const calls: unknown[] = [];
    const prisma = {
      $executeRawUnsafe: async (...args: unknown[]) => {
        calls.push(args);
        return 1;
      },
    } as unknown as PrismaService;

    const repo = new CodeChunkRepository(prisma);
    await repo.setEmbedding('chunk-1', [0.1, 0.2, 0.3]);

    assert.equal(calls.length, 1);
    const [sql, vectorLiteral, id] = calls[0] as [string, string, string];
    assert.match(sql, /::vector/);
    assert.equal(vectorLiteral, '[0.1,0.2,0.3]');
    assert.equal(id, 'chunk-1');
  });
});
