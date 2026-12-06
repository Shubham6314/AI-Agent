/**
 * Shared contracts for workspace codebase indexing (Milestone 5.1).
 */

export type WorkspaceIndexStatus =
  'NEVER_INDEXED' | 'PENDING' | 'INDEXING' | 'SUCCEEDED' | 'PARTIAL' | 'FAILED';

export type EmbeddingTaskType = 'RETRIEVAL_DOCUMENT' | 'CODE_RETRIEVAL_QUERY';

/** Embedding backends. Task types above are application-level; only Gemini consumes them. */
export type EmbeddingProviderName = 'gemini' | 'ollama';

export type IndexErrorCategory =
  | 'EMBEDDING_COUNT_MISMATCH'
  | 'RATE_LIMIT'
  | 'FILE_READ_ERROR'
  | 'UNSUPPORTED_FILE'
  | 'PARSING_ERROR'
  | 'DATABASE_ERROR'
  | 'UNKNOWN';

export interface IndexErrorRecord {
  /** File path or batch identifier (e.g. `batch:src/a.ts#0-7`). */
  target: string;
  category: IndexErrorCategory;
  message: string;
  retryable: boolean;
}

export interface WorkspaceIndexStats {
  filesDiscovered: number;
  filesEligible: number;
  filesProcessed: number;
  filesSkipped: number;
  filesFailed: number;
  chunksCreated: number;
  chunksUpdated: number;
  chunksSkipped: number;
  chunksDeleted: number;
  truncated: boolean;
  warnings: string[];
  /** Human-readable error lines for backward-compatible UI. */
  errors: string[];
  /** Structured errors for debugging and categorization. */
  structuredErrors: IndexErrorRecord[];
  embeddingModel: string;
  embeddingDimensions: number;
  completedAt?: string;
}

export interface IndexEnumerateRequest {
  rootPath: string;
}

export interface IndexableFileInfo {
  path: string;
  language: string | null;
  sizeBytes: number;
}

export interface IndexEnumerateResult {
  rootPath: string;
  files: IndexableFileInfo[];
  truncated: boolean;
  warnings: string[];
}

export interface IndexChunkFileRequest {
  rootPath: string;
  filePath: string;
}

export interface CodeChunkDraft {
  filePath: string;
  language: string | null;
  chunkIndex: number;
  content: string;
  contentHash: string;
  startLine: number;
  endLine: number;
}

export interface IndexChunkFileResult {
  filePath: string;
  language: string | null;
  chunks: CodeChunkDraft[];
}

export interface EmbedTextsRequest {
  texts: string[];
  taskType: EmbeddingTaskType;
}

export interface EmbedTextsResult {
  provider: EmbeddingProviderName;
  model: string;
  dimensions: number;
  embeddings: number[][];
}

