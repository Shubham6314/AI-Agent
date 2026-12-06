import type {
  AgentExecutionStatus,
  AgentRunPendingApprovalResponse,
  ProposalBatchRecoveryAudit,
  ProposalPersistenceLifecycle,
  ProposalPersistenceStatus,
  RecoverIncompleteProposalBatchResponse,
} from '@devpilot/shared-types';
import * as SharedTypes from '@devpilot/shared-types';
import { isApiRequestError } from '../api/errors';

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

const isProposalPersistenceComplete = readSharedHelper('isProposalPersistenceComplete');

export const OPERATOR_RECOVERY_CONFIRMATION_MESSAGE =
  'This permanently cancels the agent run and expires only still-pending approvals. Already-approved or applied file changes are not rolled back. Historical Approval and FileChange records are preserved. Continue with operator recovery?';

export const OPERATOR_RECOVERY_TOKEN_CONFIG_HINT =
  'Authorization uses the API bootstrap secret OPERATOR_RECOVERY_TOKEN via header X-DevPilot-Operator-Token. This UI does not collect or display that secret; configure it on the API/runtime (or an authorized operator client/BFF).';

export type OperatorRecoveryFormValues = {
  reason: string;
  operatorId: string;
};

export type OperatorRecoveryFormErrors = {
  reason?: string;
  operatorId?: string;
};

export type OperatorRecoveryEligibility = {
  eligible: boolean;
  lifecycleStatus: ProposalPersistenceStatus;
  kind: 'complete' | 'in_progress' | 'incomplete' | 'legacy_none' | 'recovered' | 'ineligible';
  message: string;
};

export type RecoveredBatchDisplay = {
  recovered: boolean;
  reason: string | null;
  operatorId: string | null;
  recoveredAt: string | null;
  pendingApprovalsExpired: number | null;
  expiredApprovalIds: string[];
  hasAppliedChangesRemaining: boolean;
  source: 'recovery_response' | 'pending_infer' | null;
};

function hasHistoricalApprovalOrFileChange(
  pending: AgentRunPendingApprovalResponse,
): boolean {
  return pending.approvals.length > 0 || pending.fileChanges.length > 0;
}

function hasAppliedChangesRemaining(pending: AgentRunPendingApprovalResponse): boolean {
  return pending.approvals.some(
    (pair) => Boolean(pair.fileChange?.appliedAt) && !pair.fileChange?.rolledBackAt,
  );
}

/**
 * Whether normal Approve/Apply/Resume may run. Source of truth is the durable
 * proposalPersistence lifecycle — never approval counts alone.
 */
export function isProposalBatchNormallyActionable(
  lifecycle: ProposalPersistenceLifecycle | null | undefined,
): boolean {
  if (!lifecycle) return false;
  return isProposalPersistenceComplete(lifecycle);
}

/**
 * Classify whether the pending batch needs operator recovery (vs normal approval
 * or an already-recovered cancelled view).
 */
export function resolveOperatorRecoveryEligibility(
  pending: AgentRunPendingApprovalResponse | null,
  agentRunStatus: AgentExecutionStatus,
): OperatorRecoveryEligibility {
  if (!pending) {
    return {
      eligible: false,
      lifecycleStatus: 'NONE',
      kind: 'ineligible',
      message: 'No pending approval payload is available.',
    };
  }

  const lifecycle = pending.proposalPersistence;
  const status = lifecycle?.status ?? 'NONE';

  if (agentRunStatus === 'CANCELLED') {
    const looksRecovered =
      hasHistoricalApprovalOrFileChange(pending) &&
      (status === 'IN_PROGRESS' ||
        status === 'INCOMPLETE' ||
        (status === 'NONE' &&
          pending.approvals.some(
            (pair) =>
              pair.approval.status === 'EXPIRED' &&
              /expired by operator recovery/i.test(pair.approval.reason ?? ''),
          )));
    return {
      eligible: false,
      lifecycleStatus: status,
      kind: looksRecovered ? 'recovered' : 'ineligible',
      message: looksRecovered
        ? 'This run was cancelled by operator recovery. Approve/Apply/Resume remain unavailable.'
        : 'This run is cancelled. Operator recovery is no longer available.',
    };
  }

  if (agentRunStatus === 'RUNNING' || agentRunStatus === 'SUCCEEDED') {
    return {
      eligible: false,
      lifecycleStatus: status,
      kind: 'ineligible',
      message: `Operator recovery is not available while the run is ${agentRunStatus}.`,
    };
  }

  if (status === 'COMPLETE' && isProposalPersistenceComplete(lifecycle)) {
    return {
      eligible: false,
      lifecycleStatus: 'COMPLETE',
      kind: 'complete',
      message: 'Proposal persistence is complete. Use the normal approval workflow.',
    };
  }

  if (status === 'IN_PROGRESS') {
    return {
      eligible: true,
      lifecycleStatus: 'IN_PROGRESS',
      kind: 'in_progress',
      message:
        'Proposal persistence is incomplete or interrupted. Normal approval is unavailable. Operator recovery is required.',
    };
  }

  if (status === 'INCOMPLETE') {
    return {
      eligible: true,
      lifecycleStatus: 'INCOMPLETE',
      kind: 'incomplete',
      message:
        'Proposal persistence ended in a partial/incomplete state. Normal approval is unavailable. Operator recovery is required.',
    };
  }

  // Legacy NONE with historical pending/file-change records.
  if (status === 'NONE' && hasHistoricalApprovalOrFileChange(pending)) {
    return {
      eligible: true,
      lifecycleStatus: 'NONE',
      kind: 'legacy_none',
      message:
        'This is a legacy/non-actionable approval batch (proposalPersistence=NONE). Normal approval is unavailable. Operator recovery is available when the backend allows it.',
    };
  }

  return {
    eligible: false,
    lifecycleStatus: status,
    kind: 'ineligible',
    message: 'This batch is not eligible for operator recovery.',
  };
}

