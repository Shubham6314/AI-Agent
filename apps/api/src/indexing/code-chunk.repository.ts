import { Inject, Injectable } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';

export interface StoredChunkRow {
  id: string;
  filePath: string;
  chunkIndex: number;
  contentHash: string;
  embeddingModel: string;
  embeddingDimensions: number;
}

export interface SimilarChunkRow {
  filePath: string;
  language: string | null;
  content: string;
  startLine: number;
  endLine: number;
  similarity: number;
}

export interface SearchSimilarInput {
  workspaceId: string;
  embedding: number[];
  topK: number;
  embeddingModel: string;
  embeddingDimensions: number;
}

export interface UpsertChunkInput {
  workspaceId: string;
  filePath: string;
  language: string | null;
  chunkIndex: number;
  content: string;
  contentHash: string;
  startLine: number;
  endLine: number;
  embeddingModel: string;
  embeddingDimensions: number;
  embedding: number[];
}

@Injectable()
export class CodeChunkRepository {
  constructor(@Inject(PrismaService) private readonly prisma: PrismaService) {}


  async listHashes(workspaceId: string): Promise<StoredChunkRow[]> {
    return this.prisma.codeChunk.findMany({
      where: { workspaceId },
      select: {
        id: true,
        filePath: true,
        chunkIndex: true,
        contentHash: true,
        embeddingModel: true,
        embeddingDimensions: true,
      },
    });
  }

  async upsertChunkWithEmbedding(input: UpsertChunkInput): Promise<'created' | 'updated'> {
    const existing = await this.prisma.codeChunk.findUnique({
      where: {
        workspaceId_filePath_chunkIndex: {
          workspaceId: input.workspaceId,
          filePath: input.filePath,
          chunkIndex: input.chunkIndex,
        },
      },
      select: { id: true },
    });

    let chunkId: string;
    let outcome: 'created' | 'updated';

    if (existing) {
      const updated = await this.prisma.codeChunk.update({
        where: { id: existing.id },
        data: {
          language: input.language,
          content: input.content,
          contentHash: input.contentHash,
          startLine: input.startLine,
          endLine: input.endLine,
          embeddingModel: input.embeddingModel,
          embeddingDimensions: input.embeddingDimensions,
        },
        select: { id: true },
      });
      chunkId = updated.id;
      outcome = 'updated';
    } else {
      const created = await this.prisma.codeChunk.create({
        data: {
          workspaceId: input.workspaceId,
          filePath: input.filePath,
          language: input.language,
          chunkIndex: input.chunkIndex,
          content: input.content,
          contentHash: input.contentHash,
          startLine: input.startLine,
          endLine: input.endLine,
          embeddingModel: input.embeddingModel,
          embeddingDimensions: input.embeddingDimensions,
        },
        select: { id: true },
      });
      chunkId = created.id;
      outcome = 'created';
    }

    await this.setEmbedding(chunkId, input.embedding);
    return outcome;
  }

  async setEmbedding(chunkId: string, embedding: number[]): Promise<void> {
    const vectorLiteral = `[${embedding.map((value) => Number(value)).join(',')}]`;
    await this.prisma.$executeRawUnsafe(
      `UPDATE "code_chunks" SET "embedding" = $1::vector WHERE "id" = $2`,
      vectorLiteral,
      chunkId,
    );
  }


  async deleteMissingFiles(workspaceId: string, keepFilePaths: string[]): Promise<number> {
    const result = await this.prisma.codeChunk.deleteMany({
      where: {
        workspaceId,
        ...(keepFilePaths.length > 0
          ? { filePath: { notIn: keepFilePaths } }
          : {}),
      },
    });
    return result.count;
  }

  async deleteStaleChunkIndexes(
    workspaceId: string,
    filePath: string,
    keepIndexes: number[],
  ): Promise<number> {
    const result = await this.prisma.codeChunk.deleteMany({
      where: {
        workspaceId,
        filePath,
        ...(keepIndexes.length > 0 ? { chunkIndex: { notIn: keepIndexes } } : {}),
      },
    });
    return result.count;
  }

  /** Used by tests / search — verifies vector write path. */
  async countWithEmbedding(workspaceId: string): Promise<number> {
    const rows = await this.prisma.$queryRaw<Array<{ count: bigint }>>`
      SELECT COUNT(*)::bigint AS count
      FROM "code_chunks"
      WHERE "workspaceId" = ${workspaceId}
        AND "embedding" IS NOT NULL
    `;
    return Number(rows[0]?.count ?? 0);
  }

  /**
   * Cosine-distance nearest-neighbor search scoped to one workspace.
   * Uses parameterized SQL; vector is passed as a pgvector literal string.
   */
  async searchSimilar(input: SearchSimilarInput): Promise<SimilarChunkRow[]> {
    if (input.topK < 1) return [];
    if (input.embedding.length !== input.embeddingDimensions) {
      throw new Error(
        `Embedding length ${input.embedding.length} does not match dimensions ${input.embeddingDimensions}`,
      );
    }

    const vectorLiteral = `[${input.embedding.map((value) => Number(value)).join(',')}]`;
    const rows = await this.prisma.$queryRawUnsafe<
      Array<{
        filePath: string;
        language: string | null;
        content: string;
        startLine: number;
        endLine: number;
        similarity: number | string;
      }>
    >(
      `
      SELECT
        "filePath",
        "language",
        "content",
        "startLine",
        "endLine",
        (1 - ("embedding" <=> $1::vector))::float8 AS similarity
      FROM "code_chunks"
      WHERE "workspaceId" = $2
        AND "embedding" IS NOT NULL
        AND "embeddingModel" = $3
        AND "embeddingDimensions" = $4
      ORDER BY "embedding" <=> $1::vector ASC
      LIMIT $5
      `,
      vectorLiteral,
      input.workspaceId,
      input.embeddingModel,
      input.embeddingDimensions,
      input.topK,
    );

    return rows.map((row) => ({
      filePath: row.filePath,
      language: row.language,
      content: row.content,
      startLine: Number(row.startLine),
      endLine: Number(row.endLine),
      similarity: Number(row.similarity),
    }));
  }
}
