import { useState, type FormEvent } from 'react';
import type {
  AgentExecutionStatus,
  AgentRunPendingApprovalResponse,
  ProposalBatchRecoveryAudit,
  RecoverIncompleteProposalBatchResponse,
} from '@devpilot/shared-types';
import {
  OPERATOR_RECOVERY_TOKEN_CONFIG_HINT,
  confirmOperatorRecovery,
  isOperatorRecoveryFormValid,
  lifecycleBannerForStatus,
  mapOperatorRecoveryError,
  resolveOperatorRecoveryEligibility,
  resolveRecoveredBatchDisplay,
  validateOperatorRecoveryForm,
  type OperatorRecoveryFormValues,
} from '../agent-approvals/operator-recovery';

type OperatorRecoveryPanelProps = {
  pending: AgentRunPendingApprovalResponse;
  agentRunStatus: AgentExecutionStatus;
  busy: boolean;
  /** Live recover response, or persisted AgentRunResult.proposalRecoveryAudit after refresh. */
  recoveryResult: RecoverIncompleteProposalBatchResponse | ProposalBatchRecoveryAudit | null;
  onRecover: (values: OperatorRecoveryFormValues) => Promise<void>;
};

export function OperatorRecoveryPanel({
  pending,
  agentRunStatus,
  busy,
  recoveryResult,
  onRecover,
}: OperatorRecoveryPanelProps) {
  const [reason, setReason] = useState('');
  const [operatorId, setOperatorId] = useState('');
  const [formError, setFormError] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<ReturnType<typeof validateOperatorRecoveryForm>>(
    {},
  );
  const [confirmChecked, setConfirmChecked] = useState(false);

  const eligibility = resolveOperatorRecoveryEligibility(pending, agentRunStatus);
  const recovered = resolveRecoveredBatchDisplay(pending, agentRunStatus, recoveryResult);
  const values: OperatorRecoveryFormValues = { reason, operatorId };

  async function handleSubmit(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    if (busy || !eligibility.eligible) return;

    const nextErrors = validateOperatorRecoveryForm(values);
    setFieldErrors(nextErrors);
    if (!isOperatorRecoveryFormValid(values)) {
      setFormError('Fix the validation errors before recovering.');
      return;
    }
    if (!confirmChecked) {
      setFormError('Confirm that you understand this permanently cancels the run.');
      return;
    }
    if (!confirmOperatorRecovery()) {
      return;
    }

    setFormError(null);
    try {
      await onRecover({
        reason: reason.trim(),
        operatorId: operatorId.trim(),
      });
      setReason('');
      setConfirmChecked(false);
    } catch (error: unknown) {
      setFormError(mapOperatorRecoveryError(error));
    }
  }

  return (
    <section className="operator-recovery" aria-label="Operator recovery">
      <div className="operator-recovery__header">
        <h3>Operator Recovery</h3>
        <p className="hint">
          This is not a normal Reject action. Use it only for non-actionable proposal batches.
        </p>
      </div>

      <p className="operator-recovery__lifecycle" role="status">
        Lifecycle: <strong>{pending.proposalPersistence.status}</strong>
        {pending.proposalPersistence.intendedCount != null
          ? ` · persisted ${pending.proposalPersistence.persistedCount}/${pending.proposalPersistence.intendedCount}`
          : ` · persisted ${pending.proposalPersistence.persistedCount}`}
      </p>
      <p className="hint">{lifecycleBannerForStatus(pending.proposalPersistence.status)}</p>
      <p className="hint">{eligibility.message}</p>

      {recovered.recovered ? (
        <div className="operator-recovery__audit" role="status">
          <h4>Recovered / cancelled</h4>
          <ul>
            <li>
              Status: <strong>CANCELLED</strong> (operator recovery)
            </li>
            {recovered.reason ? (
              <li>
                Recovery reason: <span className="mono">{recovered.reason}</span>
              </li>
            ) : null}
            {recovered.operatorId ? (
              <li>
                Operator ID: <span className="mono">{recovered.operatorId}</span>
              </li>
            ) : (
              <li className="muted">
                Operator ID unavailable (no persisted recovery audit on this run).
              </li>
            )}
            {recovered.recoveredAt ? (
              <li>
                Recovered at: <span className="mono">{recovered.recoveredAt}</span>
              </li>
            ) : null}
            {recovered.pendingApprovalsExpired != null ? (
              <li>Pending approvals expired: {recovered.pendingApprovalsExpired}</li>
            ) : null}
            {recovered.expiredApprovalIds.length > 0 ? (
              <li>
                Affected approval IDs:{' '}
                <span className="mono">{recovered.expiredApprovalIds.join(', ')}</span>
              </li>
            ) : null}
            <li>
              Applied changes remain:{' '}
              <strong>{recovered.hasAppliedChangesRemaining ? 'yes' : 'no'}</strong>
            </li>
          </ul>
          <p className="hint">
            Approve, Apply, and Resume stay unavailable. Historical FileChange and Approval records
            are preserved; applied files are not rolled back automatically.
          </p>
        </div>
      ) : null}

      {eligibility.eligible ? (
        <form className="operator-recovery__form" onSubmit={(event) => void handleSubmit(event)}>
          <p className="operator-recovery__warnings" role="note">
            Recovery will expire only still-pending approvals. Already-approved or applied changes
            will not be rolled back automatically. Historical FileChange/Approval records are
            preserved. The operation permanently cancels the run and requires an operator reason.
          </p>

          <label>
            Operator ID
            <input
              type="text"
              value={operatorId}
              onChange={(event) => setOperatorId(event.target.value)}
              disabled={busy}
              autoComplete="username"
              placeholder="ops-oncall"
              required
            />
          </label>
          {fieldErrors.operatorId ? <p className="error">{fieldErrors.operatorId}</p> : null}

          <label>
            Recovery reason
            <textarea
              rows={3}
              value={reason}
              onChange={(event) => setReason(event.target.value)}
              disabled={busy}
              placeholder="Nest crashed mid-batch; expire orphaned PENDING approvals"
              required
            />
          </label>
          {fieldErrors.reason ? <p className="error">{fieldErrors.reason}</p> : null}

          <label className="operator-recovery__confirm">
            <input
              type="checkbox"
              checked={confirmChecked}
              onChange={(event) => setConfirmChecked(event.target.checked)}
              disabled={busy}
            />
            I understand this permanently cancels the run and does not roll back applied files.
          </label>

          <button
            type="submit"
            className="operator-recovery__submit"
            disabled={busy || !isOperatorRecoveryFormValid(values) || !confirmChecked}
          >
            {busy ? 'Recovering…' : 'Confirm operator recovery'}
          </button>

          <p className="muted">{OPERATOR_RECOVERY_TOKEN_CONFIG_HINT}</p>
        </form>
      ) : null}

      {formError ? <p className="error">{formError}</p> : null}
    </section>
  );
}
