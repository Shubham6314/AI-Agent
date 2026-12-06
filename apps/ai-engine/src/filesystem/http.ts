import type { IncomingMessage, ServerResponse } from 'node:http';
import {
  parseWorkspaceFileApplyRequest,
  parseWorkspaceFileChangeProposalRequest,
  parseWorkspaceFileReadRequest,
  parseWorkspaceFileRollbackRequest,
  type WorkspaceFileErrorBody,
} from '@devpilot/shared-types';
import { readJsonBody } from '../http/read-json-body';
import { ScanPathError } from '../scanner/path-safety';
import { applyWorkspaceFileChange } from './apply-file';
import { proposeWorkspaceFileChange } from './propose-file';
import { readWorkspaceFile } from './read-file';
import { rollbackWorkspaceFileChange } from './rollback-file';

function sendJson(res: ServerResponse, statusCode: number, body: unknown): void {
  const payload = JSON.stringify(body);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(payload),
  });
  res.end(payload);
}

function mapError(res: ServerResponse, error: unknown, fallback: WorkspaceFileErrorBody): void {
  if (error instanceof ScanPathError) {
    const payload: WorkspaceFileErrorBody = {
      error: 'file_path_error',
      code: error.code,
      message: error.message,
    };
    sendJson(res, error.code === 'NOT_FOUND' ? 404 : 400, payload);
    return;
  }

  if (
    error instanceof SyntaxError ||
    (error instanceof Error &&
      (error.message.includes('required') ||
        error.message.includes('must') ||
        error.message.includes('too large') ||
        error.message.includes('stale') ||
        error.message.includes('refusing')))
  ) {
    const payload: WorkspaceFileErrorBody = {
      error: 'validation_error',
      code: 'VALIDATION_FAILED',
      message: error instanceof Error ? error.message : 'Invalid request',
    };
    sendJson(res, 400, payload);
    return;
  }

  console.error(`[ai-engine] ${fallback.error}`);
  sendJson(res, 500, fallback);
}

export async function handleWorkspaceFileRead(
  req: IncomingMessage,
  res: ServerResponse,
): Promise<void> {
  try {
    const body = await readJsonBody(req, 16 * 1024);
    const { rootPath, filePath } = parseWorkspaceFileReadRequest(body);
    const result = await readWorkspaceFile(rootPath, filePath);
    sendJson(res, 200, result);
  } catch (error: unknown) {
    mapError(res, error, {
      error: 'file_read_failed',
      code: 'READ_FAILED',
      message: 'Workspace file read failed',
    });
  }
}

export async function handleWorkspaceFilePropose(
  req: IncomingMessage,
  res: ServerResponse,
): Promise<void> {
  try {
    const body = await readJsonBody(req, 1024 * 1024 + 16 * 1024);
    const request = parseWorkspaceFileChangeProposalRequest(body);
    const result = await proposeWorkspaceFileChange(request);
    sendJson(res, 200, result);
  } catch (error: unknown) {
    mapError(res, error, {
      error: 'file_propose_failed',
      code: 'PROPOSAL_FAILED',
      message: 'Workspace file proposal failed',
    });
  }
}

export async function handleWorkspaceFileApply(
  req: IncomingMessage,
  res: ServerResponse,
): Promise<void> {
  try {
    const body = await readJsonBody(req, 1024 * 1024 + 16 * 1024);
    const request = parseWorkspaceFileApplyRequest(body);
    const result = await applyWorkspaceFileChange(request);
    sendJson(res, 200, result);
  } catch (error: unknown) {
    mapError(res, error, {
      error: 'file_apply_failed',
      code: 'APPLY_FAILED',
      message: 'Workspace file apply failed',
    });
  }
}

export async function handleWorkspaceFileRollback(
  req: IncomingMessage,
  res: ServerResponse,
): Promise<void> {
  try {
    const body = await readJsonBody(req, 1024 * 1024 + 16 * 1024);
    const request = parseWorkspaceFileRollbackRequest(body);
    const result = await rollbackWorkspaceFileChange(request);
    sendJson(res, 200, result);
  } catch (error: unknown) {
    mapError(res, error, {
      error: 'file_rollback_failed',
      code: 'ROLLBACK_FAILED',
      message: 'Workspace file rollback failed',
    });
  }
}
