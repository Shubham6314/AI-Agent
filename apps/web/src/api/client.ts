import type {
  AgentRunPendingApprovalResponse,
  AgentRunResult,
  AiChatResponse,
  ApplyAgentRunApprovalResponse,
  CodebaseAskRequest,
  CodebaseAskResponse,
  DecideAgentRunApprovalResponse,
  ProjectSummary,
  RecoverIncompleteProposalBatchRequest,
  RecoverIncompleteProposalBatchResponse,
  RejectAgentRunApprovalRequest,
  ResumeAgentRunApprovalResponse,
  RollbackAgentRunApprovalResponse,
  SemanticSearchRequest,
  SemanticSearchResponse,
  StartAgentRunRequest,
  WorkspaceIndexStatusResponse,
  WorkspaceSummary,
} from '@devpilot/shared-types';
import { loadWebEnv } from '../config/env';
import { ApiRequestError } from './errors';

const env = loadWebEnv();

/** Header required by OperatorRecoveryGuard (Milestone 7.1.3C4B). */
export const OPERATOR_RECOVERY_TOKEN_HEADER = 'x-devpilot-operator-token';

/**
 * Optional out-of-band operator recovery token for non-UI callers / tests.
 *
 * The web UI does not collect, display, or persist this secret. The bootstrap
 * secret remains `OPERATOR_RECOVERY_TOKEN` on the API; clients that can safely
 * present `X-DevPilot-Operator-Token` (operator tooling, future BFF) may set it
 * here. Browser-exposed Vite env secret management is intentionally not added.
 */
let operatorRecoveryTokenOverride: string | null = null;

export function setOperatorRecoveryTokenOverride(token: string | null): void {
  operatorRecoveryTokenOverride =
    typeof token === 'string' && token.trim() ? token.trim() : null;
}

export function getOperatorRecoveryTokenOverride(): string | null {
  return operatorRecoveryTokenOverride;
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(`${env.VITE_API_URL}${path}`, {
    ...init,
    headers: {
      Accept: 'application/json',
      ...(init?.body ? { 'Content-Type': 'application/json' } : {}),
      ...init?.headers,
    },
  });

  const body: unknown = await response.json().catch(() => null);

  if (!response.ok) {
    let message = `Request failed (${response.status})`;
    if (body && typeof body === 'object' && body !== null && 'message' in body) {
      const raw = (body as { message: unknown }).message;
      if (typeof raw === 'string') {
        message = raw;
      } else if (Array.isArray(raw) && raw.every((item) => typeof item === 'string')) {
        message = raw.join(', ');
      }
    }
    throw new ApiRequestError(message, response.status);
  }

  return body as T;
}

export function listProjects(): Promise<ProjectSummary[]> {
  return request<ProjectSummary[]>('/projects');
}

export function createProject(input: {
  name: string;
  description?: string;
  rootPath: string;
  workspaceName?: string;
}): Promise<ProjectSummary> {
  return request<ProjectSummary>('/projects', {
    method: 'POST',
    body: JSON.stringify(input),
  });
}

export function deleteProject(projectId: string): Promise<{
  deleted: true;
  id: string;
  name: string;
  workspaceCount: number;
}> {
  return request(`/projects/${projectId}`, {
    method: 'DELETE',
  });
}

export function scanWorkspace(workspaceId: string): Promise<WorkspaceSummary> {
  return request<WorkspaceSummary>(`/workspaces/${workspaceId}/scan`, {
    method: 'POST',
  });
}

export function sendChatMessage(message: string): Promise<AiChatResponse> {
  return request<AiChatResponse>('/ai/chat', {
    method: 'POST',
    body: JSON.stringify({ message }),
  });
}

export function indexWorkspace(workspaceId: string): Promise<WorkspaceIndexStatusResponse> {
  return request<WorkspaceIndexStatusResponse>(`/workspaces/${workspaceId}/index`, {
    method: 'POST',
  });
}

export function getIndexStatus(workspaceId: string): Promise<WorkspaceIndexStatusResponse> {
  return request<WorkspaceIndexStatusResponse>(`/workspaces/${workspaceId}/index-status`);
}

export function searchCodebase(
  workspaceId: string,
  input: SemanticSearchRequest,
): Promise<SemanticSearchResponse> {
  return request<SemanticSearchResponse>(`/workspaces/${workspaceId}/search`, {
    method: 'POST',
    body: JSON.stringify(input),
  });
}

