import type { IncomingMessage, ServerResponse } from 'node:http';
import { parseAgentWorkflowRequest, parseAgentWorkflowResumeRequest } from '@devpilot/shared-types';
import { loadAiEngineEnv } from '../config/env';
import { readJsonBody } from '../http/read-json-body';
import { ProviderError } from '../providers/errors';
import type { TextGenerationProvider } from '../providers/types';
import type { NestSearchClient } from './nest-search';
import { resumeAgentWorkflow, runAgentWorkflow } from './run';

function sendJson(res: ServerResponse, statusCode: number, body: unknown): void {
  const payload = JSON.stringify(body);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(payload),
  });
  res.end(payload);
}

function isValidationError(error: unknown): boolean {
  return (
    error instanceof SyntaxError ||
    (error instanceof Error &&
      (error.message.includes('required') ||
        error.message.includes('must') ||
        error.message.includes('too large') ||
        error.message.includes('Cannot resume') ||
        error.message.includes('No LangGraph checkpoint') ||
        error.message.includes('does not match') ||
        error.message.includes('still interrupted')))
  );
}

export async function handleAgentWorkflow(
  req: IncomingMessage,
  res: ServerResponse,
  overrides?: {
    llm?: TextGenerationProvider;
    search?: NestSearchClient;
  },
): Promise<void> {
  try {
    const body = await readJsonBody(req, 256 * 1024);
    const request = parseAgentWorkflowRequest(body);
    const env = loadAiEngineEnv();
    const result = await runAgentWorkflow({
      env,
      request,
      llm: overrides?.llm,
      search: overrides?.search,
    });
    sendJson(res, 200, result);
  } catch (error: unknown) {
    if (error instanceof ProviderError) {
      sendJson(res, error.statusHint, {
        error: 'provider_error',
        code: error.code,
        message: error.message,
      });
      return;
    }
    if (isValidationError(error)) {
      sendJson(res, 400, {
        error: 'validation_error',
        code: 'VALIDATION_FAILED',
        message: error instanceof Error ? error.message : 'Invalid request',
      });
      return;
    }
    console.error('[ai-engine] agent workflow failed');
    sendJson(res, 500, {
      error: 'agent_workflow_failed',
      code: 'PROVIDER_ERROR',
      message: 'Agent workflow failed',
    });
  }
}

export async function handleAgentWorkflowResume(
  req: IncomingMessage,
  res: ServerResponse,
  overrides?: {
    llm?: TextGenerationProvider;
    search?: NestSearchClient;
  },
): Promise<void> {
  try {
    const body = await readJsonBody(req, 64 * 1024);
    const request = parseAgentWorkflowResumeRequest(body);
    const env = loadAiEngineEnv();
    const result = await resumeAgentWorkflow({
      env,
      request,
      llm: overrides?.llm,
      search: overrides?.search,
    });
    sendJson(res, 200, result);
  } catch (error: unknown) {
    if (error instanceof ProviderError) {
      sendJson(res, error.statusHint, {
        error: 'provider_error',
        code: error.code,
        message: error.message,
      });
      return;
    }
    if (isValidationError(error)) {
      sendJson(res, 400, {
        error: 'validation_error',
        code: 'VALIDATION_FAILED',
        message: error instanceof Error ? error.message : 'Invalid request',
      });
      return;
    }
    console.error('[ai-engine] agent workflow resume failed');
    sendJson(res, 500, {
      error: 'agent_workflow_resume_failed',
      code: 'PROVIDER_ERROR',
      message: 'Agent workflow resume failed',
    });
  }
}
