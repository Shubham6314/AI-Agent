/**
 * Nest API contracts for file-change approval / apply / rollback flows.
 * Persists FileChange + Approval metadata — Nest never mutates workspace files.
 */

import { buildUnifiedDiff } from './file-diff';
import type { FileChangeProposalType } from './file-ops';

export type ApprovalDecisionStatus = 'PENDING' | 'APPROVED' | 'REJECTED' | 'EXPIRED';

export type AgentRunApprovalStatus =
  | 'PENDING'
  | 'RUNNING'
  | 'WAITING_APPROVAL'
  | 'SUCCEEDED'
  | 'FAILED'
  | 'CANCELLED'
  | 'DEPENDENCY_UNAVAILABLE';

export type FileChangeBackupType = 'NON_EXISTENT' | 'CONTENT';

/** Backup snapshot used for explicit rollback (stored inside FileChange.diff JSON). */
export interface FileChangeBackup {
  type: FileChangeBackupType;
  /** Present when type === CONTENT (MODIFY original). */
  content?: string;
}

/** Payload stored inside FileChange.diff (JSON string). */
export interface FileChangeDiffPayload {
  summary: string;
  /** Unified diff text for UI consumption (CREATE/MODIFY). */
  unifiedDiff: string;
  proposedContent: string;
  proposedContentBytes: number;
  currentContentBytes: number | null;
  /** Exact on-disk content at proposal time (MODIFY); used for stale apply checks. */
  currentContent?: string | null;
  /** Rollback backup captured at proposal/apply time. */
  backup: FileChangeBackup;
  /** ISO timestamp set after a successful apply. */
  appliedAt?: string | null;
  /** ISO timestamp set after a successful rollback (double-rollback guard). */
  rolledBackAt?: string | null;
}

export interface ApplyAgentRunApprovalResponse {
  executionId: string;
  workspaceId: string;
  /**
   * Successful apply persists appliedAt but does NOT finish the LangGraph run.
   * The run stays WAITING_APPROVAL until an explicit resume completes the graph.
   */
  agentRunStatus: 'WAITING_APPROVAL';
  approval: AgentRunApprovalSummary;
  fileChange: AgentRunFileChangeSummary;
  apply: {
    filePath: string;
    changeType: FileChangeProposalType;
    bytesWritten: number;
    previousContentBytes: number | null;
  };
}

/** Explicit resume after successful apply (separate from approve + apply). */
export interface ResumeAgentRunApprovalResponse {
  executionId: string;
  workspaceId: string;
  /** Final/current AgentRun status after the resume attempt. */
  agentRunStatus: AgentRunApprovalStatus;
  /** True only when Nest accepted the resume and invoked LangGraph continuation. */
  resumeAccepted: boolean;
  /** True only when the resumed graph reached a terminal completion (not still waiting). */
  graphContinuationCompleted: boolean;
  /**
   * Present when apply succeeded but graph continuation could not finish cleanly
   * and the AgentRun was left recoverable (still WAITING_APPROVAL).
   * Null on successful completion.
   */
  recoverableFailure: string | null;
  approval: AgentRunApprovalSummary;
  fileChange: AgentRunFileChangeSummary | null;
  workflow: {
    status: AgentRunApprovalStatus;
    steps: Array<{
      stepIndex: number;
      type: string;
      name: string;
      status: 'PENDING' | 'RUNNING' | 'SUCCEEDED' | 'FAILED' | 'SKIPPED';
      error?: string;
      output?: Record<string, unknown>;
    }>;
    errors: string[];
  };
}

export interface RollbackAgentRunApprovalResponse {
  executionId: string;
  workspaceId: string;
  agentRunStatus: AgentRunApprovalStatus;
  approval: AgentRunApprovalSummary;
  fileChange: AgentRunFileChangeSummary;
  rollback: {
    filePath: string;
    changeType: FileChangeProposalType;
    action: 'DELETED' | 'RESTORED';
  };
}

/**
 * Durable proposal-batch persistence lifecycle (mirrors Prisma ProposalPersistenceStatus).
 *
 * Legacy policy: pre-migration AgentRuns remain NONE. NONE is never treated as a
 * complete approval batch — even when Approval rows already exist. Approve/apply/
 * resume require COMPLETE. Operator cleanup of stuck NONE/IN_PROGRESS/INCOMPLETE
 * batches belongs to C4B.
 */
