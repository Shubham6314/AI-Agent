/**
 * Shared contracts for LangGraph multi-agent planning runs.
 * Milestone 6.1: analysis → plan → review → task breakdown.
 * Milestone 6.2.6: optional controlled file-change proposal → WAITING_APPROVAL.
 * Milestone 7.1.1: durable LangGraph checkpoint pause/resume after human apply.
 * Agents never write the filesystem directly.
 */

import type { ProposalBatchRecoveryAudit } from './file-approval';
import { parseProposalBatchRecoveryAudit } from './file-approval';

export const AGENT_TASK_MAX_LENGTH = 4_000;
export const AGENT_MAX_REVIEW_REVISIONS = 2;
export const AGENT_PROPOSED_CONTENT_MAX_BYTES = 1024 * 1024;
/** Default max file proposals per agent run (env: AGENT_MAX_PROPOSED_FILES_PER_RUN). */
export const AGENT_MAX_PROPOSED_FILES_PER_RUN = 5;
/** Hard upper bound for AGENT_MAX_PROPOSED_FILES_PER_RUN configuration. */
export const AGENT_MAX_PROPOSED_FILES_PER_RUN_CAP = 20;

export type AgentExecutionStatus =
  | 'PENDING'
  | 'RUNNING'
  | 'WAITING_APPROVAL'
  | 'SUCCEEDED'
  | 'FAILED'
  | 'CANCELLED'
  | 'DEPENDENCY_UNAVAILABLE';

export interface AgentCodeChunkRef {
  filePath: string;
  language: string | null;
  startLine: number;
  endLine: number;
  /** Short excerpt only — avoid storing full file bodies in history. */
  excerpt: string;
  similarity?: number;
}

export interface AgentImplementationPlan {
  summary: string;
  steps: string[];
  filesLikelyToChange: string[];
  dependencies: string[];
  risks: string[];
}

export interface AgentActionableTask {
  id: string;
  title: string;
  description: string;
  dependsOn: string[];
  validation: string;
}

/** Structured agent file-change proposal (CREATE/MODIFY only). */
export interface AgentFileChangeProposalDraft {
  filePath: string;
  changeType: 'CREATE' | 'MODIFY';
  /** Complete resulting UTF-8 file content (not a partial patch). */
  proposedContent: string;
}

/** Compact proposal summary returned on the workflow response (no full file body). */
export interface AgentProposedFileChangeSummary {
  filePath: string;
  changeType: 'CREATE' | 'MODIFY';
  proposedContentBytes: number;
  fileChangeId: string;
  approvalId: string;
}

/** Persisted / API step lifecycle. PENDING/RUNNING support live activity tracking. */
export type AgentRunStepStatus =
  | 'PENDING'
  | 'RUNNING'
  | 'SUCCEEDED'
  | 'FAILED'
  | 'SKIPPED';

export interface AgentRunStepSummary {
  stepIndex: number;
  type: string;
  name: string;
  status: AgentRunStepStatus;
  error?: string;
  /** Compact output for UI (no large code dumps). */
  output?: Record<string, unknown>;
}

/** AI-engine → Nest: upsert workflow steps for live activity tracking. */
export interface UpsertAgentRunActivityStepsRequest {
  steps: AgentRunStepSummary[];
}

export interface UpsertAgentRunActivityStepsResponse {
  executionId: string;
  upserted: number;
}

export interface StartAgentRunRequest {
  task: string;
}

export interface AgentRunResult {
  executionId: string;
  workspaceId: string;
  status: AgentExecutionStatus;
  userTask: string;
  analysis: string | null;
  implementationPlan: AgentImplementationPlan | null;
  reviewFeedback: string | null;
  reviewApproved: boolean;
  revisionCount: number;
  actionableTasks: AgentActionableTask[];
  relevantCodeChunks: AgentCodeChunkRef[];
  /** All proposed file-change summaries for this run (0..N). */
  proposedFileChanges: AgentProposedFileChangeSummary[];
  /**
   * Compatibility field for Nest/single-file consumers.
   * Prefer `proposedFileChanges`. When present, equals the first array item (or null if empty).
   */
  proposedFileChange: AgentProposedFileChangeSummary | null;
  steps: AgentRunStepSummary[];
  errors: string[];
  startedAt: string;
  completedAt: string | null;
  /**
   * Durable operator-recovery audit from AgentRun.proposalRecoveryAudit.
   * Null when the run was never operator-recovered. Present after refresh so the UI
   * can show the real audit without inferring from Approval.reason.
   */
  proposalRecoveryAudit: ProposalBatchRecoveryAudit | null;
}

