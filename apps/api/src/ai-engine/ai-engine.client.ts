import { Injectable } from '@nestjs/common';
import {
  isAgentWorkflowResponse,
  type AgentWorkflowResumeRequest,
  isAiChatResponse,
  isCodebaseRagGenerateResponse,
  isEmbedTextsResult,
  isIndexChunkFileResult,
  isIndexEnumerateResult,
  isWorkspaceFileApplyResult,
  isWorkspaceFileChangeProposalResult,
  isWorkspaceFileRollbackResult,
  isWorkspaceScanResult,
  type AgentWorkflowRequest,
  type AgentWorkflowResponse,
  type AiChatRequest,
  type AiChatResponse,
  type CodebaseRagGenerateRequest,
  type CodebaseRagGenerateResponse,
  type EmbedTextsRequest,
  type EmbedTextsResult,
  type IndexChunkFileRequest,
  type IndexChunkFileResult,
  type IndexEnumerateRequest,
  type IndexEnumerateResult,
  type WorkspaceFileApplyRequest,
  type WorkspaceFileApplyResult,
  type WorkspaceFileChangeProposalRequest,
  type WorkspaceFileChangeProposalResult,
  type WorkspaceFileRollbackRequest,
  type WorkspaceFileRollbackResult,
  type WorkspaceScanRequest,
  type WorkspaceScanResult,
} from '@devpilot/shared-types';

export class AiEngineUnavailableError extends Error {
  constructor(message: string, readonly cause?: unknown) {
    super(message);
    this.name = 'AiEngineUnavailableError';
  }
}

export class AiEngineRequestError extends Error {
  constructor(
    message: string,
    readonly statusCode: number,
    readonly body?: unknown,
  ) {
    super(message);
    this.name = 'AiEngineRequestError';
  }
}

/** @deprecated Prefer AiEngineRequestError */
export class AiEngineScanError extends AiEngineRequestError {
  constructor(message: string, statusCode: number, body?: unknown) {
    super(message, statusCode, body);
    this.name = 'AiEngineScanError';
  }
}

@Injectable()
export class AiEngineClient {
  constructor(
    private readonly baseUrl: string,
    private readonly timeoutMs: number,
    private readonly indexTimeoutMs: number = timeoutMs,
  ) {}

  async scanWorkspace(request: WorkspaceScanRequest): Promise<WorkspaceScanResult> {
    const body = await this.postJson('/internal/workspace/scan', request, this.timeoutMs);
    if (!isWorkspaceScanResult(body)) {
      throw new AiEngineRequestError(
        'AI engine returned an invalid scan result payload',
        502,
        body,
      );
    }
    return body;
  }

  async generateText(request: AiChatRequest): Promise<AiChatResponse> {
    const body = await this.postJson('/internal/ai/generate', request, this.timeoutMs);
    if (!isAiChatResponse(body)) {
      throw new AiEngineRequestError(
        'AI engine returned an invalid chat response payload',
        502,
        body,
      );
    }
    return body;
  }

  async enumerateIndexFiles(request: IndexEnumerateRequest): Promise<IndexEnumerateResult> {
    const body = await this.postJson(
      '/internal/workspace/index/enumerate',
      request,
      this.indexTimeoutMs,
    );
    if (!isIndexEnumerateResult(body)) {
      throw new AiEngineRequestError('AI engine returned an invalid enumerate payload', 502, body);
    }
    return body;
  }

  async chunkIndexFile(request: IndexChunkFileRequest): Promise<IndexChunkFileResult> {
    const body = await this.postJson(
      '/internal/workspace/index/chunk-file',
      request,
      this.indexTimeoutMs,
    );
    if (!isIndexChunkFileResult(body)) {
      throw new AiEngineRequestError('AI engine returned an invalid chunk payload', 502, body);
    }
    return body;
  }

  async embedTexts(request: EmbedTextsRequest): Promise<EmbedTextsResult> {
    const body = await this.postJson('/internal/embeddings', request, this.indexTimeoutMs);
    if (!isEmbedTextsResult(body)) {
      throw new AiEngineRequestError('AI engine returned an invalid embedding payload', 502, body);
    }
    return body;
  }

