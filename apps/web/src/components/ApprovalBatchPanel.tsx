import { useMemo, useState } from 'react';
import type {
  AgentExecutionStatus,
  AgentRunPendingApprovalResponse,
} from '@devpilot/shared-types';
import {
  canResumeApprovalBatch,
  formatBatchProgress,
  getApprovalItemActions,
  getApprovalItemDisplayStatus,
  isApprovalWorkflowInteractive,
  pickResumeApprovalId,
  REJECT_CONFIRMATION_MESSAGE,
  selectApprovalPair,
  type PartialPersistenceInfo,
} from '../agent-approvals/approval-ui';
import { lifecycleBannerForStatus } from '../agent-approvals/operator-recovery';
import { FileDiffViewer } from './FileDiffViewer';

export type ApprovalBatchAction = 'approve' | 'reject' | 'apply' | 'rollback' | 'resume';

type ApprovalBatchPanelProps = {
  pending: AgentRunPendingApprovalResponse;
  agentRunStatus: AgentExecutionStatus;
  partialPersistence: PartialPersistenceInfo;
  busyAction: string | null;
  actionError: string | null;
  onAction: (action: ApprovalBatchAction, approvalId: string) => void | Promise<void>;
};

export function ApprovalBatchPanel({
  pending,
  agentRunStatus,
  partialPersistence,
  busyAction,
  actionError,
  onAction,
}: ApprovalBatchPanelProps) {
  const approvals = Array.isArray(pending.approvals) ? pending.approvals : [];
  const [selectedApprovalId, setSelectedApprovalId] = useState<string | null>(
    approvals[0]?.approval.id ?? null,
  );
  const batch = pending.batch;
  const lifecycle = pending.proposalPersistence;

  const interactive =
    batch && lifecycle
      ? isApprovalWorkflowInteractive(agentRunStatus, partialPersistence, lifecycle)
      : false;
  const busy = busyAction !== null;
  const resumeReady =
    batch && lifecycle
      ? canResumeApprovalBatch(batch, agentRunStatus, partialPersistence, lifecycle)
      : false;
  const resumeApprovalId = pickResumeApprovalId(approvals);

  const selected = useMemo(
    () => selectApprovalPair(approvals, selectedApprovalId),
    [approvals, selectedApprovalId],
  );

  async function handleReject(approvalId: string): Promise<void> {
    if (!window.confirm(REJECT_CONFIRMATION_MESSAGE)) return;
    await onAction('reject', approvalId);
  }

  if (!batch || !lifecycle) {
    return (
      <section className="approval-batch" aria-label="File change approvals">
        <div className="approval-batch__header">
          <h3>File change approvals</h3>
          <p className="error">
            Pending approval payload is missing batch or proposalPersistence fields. Reload
            approvals or refresh the page.
          </p>
        </div>
      </section>
    );
  }

  const batchStatusClass = String(batch.status ?? 'unknown').toLowerCase();
  const lifecycleStatusClass = String(lifecycle.status ?? 'unknown').toLowerCase();

  return (
    <section className="approval-batch" aria-label="File change approvals">
      <div className="approval-batch__header">
        <h3>File change approvals</h3>
        <p className="hint">
          Review each proposed file, then approve, apply, and resume explicitly. Nothing is
          applied or resumed automatically.
        </p>
      </div>

      <div className="approval-batch__progress" role="status">
        <p>
          Batch status:{' '}
          <strong className={`approval-badge approval-badge--${batchStatusClass}`}>
            {batch.status}
          </strong>
        </p>
        <p>
          Proposal persistence:{' '}
          <strong className={`approval-badge approval-badge--${lifecycleStatusClass}`}>
            {lifecycle.status}
          </strong>
          {lifecycle.intendedCount != null
            ? ` · ${lifecycle.persistedCount}/${lifecycle.intendedCount} persisted`
            : ` · ${lifecycle.persistedCount} persisted`}
        </p>
        {lifecycle.status !== 'COMPLETE' ? (
          <p className="hint">{lifecycleBannerForStatus(lifecycle.status)}</p>
        ) : null}
        <p className="muted">
          Required files: {batch.requiredCount} · {formatBatchProgress(batch)}
        </p>
        {batch.hasExpired ? (
          <p className="hint">Some sibling approvals expired after a rejection or operator recovery.</p>
        ) : null}
        {batch.hasInconsistent ? (
          <p className="error">Batch is inconsistent — a required FileChange link is missing.</p>
        ) : null}
        {batch.status === 'ROLLED_BACK' ? (
          <p className="hint">At least one applied file was rolled back. Re-apply before resume.</p>
        ) : null}
      </div>

      {approvals.length === 0 ? (
        <p className="hint">No approval items are available for this run.</p>
      ) : (
        <div className="approval-batch__layout">
          <ul className="approval-file-list">
            {approvals.map((pair) => {
              const displayStatus = getApprovalItemDisplayStatus(pair);
              // Keep state-valid actions visible while busy; disable via the busy flag.
              const actions = getApprovalItemActions(pair, { interactive, busy: false });
              const selectedClass =
                selected?.approval.id === pair.approval.id ? ' approval-file-list__item--selected' : '';
              const path = pair.fileChange?.path ?? '(unlinked)';
              const changeType = pair.fileChange?.changeType ?? '—';
              const statusClass = String(displayStatus).toLowerCase();

              return (
                <li key={pair.approval.id} className={`approval-file-list__item${selectedClass}`}>
                  <button
                    type="button"
                    className="approval-file-list__select"
                    onClick={() => setSelectedApprovalId(pair.approval.id)}
                  >
                    <span className="mono">{path}</span>
                    <span className="muted">
                      {changeType} ·{' '}
                      <span className={`approval-badge approval-badge--${statusClass}`}>
                        {displayStatus}
                      </span>
                    </span>
                    {pair.fileChange?.appliedAt ? (
                      <span className="muted">Applied {pair.fileChange.appliedAt}</span>
                    ) : null}
                    {pair.fileChange?.rolledBackAt ? (
                      <span className="muted">Rolled back {pair.fileChange.rolledBackAt}</span>
                    ) : null}
                  </button>

                  <div className="approval-file-list__actions">
                    {actions.approve ? (
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void onAction('approve', pair.approval.id)}
                      >
                        {busyAction === `approve:${pair.approval.id}` ? 'Approving…' : 'Approve'}
                      </button>
                    ) : null}
                    {actions.reject ? (
                      <button
                        type="button"
                        className="secondary"
                        disabled={busy}
                        onClick={() => void handleReject(pair.approval.id)}
                      >
                        {busyAction === `reject:${pair.approval.id}` ? 'Rejecting…' : 'Reject'}
                      </button>
                    ) : null}
                    {actions.apply ? (
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void onAction('apply', pair.approval.id)}
                      >
                        {busyAction === `apply:${pair.approval.id}` ? 'Applying…' : 'Apply'}
                      </button>
                    ) : null}
                    {actions.rollback ? (
                      <button
                        type="button"
                        className="secondary"
                        disabled={busy}
                        onClick={() => void onAction('rollback', pair.approval.id)}
                      >
                        {busyAction === `rollback:${pair.approval.id}` ? 'Rolling back…' : 'Rollback'}
                      </button>
                    ) : null}
                  </div>
                </li>
              );
            })}
          </ul>

          <FileDiffViewer pair={selected} />
        </div>
      )}

      {interactive ? (
        <div className="approval-batch__resume">
          <button
            type="button"
            disabled={!resumeReady || !resumeApprovalId || busy}
            onClick={() => {
              if (!resumeApprovalId) return;
              void onAction('resume', resumeApprovalId);
            }}
          >
            {busyAction === `resume:${resumeApprovalId ?? ''}` ? 'Resuming…' : 'Resume agent run'}
          </button>
          {!resumeReady ? (
            <p className="hint">
              Resume stays disabled until every required file is approved, applied, and not rolled
              back, and proposal persistence is COMPLETE.
            </p>
          ) : (
            <p className="hint">
              All required files are applied. Resume continues the paused LangGraph run.
            </p>
          )}
        </div>
      ) : (
        <p className="hint">
          Approve, Apply, and Resume are unavailable for this lifecycle/status. Diff and applied-
          change history remain visible above.
        </p>
      )}

      {actionError ? <p className="error">{actionError}</p> : null}
    </section>
  );
}