export type ProposalPersistenceStatus =
  | 'NONE'
  | 'IN_PROGRESS'
  | 'COMPLETE'
  | 'INCOMPLETE';

export interface ProposalPersistenceLifecycle {
  status: ProposalPersistenceStatus;
  intendedCount: number | null;
  persistedCount: number;
}

export interface CreateAgentRunFileChangeProposalRequest {
  filePath: string;
  changeType: FileChangeProposalType;
  proposedContent: string;
  /**
   * Intended size of the proposal batch for this AgentRun.
   * Required for every proposal in a tracked batch (single-file = 1).
   * Must be identical across all proposals in the same batch.
   */
  proposalIntendedCount: number;
}

export interface AgentRunFileChangeSummary {
  id: string;
  path: string;
  changeType: FileChangeProposalType;
  /** Compact summary only — never the full proposed file body. */
  diffSummary: string;
  /** Unified diff safe for UI display (may be empty when payload is legacy). */
  unifiedDiff: string;
  proposedContentBytes: number;
  appliedAt: string | null;
  rolledBackAt: string | null;
}

export interface AgentRunApprovalSummary {
  id: string;
  status: ApprovalDecisionStatus;
  reason: string | null;
  decidedAt: string | null;
  createdAt: string;
  /** Durable 1:1 link — never inferred from timestamps or array position. */
  fileChangeId: string | null;
}

/**
 * Derived multi-approval batch status (not a Prisma enum).
 *
 * Precedence when multiple conditions apply (highest first):
 * 1. INCONSISTENT — required approval missing/invalid FileChange link
 * 2. REJECTED — at least one required approval is REJECTED
 * 3. PENDING — at least one required approval is still PENDING
 * 4. ROLLED_BACK — at least one linked file has rolledBackAt
 * 5. APPROVED — all required approvals APPROVED, but one+ files unapplied
 * 6. APPLIED — all required approvals APPROVED, all linked files applied, none rolled back
 *
 * EXPIRED approvals are cancelled siblings (e.g. after batch rejection) and are not
 * "required" for APPROVED/APPLIED derivation, but do not clear REJECTED/PENDING signals.
 */
export type ApprovalBatchStatus =
  | 'PENDING'
  | 'REJECTED'
  | 'APPROVED'
  | 'APPLIED'
  | 'ROLLED_BACK'
  | 'INCONSISTENT';

export interface ApprovalBatchState {
  status: ApprovalBatchStatus;
  hasPending: boolean;
  hasRejected: boolean;
  hasExpired: boolean;
  hasApproved: boolean;
  hasApplied: boolean;
  hasRolledBack: boolean;
  hasInconsistent: boolean;
  /** Approvals that participate in resume readiness (excludes EXPIRED). */
  requiredCount: number;
  approvedCount: number;
  appliedCount: number;
}

/** One Approval paired with its exact linked FileChange (via fileChangeId). */
export interface AgentRunApprovalFileChangePair {
  approval: AgentRunApprovalSummary;
  fileChange: AgentRunFileChangeSummary | null;
}

/** Input row for {@link deriveApprovalBatchState}. */
export interface ApprovalBatchInput {
  id: string;
  status: ApprovalDecisionStatus;
  fileChangeId: string | null;
  /** Linked FileChange id when the relation loaded; must match fileChangeId when present. */
  linkedFileChangeId?: string | null;
  appliedAt?: string | null;
  rolledBackAt?: string | null;
}

export interface CreateAgentRunFileChangeProposalResponse {
  executionId: string;
  workspaceId: string;
  agentRunStatus: 'WAITING_APPROVAL';
  fileChange: AgentRunFileChangeSummary;
  approval: AgentRunApprovalSummary;
  /** Durable proposal-batch lifecycle after this persist. */
  proposalPersistence: ProposalPersistenceLifecycle;
}

export interface AgentRunPendingApprovalResponse {
  executionId: string;
  workspaceId: string;
  agentRunStatus: AgentRunApprovalStatus;
  /**
   * Convenience: first PENDING approval if any, else the newest approval.
   * Prefer `approvals` for multi-file batches — do not zip this with `fileChanges` by index.
   */
  approval: AgentRunApprovalSummary | null;
  /**
   * Convenience flat list of linked FileChange summaries from `approvals`.
   * Prefer `approvals[i].fileChange` for exact pairing via fileChangeId.
   */
  fileChanges: AgentRunFileChangeSummary[];
  /** All approvals for the run with their exact linked FileChanges. */
  approvals: AgentRunApprovalFileChangePair[];
  /** Derived batch status + flags (not persisted). */
  batch: ApprovalBatchState;
  /** Durable proposal-batch persistence lifecycle (source of truth for readiness). */
  proposalPersistence: ProposalPersistenceLifecycle;
}

