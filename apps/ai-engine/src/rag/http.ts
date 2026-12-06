import type { IncomingMessage, ServerResponse } from 'node:http';
import {
  parseCodebaseRagGenerateRequest,
  type AiChatErrorBody,
} from '@devpilot/shared-types';
import { loadAiEngineEnv } from '../config/env';
import { readJsonBody } from '../http/read-json-body';
import { ProviderError } from '../providers/errors';
import type { TextGenerationProvider } from '../providers/types';
import { generateCodebaseRagAnswer } from './generate';

function sendJson(res: ServerResponse, statusCode: number, body: unknown): void {
  const payload = JSON.stringify(body);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(payload),
  });
  res.end(payload);
}

export async function handleCodebaseAsk(
  req: IncomingMessage,
  res: ServerResponse,
  provider?: TextGenerationProvider,
): Promise<void> {
  try {
    const body = await readJsonBody(req, 512 * 1024);
    const request = parseCodebaseRagGenerateRequest(body);
    const env = loadAiEngineEnv();
    const result = await generateCodebaseRagAnswer(request, env, provider);
    sendJson(res, 200, result);
  } catch (error: unknown) {
    if (error instanceof ProviderError) {
      const payload: AiChatErrorBody = {
        error: 'provider_error',
        code: error.code,
        message: error.message,
      };
      sendJson(res, error.statusHint, payload);
      return;
    }

    if (
      error instanceof SyntaxError ||
      (error instanceof Error &&
        (error.message.includes('required') ||
          error.message.includes('must') ||
          error.message.includes('too large')))
    ) {
      const payload: AiChatErrorBody = {
        error: 'validation_error',
        code: 'VALIDATION_FAILED',
        message: error instanceof Error ? error.message : 'Invalid request',
      };
      sendJson(res, 400, payload);
      return;
    }

    console.error('[ai-engine] codebase ask failed');
    const payload: AiChatErrorBody = {
      error: 'provider_error',
      code: 'PROVIDER_ERROR',
      message: 'Failed to generate a codebase answer',
    };
    sendJson(res, 500, payload);
  }
}
