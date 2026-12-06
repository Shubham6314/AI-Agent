import type { IncomingMessage, ServerResponse } from 'node:http';
import {
  parseWorkspaceScanRequest,
  type WorkspaceScanErrorBody,
} from '@devpilot/shared-types';
import { ScanPathError, scanWorkspace } from './scan-workspace';

function sendJson(res: ServerResponse, statusCode: number, body: unknown): void {
  const payload = JSON.stringify(body);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(payload),
  });
  res.end(payload);
}

async function readJsonBody(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  let total = 0;
  const maxBytes = 64 * 1024;

  for await (const chunk of req) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buffer.length;
    if (total > maxBytes) {
      throw new Error('Request body too large');
    }
    chunks.push(buffer);
  }

  if (chunks.length === 0) {
    return {};
  }

  const raw = Buffer.concat(chunks).toString('utf8');
  return JSON.parse(raw) as unknown;
}

export async function handleWorkspaceScan(
  req: IncomingMessage,
  res: ServerResponse,
): Promise<void> {
  try {
    const body = await readJsonBody(req);
    const { rootPath } = parseWorkspaceScanRequest(body);
    const result = await scanWorkspace(rootPath);
    sendJson(res, 200, result);
  } catch (error: unknown) {
    if (error instanceof ScanPathError) {
      const payload: WorkspaceScanErrorBody = {
        error: 'scan_path_error',
        code: error.code,
        message: error.message,
      };
      const status =
        error.code === 'NOT_FOUND'
          ? 404
          : error.code === 'NOT_DIRECTORY' || error.code === 'INVALID_PATH'
            ? 400
            : 400;
      sendJson(res, status, payload);
      return;
    }

    if (error instanceof SyntaxError || (error instanceof Error && error.message.includes('required'))) {
      const payload: WorkspaceScanErrorBody = {
        error: 'validation_error',
        code: 'VALIDATION_FAILED',
        message: error instanceof Error ? error.message : 'Invalid request',
      };
      sendJson(res, 400, payload);
      return;
    }

    console.error('[ai-engine] scan failed', error);
    const payload: WorkspaceScanErrorBody = {
      error: 'scan_failed',
      code: 'SCAN_FAILED',
      message: error instanceof Error ? error.message : 'Scan failed',
    };
    sendJson(res, 500, payload);
  }
}