export function shouldShowOperatorRecoverySection(
  pending: AgentRunPendingApprovalResponse | null,
  agentRunStatus: AgentExecutionStatus,
): boolean {
  return resolveOperatorRecoveryEligibility(pending, agentRunStatus).eligible;
}

/**
 * Actionable approval sessions are only for COMPLETE lifecycle batches still
 * waiting on human approval. Non-actionable lifecycles and recovered CANCELLED
 * runs must not restore interactive Approve/Apply/Resume after refresh.
 */
export function isApprovalSessionActionable(
  agentRunStatus: AgentExecutionStatus,
  pending: AgentRunPendingApprovalResponse | null,
): boolean {
  if (agentRunStatus !== 'WAITING_APPROVAL') return false;
  if (!pending) return false;
  return isProposalBatchNormallyActionable(pending.proposalPersistence);
}

export function validateOperatorRecoveryForm(
  values: OperatorRecoveryFormValues,
): OperatorRecoveryFormErrors {
  const errors: OperatorRecoveryFormErrors = {};
  if (!values.reason.trim()) {
    errors.reason = 'A non-empty operator recovery reason is required.';
  }
  if (!values.operatorId.trim()) {
    errors.operatorId = 'A non-empty operator ID is required (no authenticated identity is available).';
  }
  return errors;
}

export function isOperatorRecoveryFormValid(values: OperatorRecoveryFormValues): boolean {
  return Object.keys(validateOperatorRecoveryForm(values)).length === 0;
}

/**
 * Map recovery HTTP failures to operator-facing copy. Never auto-retry.
 */
export function mapOperatorRecoveryError(error: unknown): string {
  if (isApiRequestError(error)) {
    if (error.status === 401) {
      return (
        `Authorization failed (401): ${error.message}. ${OPERATOR_RECOVERY_TOKEN_CONFIG_HINT}`
      );
    }
    if (error.status === 404) {
      return `Workspace or agent run was not found (404): ${error.message}`;
    }
    if (error.status === 409) {
      return (
        `Concurrent or already-recovered state (409): ${error.message}. Refresh the run and try again only if still eligible.`
      );
    }
    if (error.status === 400) {
      const lower = error.message.toLowerCase();
      if (
        lower.includes('already been recovered') ||
        lower.includes('concurrent') ||
        lower.includes('not eligible')
      ) {
        return (
          `Invalid or conflicting recovery state (400): ${error.message}. This may mean the batch was already recovered or changed concurrently.`
        );
      }
      return `Invalid recovery request (400): ${error.message}`;
    }
    if (error.status >= 500) {
      return `Unexpected server failure (${error.status}): ${error.message}`;
    }
    return `Recovery failed (${error.status}): ${error.message}`;
  }
  if (error instanceof Error) {
    return error.message;
  }
  return 'Recovery failed for an unknown reason.';
}

export function confirmOperatorRecovery(
  confirmFn: (message: string) => boolean = (message) => window.confirm(message),
): boolean {
  return confirmFn(OPERATOR_RECOVERY_CONFIRMATION_MESSAGE);
}

/**
 * Prefer the live recovery API response or persisted AgentRunResult.proposalRecoveryAudit.
 * Fall back to inferring from expired Approval.reason only for pre-audit historical rows.
 */