export function askCodebase(
  workspaceId: string,
  input: CodebaseAskRequest,
): Promise<CodebaseAskResponse> {
  return request<CodebaseAskResponse>(`/workspaces/${workspaceId}/ask`, {
    method: 'POST',
    body: JSON.stringify(input),
  });
}

export function startAgentRun(
  workspaceId: string,
  input: StartAgentRunRequest,
): Promise<AgentRunResult> {
  return request<AgentRunResult>(`/workspaces/${workspaceId}/agent-runs`, {
    method: 'POST',
    body: JSON.stringify(input),
  });
}

export function getAgentRun(
  workspaceId: string,
  executionId: string,
): Promise<AgentRunResult> {
  return request<AgentRunResult>(`/workspaces/${workspaceId}/agent-runs/${executionId}`);
}

export function getPendingApprovals(
  workspaceId: string,
  executionId: string,
): Promise<AgentRunPendingApprovalResponse> {
  return request<AgentRunPendingApprovalResponse>(
    `/workspaces/${workspaceId}/agent-runs/${executionId}/approvals/pending`,
  );
}

export function approveAgentRunApproval(
  workspaceId: string,
  executionId: string,
  approvalId: string,
): Promise<DecideAgentRunApprovalResponse> {
  return request<DecideAgentRunApprovalResponse>(
    `/workspaces/${workspaceId}/agent-runs/${executionId}/approvals/${approvalId}/approve`,
    { method: 'POST' },
  );
}

export function rejectAgentRunApproval(
  workspaceId: string,
  executionId: string,
  approvalId: string,
  input: RejectAgentRunApprovalRequest = {},
): Promise<DecideAgentRunApprovalResponse> {
  return request<DecideAgentRunApprovalResponse>(
    `/workspaces/${workspaceId}/agent-runs/${executionId}/approvals/${approvalId}/reject`,
    {
      method: 'POST',
      body: JSON.stringify(input),
    },
  );
}

export function applyAgentRunApproval(
  workspaceId: string,
  executionId: string,
  approvalId: string,
): Promise<ApplyAgentRunApprovalResponse> {
  return request<ApplyAgentRunApprovalResponse>(
    `/workspaces/${workspaceId}/agent-runs/${executionId}/approvals/${approvalId}/apply`,
    { method: 'POST' },
  );
}

export function resumeAgentRunApproval(
  workspaceId: string,
  executionId: string,
  approvalId: string,
): Promise<ResumeAgentRunApprovalResponse> {
  return request<ResumeAgentRunApprovalResponse>(
    `/workspaces/${workspaceId}/agent-runs/${executionId}/approvals/${approvalId}/resume`,
    { method: 'POST' },
  );
}

export function rollbackAgentRunApproval(
  workspaceId: string,
  executionId: string,
  approvalId: string,
): Promise<RollbackAgentRunApprovalResponse> {
  return request<RollbackAgentRunApprovalResponse>(
    `/workspaces/${workspaceId}/agent-runs/${executionId}/approvals/${approvalId}/rollback`,
    { method: 'POST' },
  );
}

/**
 * Operator recovery for non-actionable proposal batches.
 * Body: `{ reason, operatorId }`. Does not retry. Authorization header is only
 * attached when {@link setOperatorRecoveryTokenOverride} (or `options.operatorToken`)
 * supplies a token — the UI never hard-codes or displays that secret.
 */
export function recoverIncompleteProposalBatch(
  workspaceId: string,
  executionId: string,
  input: RecoverIncompleteProposalBatchRequest,
  options?: { operatorToken?: string },
): Promise<RecoverIncompleteProposalBatchResponse> {
  const token = (options?.operatorToken ?? operatorRecoveryTokenOverride)?.trim() || null;
  const headers: Record<string, string> = {};
  if (token) {
    headers[OPERATOR_RECOVERY_TOKEN_HEADER] = token;
  }

  return request<RecoverIncompleteProposalBatchResponse>(
    `/workspaces/${workspaceId}/agent-runs/${executionId}/proposal-batch/recover-incomplete`,
    {
      method: 'POST',
      headers,
      body: JSON.stringify({
        reason: input.reason,
        operatorId: input.operatorId,
      }),
    },
  );
}