  async generateCodebaseAnswer(
    request: CodebaseRagGenerateRequest,
  ): Promise<CodebaseRagGenerateResponse> {
    const body = await this.postJson('/internal/ai/codebase-ask', request, this.indexTimeoutMs);
    if (!isCodebaseRagGenerateResponse(body)) {
      throw new AiEngineRequestError(
        'AI engine returned an invalid codebase answer payload',
        502,
        body,
      );
    }
    return body;
  }

  async runAgentPlan(request: AgentWorkflowRequest): Promise<AgentWorkflowResponse> {
    const body = await this.postJson('/internal/agent/plan-run', request, this.indexTimeoutMs);
    if (!isAgentWorkflowResponse(body)) {
      throw new AiEngineRequestError(
        'AI engine returned an invalid agent workflow payload',
        502,
        body,
      );
    }
    return body;
  }

  /**
   * Resume a paused LangGraph plan-run after successful human apply.
   * Uses the same executionId as the LangGraph thread_id.
   */
  async resumeAgentPlan(request: AgentWorkflowResumeRequest): Promise<AgentWorkflowResponse> {
    const body = await this.postJson(
      '/internal/agent/plan-run/resume',
      request,
      this.indexTimeoutMs,
    );
    if (!isAgentWorkflowResponse(body)) {
      throw new AiEngineRequestError(
        'AI engine returned an invalid agent workflow resume payload',
        502,
        body,
      );
    }
    return body;
  }

  /**
   * Validate a file-change proposal via the AI engine.
   * Read-only / proposal-only: never mutates the workspace filesystem.
   */
  async proposeWorkspaceFileChange(
    request: WorkspaceFileChangeProposalRequest,
  ): Promise<WorkspaceFileChangeProposalResult> {
    const body = await this.postJson('/internal/workspace/file/propose', request, this.timeoutMs);
    if (!isWorkspaceFileChangeProposalResult(body)) {
      throw new AiEngineRequestError(
        'AI engine returned an invalid file-change proposal payload',
        502,
        body,
      );
    }
    return body;
  }

  /**
   * Apply an approved CREATE/MODIFY via the AI engine (engine owns disk I/O).
   */
  async applyWorkspaceFileChange(
    request: WorkspaceFileApplyRequest,
  ): Promise<WorkspaceFileApplyResult> {
    const body = await this.postJson('/internal/workspace/file/apply', request, this.timeoutMs);
    if (!isWorkspaceFileApplyResult(body)) {
      throw new AiEngineRequestError(
        'AI engine returned an invalid file-change apply payload',
        502,
        body,
      );
    }
    return body;
  }

  /**
   * Roll back an applied CREATE/MODIFY via the AI engine (engine owns disk I/O).
   */
  async rollbackWorkspaceFileChange(
    request: WorkspaceFileRollbackRequest,
  ): Promise<WorkspaceFileRollbackResult> {
    const body = await this.postJson('/internal/workspace/file/rollback', request, this.timeoutMs);
    if (!isWorkspaceFileRollbackResult(body)) {
      throw new AiEngineRequestError(
        'AI engine returned an invalid file-change rollback payload',
        502,
        body,
      );
    }
    return body;
  }

  private async postJson(
    path: string,
    payload: unknown,
    timeoutMs: number,
  ): Promise<unknown> {
    const url = `${this.baseUrl.replace(/\/$/, '')}${path}`;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);

    try {
      const response = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify(payload),
        signal: controller.signal,
      });

      const body: unknown = await response.json().catch(() => null);

      if (!response.ok) {
        const message = extractErrorMessage(
          body,
          `AI engine request failed with HTTP ${response.status}`,
        );
        throw new AiEngineRequestError(message, response.status, body);
      }

      return body;
    } catch (error: unknown) {
      if (error instanceof AiEngineRequestError) {
        throw error;
      }
      if (error instanceof Error && error.name === 'AbortError') {
        throw new AiEngineUnavailableError(`AI engine timed out after ${timeoutMs}ms`, error);
      }
      throw new AiEngineUnavailableError('AI engine is unavailable', error);
    } finally {
      clearTimeout(timer);
    }
  }
}

function extractErrorMessage(body: unknown, fallback: string): string {
  if (body && typeof body === 'object' && body !== null && 'message' in body) {
    const message = (body as { message: unknown }).message;
    if (typeof message === 'string' && message.trim() !== '') {
      return message;
    }
  }
  return fallback;
}