export interface WorkspaceIndexStatusResponse {
  workspaceId: string;
  indexStatus: WorkspaceIndexStatus;
  lastIndexedAt: string | null;
  indexError: string | null;
  indexStats: WorkspaceIndexStats | null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isString(value: unknown): value is string {
  return typeof value === 'string';
}

function isNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

const INDEX_ERROR_CATEGORIES = new Set<IndexErrorCategory>([
  'EMBEDDING_COUNT_MISMATCH',
  'RATE_LIMIT',
  'FILE_READ_ERROR',
  'UNSUPPORTED_FILE',
  'PARSING_ERROR',
  'DATABASE_ERROR',
  'UNKNOWN',
]);

function isIndexErrorRecord(value: unknown): value is IndexErrorRecord {
  if (!isRecord(value)) return false;
  return (
    isString(value.target) &&
    isString(value.category) &&
    INDEX_ERROR_CATEGORIES.has(value.category as IndexErrorCategory) &&
    isString(value.message) &&
    typeof value.retryable === 'boolean'
  );
}

export function isWorkspaceIndexStats(value: unknown): value is WorkspaceIndexStats {
  if (!isRecord(value)) return false;
  return (
    isNumber(value.filesDiscovered) &&
    isNumber(value.filesEligible) &&
    isNumber(value.filesProcessed) &&
    isNumber(value.filesSkipped) &&
    isNumber(value.filesFailed) &&
    isNumber(value.chunksCreated) &&
    isNumber(value.chunksUpdated) &&
    isNumber(value.chunksSkipped) &&
    isNumber(value.chunksDeleted) &&
    typeof value.truncated === 'boolean' &&
    Array.isArray(value.warnings) &&
    value.warnings.every(isString) &&
    Array.isArray(value.errors) &&
    value.errors.every(isString) &&
    Array.isArray(value.structuredErrors) &&
    value.structuredErrors.every(isIndexErrorRecord) &&
    isString(value.embeddingModel) &&
    isNumber(value.embeddingDimensions)
  );
}

export function isIndexEnumerateResult(value: unknown): value is IndexEnumerateResult {
  if (!isRecord(value) || !isString(value.rootPath) || typeof value.truncated !== 'boolean') {
    return false;
  }
  if (!Array.isArray(value.files) || !Array.isArray(value.warnings)) return false;
  return value.files.every(
    (file) =>
      isRecord(file) &&
      isString(file.path) &&
      (file.language === null || isString(file.language)) &&
      isNumber(file.sizeBytes),
  );
}

export function isIndexChunkFileResult(value: unknown): value is IndexChunkFileResult {
  if (!isRecord(value) || !isString(value.filePath)) return false;
  if (!(value.language === null || isString(value.language))) return false;
  if (!Array.isArray(value.chunks)) return false;
  return value.chunks.every(
    (chunk) =>
      isRecord(chunk) &&
      isString(chunk.filePath) &&
      isNumber(chunk.chunkIndex) &&
      isString(chunk.content) &&
      isString(chunk.contentHash) &&
      isNumber(chunk.startLine) &&
      isNumber(chunk.endLine),
  );
}

export function isEmbedTextsResult(value: unknown): value is EmbedTextsResult {
  if (!isRecord(value)) return false;
  if (value.provider !== 'gemini' && value.provider !== 'ollama') return false;
  if (!isString(value.model) || !isNumber(value.dimensions)) return false;
  if (!Array.isArray(value.embeddings)) return false;
  return value.embeddings.every(
    (row) => Array.isArray(row) && row.every((n) => typeof n === 'number' && Number.isFinite(n)),
  );
}

export function parseIndexEnumerateRequest(body: unknown): IndexEnumerateRequest {
  if (!isRecord(body) || !isString(body.rootPath) || body.rootPath.trim() === '') {
    throw new Error('rootPath is required');
  }
  return { rootPath: body.rootPath.trim() };
}

export function parseIndexChunkFileRequest(body: unknown): IndexChunkFileRequest {
  if (!isRecord(body)) throw new Error('Request body must be an object');
  const rootPath = typeof body.rootPath === 'string' ? body.rootPath.trim() : '';
  const filePath = typeof body.filePath === 'string' ? body.filePath.trim() : '';
  if (!rootPath) throw new Error('rootPath is required');
  if (!filePath) throw new Error('filePath is required');
  if (filePath.includes('..')) throw new Error('filePath must be a relative path without ..');
  return { rootPath, filePath: filePath.replace(/\\/g, '/') };
}

export function parseEmbedTextsRequest(body: unknown): EmbedTextsRequest {
  if (!isRecord(body)) throw new Error('Request body must be an object');
  if (!Array.isArray(body.texts) || !body.texts.every(isString)) {
    throw new Error('texts must be an array of strings');
  }
  if (body.texts.length === 0) throw new Error('texts must not be empty');
  if (body.texts.length > 32) throw new Error('texts batch size must be at most 32');
  if (body.taskType !== 'RETRIEVAL_DOCUMENT' && body.taskType !== 'CODE_RETRIEVAL_QUERY') {
    throw new Error('taskType must be RETRIEVAL_DOCUMENT or CODE_RETRIEVAL_QUERY');
  }
  return { texts: body.texts, taskType: body.taskType };
}

export function emptyIndexStats(
  embeddingModel: string,
  embeddingDimensions: number,
): WorkspaceIndexStats {
  return {
    filesDiscovered: 0,
    filesEligible: 0,
    filesProcessed: 0,
    filesSkipped: 0,
    filesFailed: 0,
    chunksCreated: 0,
    chunksUpdated: 0,
    chunksSkipped: 0,
    chunksDeleted: 0,
    truncated: false,
    warnings: [],
    errors: [],
    structuredErrors: [],
    embeddingModel,
    embeddingDimensions,
  };
}

export function formatIndexError(error: IndexErrorRecord): string {
  return `[${error.category}] ${error.target}: ${error.message}`;
}

export function pushIndexError(stats: WorkspaceIndexStats, error: IndexErrorRecord): void {
  stats.structuredErrors.push(error);
  stats.errors.push(formatIndexError(error));
}