export function resolveRecoveredBatchDisplay(
  pending: AgentRunPendingApprovalResponse | null,
  agentRunStatus: AgentExecutionStatus,
  recovery: RecoverIncompleteProposalBatchResponse | ProposalBatchRecoveryAudit | null,
): RecoveredBatchDisplay {
  const appliedRemaining = pending ? hasAppliedChangesRemaining(pending) : false;

  if (recovery && 'recovery' in recovery) {
    const audit = recovery.recovery;
    return {
      recovered: true,
      reason: audit.reason,
      operatorId: audit.operatorId,
      recoveredAt: audit.recoveredAt,
      pendingApprovalsExpired: recovery.pendingApprovalsExpired,
      expiredApprovalIds: recovery.expiredApprovalIds,
      hasAppliedChangesRemaining: recovery.hasAppliedChangesRemaining,
      source: 'recovery_response',
    };
  }

  if (recovery) {
    return {
      recovered: true,
      reason: recovery.reason,
      operatorId: recovery.operatorId,
      recoveredAt: recovery.recoveredAt,
      pendingApprovalsExpired: recovery.pendingApprovalsExpired,
      expiredApprovalIds: recovery.expiredApprovalIds,
      hasAppliedChangesRemaining: recovery.hasAppliedChangesRemaining,
      source: 'recovery_response',
    };
  }

  if (agentRunStatus !== 'CANCELLED' || !pending) {
    return {
      recovered: false,
      reason: null,
      operatorId: null,
      recoveredAt: null,
      pendingApprovalsExpired: null,
      expiredApprovalIds: [],
      hasAppliedChangesRemaining: appliedRemaining,
      source: null,
    };
  }

  const expiredFromRecovery = pending.approvals.filter(
    (pair) =>
      pair.approval.status === 'EXPIRED' &&
      typeof pair.approval.reason === 'string' &&
      /expired by operator recovery/i.test(pair.approval.reason),
  );

  if (expiredFromRecovery.length === 0 && pending.proposalPersistence.status === 'COMPLETE') {
    return {
      recovered: false,
      reason: null,
      operatorId: null,
      recoveredAt: null,
      pendingApprovalsExpired: null,
      expiredApprovalIds: [],
      hasAppliedChangesRemaining: appliedRemaining,
      source: null,
    };
  }

  if (
    expiredFromRecovery.length === 0 &&
    pending.proposalPersistence.status !== 'IN_PROGRESS' &&
    pending.proposalPersistence.status !== 'INCOMPLETE' &&
    pending.proposalPersistence.status !== 'NONE'
  ) {
    return {
      recovered: false,
      reason: null,
      operatorId: null,
      recoveredAt: null,
      pendingApprovalsExpired: null,
      expiredApprovalIds: [],
      hasAppliedChangesRemaining: appliedRemaining,
      source: null,
    };
  }

  const reasonFromExpired =
    expiredFromRecovery[0]?.approval.reason?.replace(
      /^Expired by operator recovery:\s*/i,
      '',
    ) ?? null;

  return {
    recovered:
      expiredFromRecovery.length > 0 ||
      pending.proposalPersistence.status === 'IN_PROGRESS' ||
      pending.proposalPersistence.status === 'INCOMPLETE' ||
      pending.proposalPersistence.status === 'NONE',
    reason: reasonFromExpired,
    operatorId: null,
    recoveredAt: expiredFromRecovery[0]?.approval.decidedAt ?? null,
    pendingApprovalsExpired: expiredFromRecovery.length > 0 ? expiredFromRecovery.length : null,
    expiredApprovalIds: expiredFromRecovery.map((pair) => pair.approval.id),
    hasAppliedChangesRemaining: appliedRemaining,
    source: expiredFromRecovery.length > 0 ? 'pending_infer' : null,
  };
}

export function lifecycleBannerForStatus(status: ProposalPersistenceStatus): string {
  switch (status) {
    case 'IN_PROGRESS':
      return 'Proposal persistence is incomplete or interrupted. Normal approval is unavailable. Operator recovery is required.';
    case 'INCOMPLETE':
      return 'Proposal persistence is incomplete. Normal approval is unavailable. Operator recovery is required.';
    case 'NONE':
      return 'Legacy proposalPersistence=NONE batch. Treat as non-actionable unless the lifecycle is COMPLETE.';
    case 'COMPLETE':
      return 'Proposal persistence is complete.';
    default:
      return 'Unknown proposal persistence lifecycle.';
  }
}