export interface RejectAgentRunApprovalRequest {
  reason?: string;
}

export interface DecideAgentRunApprovalResponse {
  executionId: string;
  workspaceId: string;
  agentRunStatus: AgentRunApprovalStatus;
  approval: AgentRunApprovalSummary;
}

/**
 * Operator recovery of a non-actionable proposal batch (Milestone 7.1.3C4B).
 * Requires a non-empty reason and operator identity for the audit record.
 * Authorization is enforced separately via the operator recovery token header.
 */
export interface RecoverIncompleteProposalBatchRequest {
  reason: string;
  /** Stable operator identity recorded in the recovery audit (not a secret). */
  operatorId: string;
}

/** Durable audit payload persisted on AgentRun.proposalRecoveryAudit. */
export interface ProposalBatchRecoveryAudit {
  operatorId: string;
  reason: string;
  recoveredAt: string;
  agentRunId: string;
  proposalPersistenceStatus: ProposalPersistenceStatus;
  expiredApprovalIds: string[];
  pendingApprovalsExpired: number;
  hasAppliedChangesRemaining: boolean;
}

export interface RecoverIncompleteProposalBatchResponse {
  executionId: string;
  workspaceId: string;
  agentRunStatus: 'CANCELLED';
  proposalPersistence: ProposalPersistenceLifecycle;
  pendingApprovalsExpired: number;
  expiredApprovalIds: string[];
  /** True when any linked FileChange still has appliedAt and no rolledBackAt. */
  hasAppliedChangesRemaining: boolean;
  recovery: ProposalBatchRecoveryAudit;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function looksAbsoluteFilePath(filePath: string): boolean {
  if (filePath.startsWith('/') || filePath.startsWith('\\')) {
    return true;
  }
  return /^[A-Za-z]:[\\/]/.test(filePath);
}

export function parseCreateAgentRunFileChangeProposalRequest(
  body: unknown,
): CreateAgentRunFileChangeProposalRequest {
  if (!isRecord(body)) {
    throw new Error('Request body must be an object');
  }

  const filePath = typeof body.filePath === 'string' ? body.filePath.trim() : '';
  if (!filePath) {
    throw new Error('filePath is required');
  }
  if (filePath.includes('..')) {
    throw new Error('filePath must be a relative path without ..');
  }
  if (looksAbsoluteFilePath(filePath)) {
    throw new Error('filePath must be a workspace-relative path');
  }

  if (body.changeType !== 'CREATE' && body.changeType !== 'MODIFY') {
    throw new Error('changeType must be CREATE or MODIFY');
  }

  if (typeof body.proposedContent !== 'string') {
    throw new Error('proposedContent must be a string');
  }

  if (
    typeof body.proposalIntendedCount !== 'number' ||
    !Number.isInteger(body.proposalIntendedCount) ||
    body.proposalIntendedCount < 1
  ) {
    throw new Error('proposalIntendedCount must be a positive integer');
  }

  return {
    filePath: filePath.replace(/\\/g, '/'),
    changeType: body.changeType,
    proposedContent: body.proposedContent,
    proposalIntendedCount: body.proposalIntendedCount,
  };
}

export function parseRejectAgentRunApprovalRequest(
  body: unknown,
): RejectAgentRunApprovalRequest {
  if (body === undefined || body === null) {
    return {};
  }
  if (!isRecord(body)) {
    throw new Error('Request body must be an object');
  }
  if (body.reason === undefined || body.reason === null) {
    return {};
  }
  if (typeof body.reason !== 'string') {
    throw new Error('reason must be a string');
  }
  const reason = body.reason.trim();
  return reason ? { reason } : {};
}

export function parseRecoverIncompleteProposalBatchRequest(
  body: unknown,
): RecoverIncompleteProposalBatchRequest {
  if (!isRecord(body)) {
    throw new Error('Request body must be an object');
  }

  if (typeof body.reason !== 'string') {
    throw new Error('reason is required and must be a non-empty string');
  }
  const reason = body.reason.trim();
  if (!reason) {
    throw new Error('reason is required and must be a non-empty string');
  }

  if (typeof body.operatorId !== 'string') {
    throw new Error('operatorId is required and must be a non-empty string');
  }
  const operatorId = body.operatorId.trim();
  if (!operatorId) {
    throw new Error('operatorId is required and must be a non-empty string');
  }

  return { reason, operatorId };
}

/**
 * Parse durable AgentRun.proposalRecoveryAudit JSON.
 * Returns null for missing/invalid payloads (never throws).
 */
export function parseProposalBatchRecoveryAudit(
  value: unknown,
): ProposalBatchRecoveryAudit | null {
  if (value == null) return null;
  if (!isRecord(value)) return null;

  const proposalPersistenceStatus = value.proposalPersistenceStatus;
  if (
    proposalPersistenceStatus !== 'NONE' &&
    proposalPersistenceStatus !== 'IN_PROGRESS' &&
    proposalPersistenceStatus !== 'COMPLETE' &&
    proposalPersistenceStatus !== 'INCOMPLETE'
  ) {
    return null;
  }

  if (typeof value.operatorId !== 'string' || !value.operatorId.trim()) return null;
  if (typeof value.reason !== 'string' || !value.reason.trim()) return null;
  if (typeof value.recoveredAt !== 'string' || !value.recoveredAt.trim()) return null;
  if (typeof value.agentRunId !== 'string' || !value.agentRunId.trim()) return null;
  if (typeof value.pendingApprovalsExpired !== 'number' || !Number.isFinite(value.pendingApprovalsExpired)) {
    return null;
  }
  if (typeof value.hasAppliedChangesRemaining !== 'boolean') return null;
  if (!Array.isArray(value.expiredApprovalIds)) return null;

  const expiredApprovalIds: string[] = [];
  for (const item of value.expiredApprovalIds) {
    if (typeof item !== 'string' || !item.trim()) return null;
    expiredApprovalIds.push(item.trim());
  }

  return {
    operatorId: value.operatorId.trim(),
    reason: value.reason.trim(),
    recoveredAt: value.recoveredAt.trim(),
    agentRunId: value.agentRunId.trim(),
    proposalPersistenceStatus,
    expiredApprovalIds,
    pendingApprovalsExpired: value.pendingApprovalsExpired,
    hasAppliedChangesRemaining: value.hasAppliedChangesRemaining,
  };
}

export function buildFileChangeBackup(
  changeType: FileChangeProposalType,
  currentContent: string | null | undefined,
): FileChangeBackup {
  if (changeType === 'CREATE') {
    return { type: 'NON_EXISTENT' };
  }
  if (typeof currentContent !== 'string') {
    throw new Error('MODIFY backup requires currentContent');
  }
  return { type: 'CONTENT', content: currentContent };
}

function utf8ByteLength(text: string): number {
  return new TextEncoder().encode(text).byteLength;
}

export function buildFileChangeDiffPayload(input: {
  filePath: string;
  changeType: FileChangeProposalType;
  proposedContent: string;
  currentContent: string | null;
  summary?: string;
}): FileChangeDiffPayload {
  const proposedContentBytes = utf8ByteLength(input.proposedContent);
  const currentContentBytes =
    input.currentContent === null ? null : utf8ByteLength(input.currentContent);
  const backup = buildFileChangeBackup(input.changeType, input.currentContent);
  const unifiedDiff = buildUnifiedDiff(
    input.filePath,
    input.changeType === 'CREATE' ? null : input.currentContent,
    input.proposedContent,
  );
  const summary =
    input.summary ??
    (input.changeType === 'CREATE'
      ? `CREATE ${input.filePath} (${proposedContentBytes} bytes)`
      : `MODIFY ${input.filePath} (${currentContentBytes ?? 0} → ${proposedContentBytes} bytes)`);

  return {
    summary,
    unifiedDiff,
    proposedContent: input.proposedContent,
    proposedContentBytes,
    currentContentBytes,
    currentContent: input.currentContent,
    backup,
    appliedAt: null,
    rolledBackAt: null,
  };
}

export function serializeFileChangeDiffPayload(payload: FileChangeDiffPayload): string {
  return JSON.stringify(payload);
}

function parseBackup(value: unknown): FileChangeBackup | null {
  if (!isRecord(value)) return null;
  if (value.type === 'NON_EXISTENT') {
    return { type: 'NON_EXISTENT' };
  }
  if (value.type === 'CONTENT' && typeof value.content === 'string') {
    return { type: 'CONTENT', content: value.content };
  }
  return null;
}

export function parseFileChangeDiffPayload(raw: string | null | undefined): FileChangeDiffPayload | null {
  if (!raw) return null;
  try {
    const value = JSON.parse(raw) as unknown;
    if (!isRecord(value)) return null;
    if (typeof value.summary !== 'string') return null;
    if (typeof value.proposedContent !== 'string') return null;
    if (typeof value.proposedContentBytes !== 'number' || !Number.isFinite(value.proposedContentBytes)) {
      return null;
    }
    if (
      !(
        value.currentContentBytes === null ||
        (typeof value.currentContentBytes === 'number' && Number.isFinite(value.currentContentBytes))
      )
    ) {
      return null;
    }

    let currentContent: string | null | undefined;
    if (value.currentContent === undefined) {
      currentContent = undefined;
    } else if (value.currentContent === null || typeof value.currentContent === 'string') {
      currentContent = value.currentContent;
    } else {
      return null;
    }

    let appliedAt: string | null | undefined;
    if (value.appliedAt === undefined) {
      appliedAt = undefined;
    } else if (value.appliedAt === null || typeof value.appliedAt === 'string') {
      appliedAt = value.appliedAt;
    } else {
      return null;
    }

    let rolledBackAt: string | null | undefined;
    if (value.rolledBackAt === undefined) {
      rolledBackAt = undefined;
    } else if (value.rolledBackAt === null || typeof value.rolledBackAt === 'string') {
      rolledBackAt = value.rolledBackAt;
    } else {
      return null;
    }

    // Legacy payloads may omit backup/unifiedDiff — reconstruct when possible.
    let backup = parseBackup(value.backup);
    if (!backup) {
      if (currentContent === null || currentContent === undefined) {
        backup = { type: 'NON_EXISTENT' };
      } else if (typeof currentContent === 'string') {
        backup = { type: 'CONTENT', content: currentContent };
      } else {
        return null;
      }
    }

    // Do not reconstruct unifiedDiff from proposedContent — that would leak full
    // file bodies into API summaries for legacy rows. New proposals always store it.
    const unifiedDiff = typeof value.unifiedDiff === 'string' ? value.unifiedDiff : '';

    return {
      summary: value.summary,
      unifiedDiff,
      proposedContent: value.proposedContent,
      proposedContentBytes: value.proposedContentBytes,
      currentContentBytes: value.currentContentBytes,
      currentContent: currentContent ?? null,
      backup,
      appliedAt: appliedAt ?? null,
      rolledBackAt: rolledBackAt ?? null,
    };
  } catch {
    return null;
  }
}

export function toFileChangeSummary(
  id: string,
  path: string,
  changeType: string,
  diff: string | null,
): AgentRunFileChangeSummary | null {
  if (changeType !== 'CREATE' && changeType !== 'MODIFY') {
    return null;
  }
  const payload = parseFileChangeDiffPayload(diff);
  return {
    id,
    path,
    changeType,
    diffSummary: payload?.summary ?? (diff && !diff.startsWith('{') ? diff : `${changeType} ${path}`),
    unifiedDiff: payload?.unifiedDiff ?? '',
    proposedContentBytes: payload?.proposedContentBytes ?? 0,
    appliedAt: payload?.appliedAt ?? null,
    rolledBackAt: payload?.rolledBackAt ?? null,
  };
}

function isValidLinkedFileChange(item: ApprovalBatchInput): boolean {
  if (!item.fileChangeId) {
    return false;
  }
  if (item.linkedFileChangeId == null || item.linkedFileChangeId === undefined) {
    return false;
  }
  return item.linkedFileChangeId === item.fileChangeId;
}

/**
 * Pure batch-state derivation for multi Approval/FileChange pairs under one AgentRun.
 * See {@link ApprovalBatchStatus} for precedence.
 */
export function deriveApprovalBatchState(
  approvals: readonly ApprovalBatchInput[],
): ApprovalBatchState {
  const required = approvals.filter((item) => item.status !== 'EXPIRED');

  let hasPending = false;
  let hasRejected = false;
  let hasExpired = false;
  let hasApproved = false;
  let hasApplied = false;
  let hasRolledBack = false;
  let hasInconsistent = false;
  let approvedCount = 0;
  let appliedCount = 0;

  for (const item of approvals) {
    if (item.status === 'EXPIRED') {
      hasExpired = true;
      continue;
    }

    const linkedOk = isValidLinkedFileChange(item);
    if (!linkedOk) {
      hasInconsistent = true;
    }

    if (item.status === 'PENDING') {
      hasPending = true;
    } else if (item.status === 'REJECTED') {
      hasRejected = true;
    } else if (item.status === 'APPROVED') {
      hasApproved = true;
      approvedCount += 1;
      if (linkedOk && item.appliedAt) {
        hasApplied = true;
        appliedCount += 1;
      }
      if (linkedOk && item.rolledBackAt) {
        hasRolledBack = true;
      }
    }
  }

  let status: ApprovalBatchStatus;
  if (hasInconsistent) {
    status = 'INCONSISTENT';
  } else if (hasRejected) {
    status = 'REJECTED';
  } else if (hasPending) {
    status = 'PENDING';
  } else if (hasRolledBack) {
    status = 'ROLLED_BACK';
  } else if (
    required.length > 0 &&
    approvedCount === required.length &&
    appliedCount === required.length
  ) {
    status = 'APPLIED';
  } else if (required.length > 0 && approvedCount === required.length) {
    status = 'APPROVED';
  } else if (required.length === 0 && approvals.length > 0) {
    // Only EXPIRED rows remain (e.g. after rejection expired the rest) — treat as rejected batch.
    status = hasExpired ? 'REJECTED' : 'INCONSISTENT';
  } else {
    // Empty input or unexpected mix without pending/rejected — not resume-ready.
    status = required.length === 0 ? 'INCONSISTENT' : 'PENDING';
  }

  return {
    status,
    hasPending,
    hasRejected,
    hasExpired,
    hasApproved,
    hasApplied,
    hasRolledBack,
    hasInconsistent,
    requiredCount: required.length,
    approvedCount,
    appliedCount,
  };
}

/** True only when every required approval is APPROVED, applied, and not rolled back. */
export function isApprovalBatchReadyToResume(batch: ApprovalBatchState): boolean {
  return (
    batch.status === 'APPLIED' &&
    !batch.hasPending &&
    !batch.hasRejected &&
    !batch.hasRolledBack &&
    !batch.hasInconsistent &&
    batch.requiredCount > 0 &&
    batch.approvedCount === batch.requiredCount &&
    batch.appliedCount === batch.requiredCount
  );
}

/**
 * True only when the durable proposal lifecycle is a verified COMPLETE batch.
 * IN_PROGRESS / INCOMPLETE / NONE are never actionable. Do not derive readiness
 * solely from currently stored Approval row counts.
 */
export function isProposalPersistenceComplete(
  lifecycle: ProposalPersistenceLifecycle,
): boolean {
  return (
    lifecycle.status === 'COMPLETE' &&
    lifecycle.intendedCount != null &&
    lifecycle.intendedCount > 0 &&
    lifecycle.persistedCount === lifecycle.intendedCount
  );
}

/**
 * Resume readiness requires both derived APPLIED batch state and a COMPLETE
 * durable proposal lifecycle with matching intended/persisted counts.
 */
export function isApprovalBatchReadyToResumeWithLifecycle(
  batch: ApprovalBatchState,
  lifecycle: ProposalPersistenceLifecycle,
): boolean {
  if (!isProposalPersistenceComplete(lifecycle)) {
    return false;
  }
  if (batch.requiredCount !== lifecycle.intendedCount) {
    return false;
  }
  return isApprovalBatchReadyToResume(batch);
}

export function toProposalPersistenceLifecycle(input: {
  status: ProposalPersistenceStatus | string;
  intendedCount: number | null | undefined;
  persistedCount: number | null | undefined;
}): ProposalPersistenceLifecycle {
  const status =
    input.status === 'IN_PROGRESS' ||
    input.status === 'COMPLETE' ||
    input.status === 'INCOMPLETE' ||
    input.status === 'NONE'
      ? input.status
      : 'NONE';
  return {
    status,
    intendedCount:
      typeof input.intendedCount === 'number' && Number.isInteger(input.intendedCount)
        ? input.intendedCount
        : null,
    persistedCount:
      typeof input.persistedCount === 'number' &&
      Number.isInteger(input.persistedCount) &&
      input.persistedCount >= 0
        ? input.persistedCount
        : 0,
  };
}
