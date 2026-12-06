import {
  BadGatewayException,
  BadRequestException,
  Inject,
  Injectable,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import {
  parseSemanticSearchRequest,
  type SemanticSearchResponse,
} from '@devpilot/shared-types';
import {
  AiEngineClient,
  AiEngineRequestError,
  AiEngineUnavailableError,
} from '../ai-engine/ai-engine.client';
import { loadApiEnv } from '../config/env';
import { CodeChunkRepository } from '../indexing/code-chunk.repository';
import { PrismaService } from '../prisma/prisma.service';

@Injectable()
export class SemanticSearchService {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(AiEngineClient) private readonly aiEngine: AiEngineClient,
    @Inject(CodeChunkRepository) private readonly chunks: CodeChunkRepository,
  ) {}

  async search(workspaceId: string, rawBody: unknown): Promise<SemanticSearchResponse> {
    const { query, topK } = this.parseBody(rawBody);
    await this.requireWorkspace(workspaceId);

    const env = loadApiEnv();
    const embeddedCount = await this.chunks.countWithEmbedding(workspaceId);
    if (embeddedCount === 0) {
      return { results: [] };
    }

    const embedding = await this.embedQuery(query, env.EMBEDDING_DIMENSIONS);
    const rows = await this.chunks.searchSimilar({
      workspaceId,
      embedding,
      topK,
      embeddingModel: env.EMBEDDING_MODEL,
      embeddingDimensions: env.EMBEDDING_DIMENSIONS,
    });

    return {
      results: rows.map((row) => ({
        filePath: row.filePath,
        language: row.language,
        startLine: row.startLine,
        endLine: row.endLine,
        content: row.content,
        similarity: clampSimilarity(row.similarity),
      })),
    };
  }

  private parseBody(rawBody: unknown) {
    try {
      return parseSemanticSearchRequest(rawBody);
    } catch (error: unknown) {
      throw new BadRequestException(error instanceof Error ? error.message : 'Invalid request');
    }
  }

  private async requireWorkspace(workspaceId: string) {
    const workspace = await this.prisma.workspace.findUnique({
      where: { id: workspaceId },
      select: { id: true },
    });
    if (!workspace) {
      throw new NotFoundException(`Workspace not found: ${workspaceId}`);
    }
    return workspace;
  }

  private async embedQuery(query: string, expectedDimensions: number): Promise<number[]> {
    try {
      const result = await this.aiEngine.embedTexts({
        texts: [query],
        taskType: 'CODE_RETRIEVAL_QUERY',
      });
      if (result.dimensions !== expectedDimensions) {
        throw new BadGatewayException(
          `Embedding dimensions mismatch: expected ${expectedDimensions}, got ${result.dimensions}`,
        );
      }
      const vector = result.embeddings[0];
      if (!vector || vector.length !== expectedDimensions) {
        throw new BadGatewayException('AI engine returned an invalid query embedding');
      }
      return vector;
    } catch (error: unknown) {
      if (error instanceof BadGatewayException || error instanceof BadRequestException) {
        throw error;
      }
      if (error instanceof AiEngineUnavailableError) {
        throw new ServiceUnavailableException(error.message);
      }
      if (error instanceof AiEngineRequestError) {
        if (error.statusCode >= 400 && error.statusCode < 500) {
          throw new BadRequestException(error.message);
        }
        throw new BadGatewayException(error.message);
      }
      throw error;
    }
  }
}

function clampSimilarity(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(1, value));
}
