import type {
  AgentExecutionStatus,
  AgentProposedFileChangeSummary,
  AgentRunApprovalFileChangePair,
  AgentRunFileChangeSummary,
  AgentRunPendingApprovalResponse,
  AgentRunResult,
  ApprovalBatchState,
  ProposalPersistenceLifecycle,
} from '@devpilot/shared-types';
// Namespace import avoids Vite/Rollup CJS named-export interop gaps for shared helpers.
import * as SharedTypes from '@devpilot/shared-types';
import { isProposalBatchNormallyActionable } from './operator-recovery';

type SharedHelperModule = typeof SharedTypes & {
  default?: Partial<typeof SharedTypes>;
};

function readSharedHelper<K extends keyof typeof SharedTypes>(
  name: K,
): (typeof SharedTypes)[K] {
  const mod = SharedTypes as SharedHelperModule;
  const direct = mod[name];
  if (typeof direct === 'function') {
    return direct;
  }
  const nested = mod.default?.[name];
  if (typeof nested === 'function') {
    return nested as (typeof SharedTypes)[K];
  }
  throw new Error(
    `Missing @devpilot/shared-types helper "${String(name)}". Rebuild packages/shared-types and restart the web app.`,
  );
}

const isApprovalBatchReadyToResumeWithLifecycle = readSharedHelper(
  'isApprovalBatchReadyToResumeWithLifecycle',
);
const resolveProposedFileChanges = readSharedHelper('resolveProposedFileChanges');

/** Safe for web UI: handles CJS/ESM interop via readSharedHelper. */
export function resolveProposedFileChangesSafe(
  proposedFileChanges: AgentRunResult['proposedFileChanges'],
  proposedFileChange: AgentRunResult['proposedFileChange'],
): AgentProposedFileChangeSummary[] {
  return resolveProposedFileChanges(proposedFileChanges, proposedFileChange);
}

export type ApprovalItemDisplayStatus =
  | 'PENDING'
  | 'APPROVED'
  | 'APPLIED'
  | 'REJECTED'
  | 'EXPIRED'
  | 'ROLLED_BACK';

export type ApprovalItemActions = {
  approve: boolean;
  reject: boolean;
  apply: boolean;
  rollback: boolean;
};

export type PartialPersistenceInfo = {
  isPartialPersistenceFailure: boolean;
  persistedCount: number;
  intendedCount: number | null;
  message: string | null;
};

export const REJECT_CONFIRMATION_MESSAGE =
  'Rejecting this file cancels the entire agent run. Pending sibling approvals will expire, and any files already applied will not be rolled back automatically. Continue?';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Effective per-file status for badges (applied/rolled-back override APPROVED). */
export function getApprovalItemDisplayStatus(
  pair: AgentRunApprovalFileChangePair,
): ApprovalItemDisplayStatus {
  if (pair.approval.status === 'PENDING') return 'PENDING';
  if (pair.approval.status === 'REJECTED') return 'REJECTED';
  if (pair.approval.status === 'EXPIRED') return 'EXPIRED';

  if (pair.fileChange?.rolledBackAt) return 'ROLLED_BACK';
  if (pair.fileChange?.appliedAt) return 'APPLIED';
  return 'APPROVED';
}

/**
 * Interactive approve/apply/resume only while the AgentRun is WAITING_APPROVAL,
 * the durable proposal lifecycle is COMPLETE, and the batch is not a
 * partial-persistence failure recovery view.
 */
export function isApprovalWorkflowInteractive(
  agentRunStatus: AgentExecutionStatus,
  partialPersistence: PartialPersistenceInfo,
  proposalPersistence?: ProposalPersistenceLifecycle | null,
): boolean {
  if (agentRunStatus !== 'WAITING_APPROVAL') return false;
  if (partialPersistence.isPartialPersistenceFailure) return false;
  if (proposalPersistence && !isProposalBatchNormallyActionable(proposalPersistence)) {
    return false;
  }
  return true;
}

export function getApprovalItemActions(
  pair: AgentRunApprovalFileChangePair,
  options: { interactive: boolean; busy?: boolean },
): ApprovalItemActions {
  if (!options.interactive || options.busy) {
    return { approve: false, reject: false, apply: false, rollback: false };
  }

  const status = getApprovalItemDisplayStatus(pair);
  return {
    approve: status === 'PENDING',
    reject: status === 'PENDING',
    apply: status === 'APPROVED',
    rollback: status === 'APPLIED',
  };
}

export function canResumeApprovalBatch(
  batch: ApprovalBatchState | null | undefined,
  agentRunStatus: AgentExecutionStatus,
  partialPersistence: PartialPersistenceInfo,
  proposalPersistence?: ProposalPersistenceLifecycle | null,
): boolean {
  if (!batch) return false;
  if (!isApprovalWorkflowInteractive(agentRunStatus, partialPersistence, proposalPersistence)) {
    return false;
  }
  if (!proposalPersistence) {
    return false;
  }
  return isApprovalBatchReadyToResumeWithLifecycle(batch, proposalPersistence);
}