/** Nest → AI engine internal workflow request. */
export interface AgentWorkflowRequest {
  executionId: string;
  workspaceId: string;
  task: string;
  /** Nest API base URL for semantic search (AI engine must not touch Postgres business data). */
  nestApiBaseUrl: string;
  maxRevisions?: number;
}

/**
 * Nest → AI engine resume after successful human apply.
 * APPROVE and APPLY remain separate; this is an explicit continuation action.
 */
export interface AgentWorkflowResumeRequest {
  executionId: string;
  workspaceId: string;
  /** Triggering approval identity (preserved for single-file and batch resume). */
  approvalId: string;
  fileChangeId?: string;
  /** Full batch approval identities when resuming a multi-file proposal. */
  approvalIds?: string[];
  /** Full batch FileChange identities when resuming a multi-file proposal. */
  fileChangeIds?: string[];
  appliedAt?: string;
  action: 'continue_after_apply';
  nestApiBaseUrl: string;
}

export interface AgentWorkflowResponse {
  executionId: string;
  workspaceId: string;
  status: AgentExecutionStatus;
  userTask: string;
  analysis: string | null;
  implementationPlan: AgentImplementationPlan | null;
  reviewFeedback: string | null;
  reviewApproved: boolean;
  revisionCount: number;
  actionableTasks: AgentActionableTask[];
  relevantCodeChunks: AgentCodeChunkRef[];
  /** All proposed file-change summaries for this run (0..N). */
  proposedFileChanges: AgentProposedFileChangeSummary[];
  /**
   * Compatibility field for Nest/single-file consumers.
   * Prefer `proposedFileChanges`. When present, equals the first array item (or null if empty).
   */
  proposedFileChange: AgentProposedFileChangeSummary | null;
  steps: AgentRunStepSummary[];
  errors: string[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isString(value: unknown): value is string {
  return typeof value === 'string';
}

export function parseStartAgentRunRequest(body: unknown): StartAgentRunRequest {
  if (!isRecord(body)) throw new Error('Request body must be an object');
  if (!isString(body.task)) throw new Error('task is required');
  const task = body.task.trim();
  if (!task) throw new Error('task must not be empty');
  if (task.length > AGENT_TASK_MAX_LENGTH) {
    throw new Error(`task must be at most ${AGENT_TASK_MAX_LENGTH} characters`);
  }
  return { task };
}

const AGENT_RUN_STEP_STATUSES: ReadonlySet<string> = new Set([
  'PENDING',
  'RUNNING',
  'SUCCEEDED',
  'FAILED',
  'SKIPPED',
]);

function parseAgentRunStepSummary(value: unknown, index: number): AgentRunStepSummary {
  if (!isRecord(value)) {
    throw new Error(`steps[${index}] must be an object`);
  }
  if (typeof value.stepIndex !== 'number' || !Number.isInteger(value.stepIndex) || value.stepIndex < 0) {
    throw new Error(`steps[${index}].stepIndex must be a non-negative integer`);
  }
  if (!isString(value.type) || !value.type.trim()) {
    throw new Error(`steps[${index}].type is required`);
  }
  if (!isString(value.name) || !value.name.trim()) {
    throw new Error(`steps[${index}].name is required`);
  }
  if (!isString(value.status) || !AGENT_RUN_STEP_STATUSES.has(value.status)) {
    throw new Error(`steps[${index}].status is invalid`);
  }
  const step: AgentRunStepSummary = {
    stepIndex: value.stepIndex,
    type: value.type.trim(),
    name: value.name.trim(),
    status: value.status as AgentRunStepStatus,
  };
  if (value.error !== undefined) {
    if (!isString(value.error)) {
      throw new Error(`steps[${index}].error must be a string when provided`);
    }
    step.error = value.error;
  }
  if (value.output !== undefined) {
    if (!isRecord(value.output)) {
      throw new Error(`steps[${index}].output must be an object when provided`);
    }
    step.output = value.output;
  }
  return step;
}

export function parseUpsertAgentRunActivityStepsRequest(
  body: unknown,
): UpsertAgentRunActivityStepsRequest {
  if (!isRecord(body)) throw new Error('Request body must be an object');
  if (!Array.isArray(body.steps)) throw new Error('steps must be an array');
  if (body.steps.length === 0) throw new Error('steps must not be empty');
  if (body.steps.length > 100) throw new Error('steps must contain at most 100 items');
  return { steps: body.steps.map((step, index) => parseAgentRunStepSummary(step, index)) };
}

export function parseAgentWorkflowRequest(body: unknown): AgentWorkflowRequest {
  if (!isRecord(body)) throw new Error('Request body must be an object');
  if (!isString(body.executionId) || !body.executionId.trim()) {
    throw new Error('executionId is required');
  }
  if (!isString(body.workspaceId) || !body.workspaceId.trim()) {
    throw new Error('workspaceId is required');
  }
  if (!isString(body.task) || !body.task.trim()) {
    throw new Error('task is required');
  }
  if (!isString(body.nestApiBaseUrl) || !body.nestApiBaseUrl.trim()) {
    throw new Error('nestApiBaseUrl is required');
  }
  let maxRevisions = AGENT_MAX_REVIEW_REVISIONS;
  if (body.maxRevisions !== undefined) {
    if (typeof body.maxRevisions !== 'number' || !Number.isInteger(body.maxRevisions) || body.maxRevisions < 0) {
      throw new Error('maxRevisions must be a non-negative integer');
    }
    maxRevisions = body.maxRevisions;
  }
  return {
    executionId: body.executionId.trim(),
    workspaceId: body.workspaceId.trim(),
    task: body.task.trim(),
    nestApiBaseUrl: body.nestApiBaseUrl.trim().replace(/\/$/, ''),
    maxRevisions,
  };
}

/**
 * Parse a non-empty list of unique trimmed string IDs.
 * Rejects empty entries and duplicates.
 */
export function parseUniqueIdList(fieldName: string, value: unknown): string[] {
  if (!Array.isArray(value)) {
    throw new Error(`${fieldName} must be an array when provided`);
  }
  if (value.length === 0) {
    throw new Error(`${fieldName} must not be empty when provided`);
  }

  const ids: string[] = [];
  const seen = new Set<string>();
  for (const item of value) {
    if (!isString(item) || !item.trim()) {
      throw new Error(`${fieldName} entries must be non-empty strings`);
    }
    const id = item.trim();
    if (seen.has(id)) {
      throw new Error(`${fieldName} must not contain duplicate IDs`);
    }
    seen.add(id);
    ids.push(id);
  }
  return ids;
}

export function parseAgentWorkflowResumeRequest(body: unknown): AgentWorkflowResumeRequest {
  if (!isRecord(body)) throw new Error('Request body must be an object');
  if (!isString(body.executionId) || !body.executionId.trim()) {
    throw new Error('executionId is required');
  }
  if (!isString(body.workspaceId) || !body.workspaceId.trim()) {
    throw new Error('workspaceId is required');
  }
  if (!isString(body.approvalId) || !body.approvalId.trim()) {
    throw new Error('approvalId is required');
  }
  if (body.action !== 'continue_after_apply') {
    throw new Error('action must be continue_after_apply');
  }
  if (!isString(body.nestApiBaseUrl) || !body.nestApiBaseUrl.trim()) {
    throw new Error('nestApiBaseUrl is required');
  }

  let fileChangeId: string | undefined;
  if (body.fileChangeId !== undefined) {
    if (!isString(body.fileChangeId) || !body.fileChangeId.trim()) {
      throw new Error('fileChangeId must be a non-empty string when provided');
    }
    fileChangeId = body.fileChangeId.trim();
  }

  let approvalIds: string[] | undefined;
  if (body.approvalIds !== undefined) {
    approvalIds = parseUniqueIdList('approvalIds', body.approvalIds);
  }

  let fileChangeIds: string[] | undefined;
  if (body.fileChangeIds !== undefined) {
    fileChangeIds = parseUniqueIdList('fileChangeIds', body.fileChangeIds);
  }

  let appliedAt: string | undefined;
  if (body.appliedAt !== undefined) {
    if (!isString(body.appliedAt) || !body.appliedAt.trim()) {
      throw new Error('appliedAt must be a non-empty string when provided');
    }
    appliedAt = body.appliedAt.trim();
  }

  return {
    executionId: body.executionId.trim(),
    workspaceId: body.workspaceId.trim(),
    approvalId: body.approvalId.trim(),
    action: 'continue_after_apply',
    nestApiBaseUrl: body.nestApiBaseUrl.trim().replace(/\/$/, ''),
    ...(fileChangeId ? { fileChangeId } : {}),
    ...(approvalIds ? { approvalIds } : {}),
    ...(fileChangeIds ? { fileChangeIds } : {}),
    ...(appliedAt ? { appliedAt } : {}),
  };
}

function looksAbsoluteFilePath(filePath: string): boolean {
  if (filePath.startsWith('/') || filePath.startsWith('\\')) return true;
  return /^[A-Za-z]:[\\/]/.test(filePath);
}

function utf8ByteLength(text: string): number {
  return new TextEncoder().encode(text).byteLength;
}

/**
 * Validate structured agent proposal output.
 * Rejects DELETE/RENAME, absolute paths, traversal, and empty content.
 */
export function parseAgentFileChangeProposalDraft(
  value: unknown,
): AgentFileChangeProposalDraft {
  if (!isRecord(value)) {
    throw new Error('Proposal must be an object');
  }

  if (value.changeType === 'DELETE' || value.changeType === 'RENAME') {
    throw new Error(`Unsupported changeType: ${value.changeType}`);
  }
  if (value.changeType !== 'CREATE' && value.changeType !== 'MODIFY') {
    throw new Error('changeType must be CREATE or MODIFY');
  }

  const filePath = typeof value.filePath === 'string' ? value.filePath.trim() : '';
  if (!filePath) {
    throw new Error('filePath is required');
  }
  if (filePath.includes('..')) {
    throw new Error('filePath must be a relative path without ..');
  }
  if (looksAbsoluteFilePath(filePath)) {
    throw new Error('filePath must be a workspace-relative path');
  }

  if (typeof value.proposedContent !== 'string') {
    throw new Error('proposedContent must be a string');
  }
  if (value.proposedContent.length === 0) {
    throw new Error('proposedContent must not be empty');
  }
  if (utf8ByteLength(value.proposedContent) > AGENT_PROPOSED_CONTENT_MAX_BYTES) {
    throw new Error('proposedContent exceeds maximum size');
  }

  return {
    filePath: filePath.replace(/\\/g, '/'),
    changeType: value.changeType,
    proposedContent: value.proposedContent,
  };
}

function isAgentProposedFileChangeSummary(value: unknown): value is AgentProposedFileChangeSummary {
  return (
    isRecord(value) &&
    isString(value.filePath) &&
    (value.changeType === 'CREATE' || value.changeType === 'MODIFY') &&
    typeof value.proposedContentBytes === 'number' &&
    isString(value.fileChangeId) &&
    isString(value.approvalId)
  );
}

/**
 * Normalize proposal fields for Nest/AI-engine consumers.
 * Prefers the plural array; falls back to the singular compatibility field.
 */
export function resolveProposedFileChanges(
  proposedFileChanges: AgentProposedFileChangeSummary[] | null | undefined,
  proposedFileChange: AgentProposedFileChangeSummary | null | undefined,
): AgentProposedFileChangeSummary[] {
  if (Array.isArray(proposedFileChanges)) {
    return proposedFileChanges;
  }
  if (proposedFileChange) {
    return [proposedFileChange];
  }
  return [];
}

/** Compatibility singular view of the first proposed file change. */
export function firstProposedFileChange(
  proposedFileChanges: AgentProposedFileChangeSummary[],
): AgentProposedFileChangeSummary | null {
  return proposedFileChanges[0] ?? null;
}

export function isAgentWorkflowResponse(value: unknown): value is AgentWorkflowResponse {
  if (!isRecord(value)) return false;
  const proposedSingularOk =
    value.proposedFileChange === undefined ||
    value.proposedFileChange === null ||
    isAgentProposedFileChangeSummary(value.proposedFileChange);
  const proposedPluralOk =
    value.proposedFileChanges === undefined ||
    (Array.isArray(value.proposedFileChanges) &&
      value.proposedFileChanges.every(isAgentProposedFileChangeSummary));
  return (
    isString(value.executionId) &&
    isString(value.workspaceId) &&
    isString(value.status) &&
    isString(value.userTask) &&
    typeof value.reviewApproved === 'boolean' &&
    typeof value.revisionCount === 'number' &&
    Array.isArray(value.actionableTasks) &&
    Array.isArray(value.relevantCodeChunks) &&
    Array.isArray(value.steps) &&
    Array.isArray(value.errors) &&
    proposedSingularOk &&
    proposedPluralOk
  );
}

export function isAgentRunResult(value: unknown): value is AgentRunResult {
  if (!isAgentWorkflowResponse(value) || !isString((value as AgentRunResult).startedAt)) {
    return false;
  }
  const audit = (value as AgentRunResult).proposalRecoveryAudit;
  // Undefined remains accepted for older payloads; Nest always returns null|audit.
  if (audit === undefined || audit === null) return true;
  return parseProposalBatchRecoveryAudit(audit) !== null;
}
