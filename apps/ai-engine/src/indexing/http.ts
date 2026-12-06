import type { IncomingMessage, ServerResponse } from 'node:http';
import {
  parseEmbedTextsRequest,
  parseIndexChunkFileRequest,
  parseIndexEnumerateRequest,
} from '@devpilot/shared-types';
import { loadAiEngineEnv } from '../config/env';
import { readJsonBody } from '../http/read-json-body';
import { ProviderError } from '../providers/errors';
import { createEmbeddingProvider } from '../providers/create-provider';
import type { EmbeddingProvider } from '../providers/embedding-types';
import { ScanPathError } from '../scanner/path-safety';
import { chunkWorkspaceFile } from './chunk-file';
import { enumerateIndexableFiles } from './enumerate';

function sendJson(res: ServerResponse, statusCode: number, body: unknown): void {
  const payload = JSON.stringify(body);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(payload),
  });
  res.end(payload);
}

function mapError(res: ServerResponse, error: unknown): void {
  if (error instanceof ScanPathError) {
    sendJson(res, error.code === 'NOT_FOUND' ? 404 : 400, {
      error: 'index_path_error',
      code: error.code,
      message: error.message,
    });
    return;
  }
  if (error instanceof ProviderError) {
    sendJson(res, error.statusHint, {
      error: 'provider_error',
      code: error.code,
      message: error.message,
    });
    return;
  }
  if (
    error instanceof SyntaxError ||
    (error instanceof Error &&
      (error.message.includes('required') ||
        error.message.includes('must') ||
        error.message.includes('too large')))
  ) {
    sendJson(res, 400, {
      error: 'validation_error',
      code: 'VALIDATION_FAILED',
      message: error instanceof Error ? error.message : 'Invalid request',
    });
    return;
  }
  console.error('[ai-engine] indexing request failed');
  sendJson(res, 500, {
    error: 'index_failed',
    code: 'SCAN_FAILED',
    message: 'Indexing request failed',
  });
}

export async function handleIndexEnumerate(
  req: IncomingMessage,
  res: ServerResponse,
): Promise<void> {
  try {
    const body = await readJsonBody(req);
    const { rootPath } = parseIndexEnumerateRequest(body);
    const result = await enumerateIndexableFiles(rootPath);
    sendJson(res, 200, result);
  } catch (error: unknown) {
    mapError(res, error);
  }
}

export async function handleIndexChunkFile(
  req: IncomingMessage,
  res: ServerResponse,
): Promise<void> {
  try {
    const body = await readJsonBody(req, 16 * 1024);
    const { rootPath, filePath } = parseIndexChunkFileRequest(body);
    const result = await chunkWorkspaceFile(rootPath, filePath);
    sendJson(res, 200, result);
  } catch (error: unknown) {
    mapError(res, error);
  }
}

export async function handleEmbedTexts(
  req: IncomingMessage,
  res: ServerResponse,
  provider?: EmbeddingProvider,
): Promise<void> {
  try {
    const body = await readJsonBody(req, 512 * 1024);
    const request = parseEmbedTextsRequest(body);
    const env = loadAiEngineEnv();
    const resolved = provider ?? createEmbeddingProvider(env);
    const result = await resolved.embedTexts(request);
    sendJson(res, 200, result);
  } catch (error: unknown) {
    mapError(res, error);
  }
}