/** Prefer any applied, not-rolled-back APPROVED approval as the resume trigger ID. */
export function pickResumeApprovalId(
  approvals: readonly AgentRunApprovalFileChangePair[],
): string | null {
  const applied = approvals.find(
    (pair) =>
      pair.approval.status === 'APPROVED' &&
      pair.fileChange?.appliedAt &&
      !pair.fileChange.rolledBackAt,
  );
  return applied?.approval.id ?? null;
}

/**
 * Detect FAILED/DEPENDENCY_UNAVAILABLE runs that left orphaned proposals.
 * These must not expose normal approve/apply/resume actions.
 */
export function resolvePartialPersistence(result: AgentRunResult): PartialPersistenceInfo {
  const proposed = resolveProposedFileChanges(
    result.proposedFileChanges,
    result.proposedFileChange,
  );
  const failureStatus =
    result.status === 'FAILED' || result.status === 'DEPENDENCY_UNAVAILABLE';
  const steps = Array.isArray(result.steps) ? result.steps : [];
  const errors = Array.isArray(result.errors) ? result.errors : [];

  let persistedCount = 0;
  let intendedCount: number | null = null;
  let flagged = false;

  for (const step of steps) {
    if (!isRecord(step.output)) continue;
    if (step.output.partialPersistence === true) {
      flagged = true;
    }
    if (typeof step.output.persistedCount === 'number' && Number.isFinite(step.output.persistedCount)) {
      persistedCount = Math.max(persistedCount, step.output.persistedCount);
    }
    if (typeof step.output.intendedCount === 'number' && Number.isFinite(step.output.intendedCount)) {
      intendedCount = step.output.intendedCount;
    }
  }

  const errorMessage =
    errors.find((item) => /partial persistence/i.test(item)) ?? null;
  if (errorMessage) {
    flagged = true;
  }

  const proposeStepFailed = steps.some((step) => {
    const type = typeof step.type === 'string' ? step.type.toLowerCase() : '';
    const name = typeof step.name === 'string' ? step.name.toLowerCase() : '';
    return (
      step.status === 'FAILED' &&
      (type.includes('propose') || name.includes('propose') || step.type === 'propose_file_change')
    );
  });

  if (!failureStatus) {
    return {
      isPartialPersistenceFailure: false,
      persistedCount: 0,
      intendedCount: null,
      message: null,
    };
  }

  const isPartialPersistenceFailure =
    flagged || (proposed.length > 0 && (Boolean(errorMessage) || proposeStepFailed));

  if (!isPartialPersistenceFailure) {
    return {
      isPartialPersistenceFailure: false,
      persistedCount: 0,
      intendedCount: null,
      message: null,
    };
  }

  return {
    isPartialPersistenceFailure: true,
    persistedCount: persistedCount || proposed.length,
    intendedCount,
    message:
      errorMessage ??
      errors[0] ??
      'Partial persistence failure left orphaned proposals. Approve, apply, and resume are disabled.',
  };
}

export function shouldLoadPendingApprovals(result: AgentRunResult): boolean {
  if (result.status === 'WAITING_APPROVAL') return true;

  const proposed = resolveProposedFileChanges(
    result.proposedFileChanges,
    result.proposedFileChange,
  );
  if (proposed.length === 0) return false;

  // After reject/recovery, show the cancelled batch without interactive actions.
  if (result.status === 'CANCELLED') return true;

  // Failed / dependency-unavailable runs may still expose a non-actionable
  // proposal batch that needs operator recovery (lifecycle source of truth).
  if (result.status === 'FAILED' || result.status === 'DEPENDENCY_UNAVAILABLE') {
    return true;
  }

  return false;
}

export function shouldShowInteractiveApprovalPanel(
  result: AgentRunResult,
  pending: AgentRunPendingApprovalResponse | null,
): boolean {
  const partial = resolvePartialPersistence(result);
  if (partial.isPartialPersistenceFailure) return false;
  if (result.status !== 'WAITING_APPROVAL') return false;
  if (!pending) return false;
  return isProposalBatchNormallyActionable(pending.proposalPersistence);
}

export function selectApprovalPair(
  approvals: readonly AgentRunApprovalFileChangePair[],
  selectedApprovalId: string | null,
): AgentRunApprovalFileChangePair | null {
  if (approvals.length === 0) return null;
  if (selectedApprovalId) {
    const found = approvals.find((pair) => pair.approval.id === selectedApprovalId);
    if (found) return found;
  }
  return approvals[0] ?? null;
}

export function fileChangeLabel(fileChange: AgentRunFileChangeSummary | null): string {
  if (!fileChange) return 'Unlinked file change';
  return `${fileChange.changeType} ${fileChange.path}`;
}

export function formatBatchProgress(batch: ApprovalBatchState): string {
  return `${batch.approvedCount}/${batch.requiredCount} approved · ${batch.appliedCount}/${batch.requiredCount} applied`;
}
