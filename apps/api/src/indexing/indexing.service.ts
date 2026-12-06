import {
  BadGatewayException,
  BadRequestException,
  Inject,
  Injectable,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { Prisma, WorkspaceIndexStatus } from '@prisma/client';
import {
  emptyIndexStats,
  isWorkspaceIndexStats,
  pushIndexError,
  type CodeChunkDraft,
  type WorkspaceIndexStats,
  type WorkspaceIndexStatusResponse,
} from '@devpilot/shared-types';

import {
  AiEngineClient,
  AiEngineRequestError,
  AiEngineUnavailableError,
} from '../ai-engine/ai-engine.client';
import { loadApiEnv } from '../config/env';
import { PrismaService } from '../prisma/prisma.service';
import { CodeChunkRepository } from './code-chunk.repository';
import { classifyIndexingFailure } from './index-errors';

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

@Injectable()
export class IndexingService {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(AiEngineClient) private readonly aiEngine: AiEngineClient,
    @Inject(CodeChunkRepository) private readonly chunks: CodeChunkRepository,
  ) {}

  async getIndexStatus(workspaceId: string): Promise<WorkspaceIndexStatusResponse> {
    const workspace = await this.requireWorkspace(workspaceId);
    return this.toStatusResponse(workspace);
  }

  async getIndexStats(workspaceId: string): Promise<WorkspaceIndexStats | null> {
    const workspace = await this.requireWorkspace(workspaceId);
    return this.mapStats(workspace.indexStats);
  }

  async indexWorkspace(workspaceId: string): Promise<WorkspaceIndexStatusResponse> {
    const workspace = await this.requireWorkspace(workspaceId);
    if (!workspace.rootPath) {
      throw new BadRequestException('Workspace has no rootPath configured');
    }
    this.assertAbsolutePath(workspace.rootPath);

    const env = loadApiEnv();
    const batchSize = Math.min(32, Math.max(1, env.INDEX_EMBED_BATCH_SIZE));
    const batchDelayMs = Math.max(0, env.INDEX_EMBED_BATCH_DELAY_MS);
    const stats = emptyIndexStats(env.EMBEDDING_MODEL, env.EMBEDDING_DIMENSIONS);

    await this.prisma.workspace.update({
      where: { id: workspaceId },
      data: {
        indexStatus: WorkspaceIndexStatus.INDEXING,
        indexError: null,
        indexStats: stats as unknown as Prisma.InputJsonValue,
      },
    });

    try {
      const enumeration = await this.aiEngine.enumerateIndexFiles({
        rootPath: workspace.rootPath,
      });
      stats.truncated = enumeration.truncated;
      stats.warnings.push(...enumeration.warnings);
      stats.filesDiscovered = enumeration.files.length;
      stats.filesEligible = enumeration.files.length;

      const existing = await this.chunks.listHashes(workspaceId);
      const existingByKey = new Map(
        existing.map((row) => [`${row.filePath}::${row.chunkIndex}`, row]),
      );

      /** Files that completed successfully — safe for stale/missing cleanup. */
      const successfullyIndexedFiles: string[] = [];
      /** All currently eligible paths (even if a file failed) so we do not delete their prior chunks. */
      const eligibleFilePaths = enumeration.files.map((file) => file.path);

      for (const file of enumeration.files) {
        try {
          const chunked = await this.aiEngine.chunkIndexFile({
            rootPath: enumeration.rootPath,
            filePath: file.path,
          });

          const keepIndexes: number[] = [];
          const toEmbed: CodeChunkDraft[] = [];

          for (const draft of chunked.chunks) {
            keepIndexes.push(draft.chunkIndex);
            const key = `${draft.filePath}::${draft.chunkIndex}`;
            const prior = existingByKey.get(key);
            // Same length (for example 768) does not make Gemini and Ollama vectors compatible.
            // A model change re-embeds the chunk in place; it does not delete the row.
            const unchanged =
              prior &&
              prior.contentHash === draft.contentHash &&
              prior.embeddingModel === env.EMBEDDING_MODEL &&
              prior.embeddingDimensions === env.EMBEDDING_DIMENSIONS;
            if (unchanged) {
              stats.chunksSkipped += 1;
            } else {
              toEmbed.push(draft);
            }
          }

          // Embed + upsert first; only then delete stale indexes for this file.
          for (let i = 0; i < toEmbed.length; i += batchSize) {
            if (i > 0 && batchDelayMs > 0) {
              await sleep(batchDelayMs);
            }
            const batch = toEmbed.slice(i, i + batchSize);
            const batchId = `batch:${file.path}#${batch[0]?.chunkIndex ?? 0}-${batch[batch.length - 1]?.chunkIndex ?? 0}`;

            const embedded = await this.aiEngine.embedTexts({
              texts: batch.map((item) => item.content),
              taskType: 'RETRIEVAL_DOCUMENT',
            });

            if (embedded.dimensions !== env.EMBEDDING_DIMENSIONS) {
              throw new BadGatewayException(
                `Embedding dimensions mismatch: expected ${env.EMBEDDING_DIMENSIONS}, got ${embedded.dimensions}`,
              );
            }
            if (embedded.model !== env.EMBEDDING_MODEL) {
              throw new BadGatewayException(
                `Embedding model mismatch: expected ${env.EMBEDDING_MODEL}, got ${embedded.model}. Align the API EMBEDDING_MODEL with the AI engine embedding model before indexing.`,
              );
            }

            if (embedded.embeddings.length !== batch.length) {
              const mismatch = new Error(
                `Expected ${batch.length} embeddings, received ${embedded.embeddings.length}`,
              );
              pushIndexError(stats, classifyIndexingFailure(batchId, mismatch));
              throw mismatch;
            }

            for (let j = 0; j < batch.length; j += 1) {
              const draft = batch[j]!;
              const vector = embedded.embeddings[j]!;
              const outcome = await this.chunks.upsertChunkWithEmbedding({
                workspaceId,
                filePath: draft.filePath,
                language: draft.language,
                chunkIndex: draft.chunkIndex,
                content: draft.content,
                contentHash: draft.contentHash,
                startLine: draft.startLine,
                endLine: draft.endLine,
                embeddingModel: embedded.model,
                embeddingDimensions: embedded.dimensions,
                embedding: vector,
              });
              if (outcome === 'created') stats.chunksCreated += 1;
              else stats.chunksUpdated += 1;
            }
          }

          stats.chunksDeleted += await this.chunks.deleteStaleChunkIndexes(
            workspaceId,
            file.path,
            keepIndexes,
          );

          successfullyIndexedFiles.push(file.path);
          stats.filesProcessed += 1;
        } catch (error: unknown) {
          stats.filesFailed += 1;
          stats.filesSkipped += 1;
          pushIndexError(stats, classifyIndexingFailure(file.path, error));
          // Leave prior embeddings for this file intact.
        }
      }

      // Only remove chunks for files that are no longer eligible.
      // Failed files remain in eligibleFilePaths, so their old chunks survive.
      stats.chunksDeleted += await this.chunks.deleteMissingFiles(workspaceId, eligibleFilePaths);
      stats.completedAt = new Date().toISOString();

      const finalStatus = this.resolveFinalStatus(stats);
      const summaryError =
        finalStatus === WorkspaceIndexStatus.SUCCEEDED
          ? null
          : finalStatus === WorkspaceIndexStatus.PARTIAL
            ? `${stats.filesFailed} file(s) failed during indexing; ${successfullyIndexedFiles.length} succeeded`
            : (stats.errors[0] ?? 'Indexing failed');

      const updated = await this.prisma.workspace.update({
        where: { id: workspaceId },
        data: {
          indexStatus: finalStatus,
          lastIndexedAt: new Date(),
          indexError: summaryError,
          indexStats: stats as unknown as Prisma.InputJsonValue,
          rootPath: enumeration.rootPath,
        },
      });

      return this.toStatusResponse(updated);
    } catch (error: unknown) {
      const message = this.mapUpstreamMessage(error);
      pushIndexError(stats, classifyIndexingFailure('workspace', error));
      await this.prisma.workspace.update({
        where: { id: workspaceId },
        data: {
          indexStatus: WorkspaceIndexStatus.FAILED,
          indexError: message,
          indexStats: {
            ...stats,
            completedAt: new Date().toISOString(),
          } as unknown as Prisma.InputJsonValue,
        },
      });

      if (error instanceof AiEngineUnavailableError) {
        throw new ServiceUnavailableException(message);
      }
      if (
        error instanceof AiEngineRequestError &&
        error.statusCode >= 400 &&
        error.statusCode < 500
      ) {
        throw new BadRequestException(message);
      }
      if (error instanceof BadRequestException || error instanceof BadGatewayException) {
        throw error;
      }
      throw new BadGatewayException(message);
    }
  }

  private resolveFinalStatus(stats: WorkspaceIndexStats): WorkspaceIndexStatus {
    if (stats.filesFailed === 0) {
      return WorkspaceIndexStatus.SUCCEEDED;
    }
    if (stats.filesProcessed > 0) {
      return WorkspaceIndexStatus.PARTIAL;
    }
    return WorkspaceIndexStatus.FAILED;
  }

  private async requireWorkspace(workspaceId: string) {
    const workspace = await this.prisma.workspace.findUnique({ where: { id: workspaceId } });
    if (!workspace) {
      throw new NotFoundException(`Workspace not found: ${workspaceId}`);
    }
    return workspace;
  }

  private toStatusResponse(workspace: {
    id: string;
    indexStatus: WorkspaceIndexStatus;
    lastIndexedAt: Date | null;
    indexError: string | null;
    indexStats: Prisma.JsonValue | null;
  }): WorkspaceIndexStatusResponse {
    return {
      workspaceId: workspace.id,
      indexStatus: workspace.indexStatus,
      lastIndexedAt: workspace.lastIndexedAt?.toISOString() ?? null,
      indexError: workspace.indexError,
      indexStats: this.mapStats(workspace.indexStats),
    };
  }

  private mapStats(value: Prisma.JsonValue | null): WorkspaceIndexStats | null {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
    return isWorkspaceIndexStats(value) ? value : null;
  }

  private mapUpstreamMessage(error: unknown): string {
    if (error instanceof Error) return error.message;
    return 'Indexing failed';
  }

  private assertAbsolutePath(rootPath: string): void {
    const windowsAbsolute = /^[a-zA-Z]:[\\/]/.test(rootPath);
    const uncAbsolute = rootPath.startsWith('\\\\');
    const posixAbsolute = rootPath.startsWith('/');
    if (!windowsAbsolute && !uncAbsolute && !posixAbsolute) {
      throw new BadRequestException('rootPath must be an absolute filesystem path');
    }
  }
}
