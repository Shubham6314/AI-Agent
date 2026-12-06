import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import type {
  AgentRunPendingApprovalResponse,
  AgentRunResult,
  ProjectSummary,
  RecoverIncompleteProposalBatchResponse,
  WorkspaceSummary,
} from '@devpilot/shared-types';
import {
  approveAgentRunApproval,
  applyAgentRunApproval,
  getAgentRun,
  getPendingApprovals,
  listProjects,
  recoverIncompleteProposalBatch,
  rejectAgentRunApproval,
  resumeAgentRunApproval,
  rollbackAgentRunApproval,
  startAgentRun,
} from '../api/client';
import {
  buildActivityTimeline,
  shouldPollAgentRun,
} from '../agent-activity/activity-timeline';
import { startAgentRunPoller, type AgentRunPoller } from '../agent-activity/poll-agent-run';
import {
  clearAgentRunSession,
  loadAgentRunSession,
  syncAgentRunSession,
} from '../agent-activity/run-session';
import {
  clearApprovalSession,
  loadApprovalSession,
  syncApprovalSessionForLifecycle,
} from '../agent-approvals/approval-session';
import {
  resolvePartialPersistence,
  resolveProposedFileChangesSafe,
  shouldLoadPendingApprovals,
  shouldShowInteractiveApprovalPanel,
} from '../agent-approvals/approval-ui';
import {
  resolveOperatorRecoveryEligibility,
  shouldShowOperatorRecoverySection,
  type OperatorRecoveryFormValues,
} from '../agent-approvals/operator-recovery';
import { AgentActivityTimeline } from './AgentActivityTimeline';
import { AgentPanelErrorBoundary } from './AgentPanelErrorBoundary';
import { ApprovalBatchPanel, type ApprovalBatchAction } from './ApprovalBatchPanel';
import { OperatorRecoveryPanel } from './OperatorRecoveryPanel';

function workspaceLabel(project: ProjectSummary, workspace: WorkspaceSummary): string {
  const path = workspace.rootPath ? ` — ${workspace.rootPath}` : '';
  return `${project.name} / ${workspace.name}${path}`;
}

function statusClass(status: AgentRunResult['status']): string {
  switch (status) {
    case 'SUCCEEDED':
      return 'agent-status agent-status--ok';
    case 'WAITING_APPROVAL':
      return 'agent-status agent-status--wait';
    case 'DEPENDENCY_UNAVAILABLE':
    case 'CANCELLED':
      return 'agent-status agent-status--warn';
    case 'FAILED':
      return 'agent-status agent-status--bad';
    default:
      return 'agent-status';
  }
}

function getSessionStorage(): Storage | null {
  try {
    return typeof sessionStorage === 'undefined' ? null : sessionStorage;
  } catch {
    return null;
  }
}

export function AgentTasksPanel() {
  const [projects, setProjects] = useState<ProjectSummary[]>([]);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [workspaceId, setWorkspaceId] = useState('');
  const [task, setTask] = useState('');
  const [loading, setLoading] = useState(false);
  const [restoring, setRestoring] = useState(() => {
    const storage = getSessionStorage();
    return storage ? loadApprovalSession(storage) !== null : false;
  });
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<AgentRunResult | null>(null);
  const [pending, setPending] = useState<AgentRunPendingApprovalResponse | null>(null);
  const [pendingError, setPendingError] = useState<string | null>(null);
  const [pendingLoading, setPendingLoading] = useState(false);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [recoveryResult, setRecoveryResult] =
    useState<RecoverIncompleteProposalBatchResponse | null>(null);
  const pollerRef = useRef<AgentRunPoller | null>(null);

  const workspaces = useMemo(() => {
    const rows: Array<{ id: string; label: string }> = [];
    for (const project of projects) {
      for (const workspace of project.workspaces) {
        rows.push({ id: workspace.id, label: workspaceLabel(project, workspace) });
      }
    }
    return rows;
  }, [projects]);

  async function refreshPending(
    nextWorkspaceId: string,
    executionId: string,
  ): Promise<AgentRunPendingApprovalResponse | null> {
    setPendingLoading(true);
    setPendingError(null);
    try {
      const response = await getPendingApprovals(nextWorkspaceId, executionId);
      setPending(response);
      return response;
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : 'Failed to load pending approvals';
      setPendingError(message);
      return null;
    } finally {
      setPendingLoading(false);
    }
  }

  async function refreshAgentRun(
    nextWorkspaceId: string,
    executionId: string,
  ): Promise<AgentRunResult | null> {
    try {
      const next = await getAgentRun(nextWorkspaceId, executionId);
      setResult(next);
      return next;
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to refresh agent run');
      return null;
    }
  }

  function stopPolling(): void {
    pollerRef.current?.stop();
    pollerRef.current = null;
  }

  function applySessionPolicy(
    nextWorkspaceId: string,
    executionId: string,
    nextResult: AgentRunResult,
    nextPending: AgentRunPendingApprovalResponse | null,
  ): void {
    const storage = getSessionStorage();
    if (!storage) return;
    syncAgentRunSession(storage, { workspaceId: nextWorkspaceId, executionId }, nextResult.status);
    syncApprovalSessionForLifecycle(
      storage,
      { workspaceId: nextWorkspaceId, executionId },
      nextResult.status,
      nextPending,
    );
  }

  async function syncAfterAction(
    nextWorkspaceId: string,
    executionId: string,
  ): Promise<AgentRunResult | null> {
    const nextResult = await refreshAgentRun(nextWorkspaceId, executionId);
    if (!nextResult) return null;

    let nextPending: AgentRunPendingApprovalResponse | null = null;
    if (nextResult.status === 'WAITING_APPROVAL' || shouldLoadPendingApprovals(nextResult)) {
      nextPending = await refreshPending(nextWorkspaceId, executionId);
    } else {
      setPending(null);
    }

    applySessionPolicy(nextWorkspaceId, executionId, nextResult, nextPending);
    if (shouldPollAgentRun(nextResult.status)) {
      ensurePolling(nextWorkspaceId, executionId);
    } else {
      stopPolling();
    }
    return nextResult;
  }

  function ensurePolling(nextWorkspaceId: string, executionId: string): void {
    stopPolling();
    pollerRef.current = startAgentRunPoller({
      workspaceId: nextWorkspaceId,
      executionId,
      fetchRun: getAgentRun,
      onUpdate: (next) => {
        setResult(next);
        setError(null);
        const storage = getSessionStorage();
        if (storage) {
          syncAgentRunSession(storage, { workspaceId: nextWorkspaceId, executionId }, next.status);
        }
        if (next.status === 'WAITING_APPROVAL' || shouldLoadPendingApprovals(next)) {
          void refreshPending(nextWorkspaceId, executionId).then((nextPending) => {
            applySessionPolicy(nextWorkspaceId, executionId, next, nextPending);
          });
        }
        if (!shouldPollAgentRun(next.status)) {
          setLoading(false);
        }
      },
      onError: (message) => setError(message),
    });
  }

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const list = await listProjects();
        if (!cancelled) {
          setProjects(list);
          setLoadError(null);
        }
      } catch (err: unknown) {
        if (!cancelled) {
          setLoadError(err instanceof Error ? err.message : 'Failed to load workspaces');
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  // If a waiting run is on screen but pending approvals never loaded, retry when
  // idle (covers race/refresh gaps). Stop after an error so we do not loop.
  useEffect(() => {
    if (!result) return;
    if (result.status !== 'WAITING_APPROVAL' && !shouldLoadPendingApprovals(result)) {
      return;
    }
    if (pending || pendingLoading || pendingError) return;
    void refreshPending(result.workspaceId, result.executionId);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [result?.executionId, result?.status, pending, pendingLoading, pendingError]);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const storage = getSessionStorage();
      const session =
        (storage ? loadAgentRunSession(storage) : null) ??
        (storage ? loadApprovalSession(storage) : null);
      if (!session) {
        if (!cancelled) setRestoring(false);
        return;
      }

      try {
        if (!cancelled) {
          setWorkspaceId(session.workspaceId);
          setPendingLoading(true);
        }
        const restored = await getAgentRun(session.workspaceId, session.executionId);
        if (cancelled) return;
        setResult(restored);
        setError(null);

        let nextPending: AgentRunPendingApprovalResponse | null = null;
        if (restored.status === 'WAITING_APPROVAL' || shouldLoadPendingApprovals(restored)) {
          nextPending = await refreshPending(session.workspaceId, session.executionId);
        } else {
          setPending(null);
        }

        // Clear stale actionable sessions for non-COMPLETE / recovered lifecycles.
        applySessionPolicy(session.workspaceId, session.executionId, restored, nextPending);
        if (shouldPollAgentRun(restored.status)) {
          setLoading(true);
          ensurePolling(session.workspaceId, session.executionId);
        }
      } catch (err: unknown) {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : 'Failed to restore agent run');
          if (storage) {
            clearApprovalSession(storage);
            clearAgentRunSession(storage);
          }
        }
      } finally {
        if (!cancelled) {
          setPendingLoading(false);
          setRestoring(false);
        }
      }
    })();
    return () => {
      cancelled = true;
      stopPolling();
    };
    // Intentionally run once on mount to restore RUNNING / WAITING_APPROVAL after refresh.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function handleSubmit(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    const trimmed = task.trim();
    if (!workspaceId || !trimmed || loading) return;

    setLoading(true);
    setError(null);
    setActionError(null);
    setPendingError(null);
    setResult(null);
    setPending(null);
    setRecoveryResult(null);
    stopPolling();

    const storage = getSessionStorage();
    if (storage) {
      clearApprovalSession(storage);
      clearAgentRunSession(storage);
    }

    try {
      const response = await startAgentRun(workspaceId, { task: trimmed });
      setResult(response);
      applySessionPolicy(workspaceId, response.executionId, response, null);

      if (shouldPollAgentRun(response.status)) {
        ensurePolling(workspaceId, response.executionId);
        return;
      }

      let nextPending: AgentRunPendingApprovalResponse | null = null;
      if (response.status === 'WAITING_APPROVAL' || shouldLoadPendingApprovals(response)) {
        nextPending = await refreshPending(workspaceId, response.executionId);
      }
      applySessionPolicy(workspaceId, response.executionId, response, nextPending);
      setLoading(false);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Agent run failed');
      setLoading(false);
    }
  }

  async function handleApprovalAction(
    action: ApprovalBatchAction,
    approvalId: string,
  ): Promise<void> {
    if (!result || !workspaceId || busyAction) return;

    const actionKey = `${action}:${approvalId}`;
    setBusyAction(actionKey);
    setActionError(null);

    try {
      if (action === 'approve') {
        await approveAgentRunApproval(workspaceId, result.executionId, approvalId);
      } else if (action === 'reject') {
        await rejectAgentRunApproval(workspaceId, result.executionId, approvalId);
      } else if (action === 'apply') {
        await applyAgentRunApproval(workspaceId, result.executionId, approvalId);
      } else if (action === 'rollback') {
        await rollbackAgentRunApproval(workspaceId, result.executionId, approvalId);
      } else if (action === 'resume') {
        const resumeResponse = await resumeAgentRunApproval(
          workspaceId,
          result.executionId,
          approvalId,
        );
        if (
          resumeResponse.recoverableFailure ||
          resumeResponse.agentRunStatus === 'WAITING_APPROVAL'
        ) {
          setActionError(
            resumeResponse.recoverableFailure ??
              'Resume did not complete. The run is still waiting for approval.',
          );
        }
      }

      await syncAfterAction(workspaceId, result.executionId);
    } catch (err: unknown) {
      setActionError(err instanceof Error ? err.message : `Failed to ${action}`);
      // Keep panel usable if backend restored WAITING_APPROVAL after a resume failure.
      await syncAfterAction(workspaceId, result.executionId);
    } finally {
      setBusyAction(null);
    }
  }

  async function handleOperatorRecover(values: OperatorRecoveryFormValues): Promise<void> {
    if (!result || !workspaceId || busyAction) return;

    setBusyAction('recover');
    setActionError(null);

    try {
      const recovered = await recoverIncompleteProposalBatch(
        workspaceId,
        result.executionId,
        values,
      );
      setRecoveryResult(recovered);
      // Refresh AgentRun + pending; clear stale actionable session.
      await syncAfterAction(workspaceId, result.executionId);
    } finally {
      setBusyAction(null);
    }
  }

  return (
    <section className="panel">
      <h2>Agent Tasks</h2>
      <p className="hint">
        Run a LangGraph planning workflow: analysis → plan → review → task breakdown. When the
        agents propose file changes, review each file, approve, apply, then resume explicitly.
        Live activity updates as each workflow stage progresses.
      </p>

      {loadError ? <p className="error">{loadError}</p> : null}
      {restoring ? <p className="hint">Restoring previous agent session…</p> : null}

      {workspaces.length === 0 && !loadError ? (
        <p className="hint">Register a workspace first, then return here.</p>
      ) : (
        <form className="form" onSubmit={(event) => void handleSubmit(event)}>
          <label>
            Workspace
            <select
              value={workspaceId}
              onChange={(event) => setWorkspaceId(event.target.value)}
              disabled={loading || restoring}
              required
            >
              <option value="">Select a workspace…</option>
              {workspaces.map((workspace) => (
                <option key={workspace.id} value={workspace.id}>
                  {workspace.label}
                </option>
              ))}
            </select>
          </label>

          <label>
            Development task
            <textarea
              rows={4}
              value={task}
              onChange={(event) => setTask(event.target.value)}
              placeholder="Add a password reset feature"
              disabled={loading || restoring}
              required
            />
          </label>

          <button type="submit" disabled={loading || restoring || !workspaceId || !task.trim()}>
            {loading ? 'Running agents…' : 'Start agent workflow'}
          </button>
        </form>
      )}

      {error ? <p className="error">{error}</p> : null}

      {loading && !result ? (
        <div className="agent-result">
          <AgentActivityTimeline
            stages={[]}
            emptyHint="Starting agent workflow…"
          />
        </div>
      ) : null}

      {result ? (
        <AgentPanelErrorBoundary
          title="Could not display this agent run"
          onRetry={() => {
            if (result.status === 'WAITING_APPROVAL' || shouldLoadPendingApprovals(result)) {
              void refreshPending(result.workspaceId, result.executionId);
            }
          }}
        >
          <AgentRunResultView
            result={result}
            pending={pending}
            pendingLoading={pendingLoading}
            pendingError={pendingError}
            busyAction={busyAction}
            actionError={actionError}
            recoveryResult={recoveryResult}
            onRefreshPending={() =>
              void refreshPending(result.workspaceId, result.executionId)
            }
            onApprovalAction={handleApprovalAction}
            onOperatorRecover={handleOperatorRecover}
          />
        </AgentPanelErrorBoundary>
      ) : null}
    </section>
  );
}

type AgentRunResultViewProps = {
  result: AgentRunResult;
  pending: AgentRunPendingApprovalResponse | null;
  pendingLoading: boolean;
  pendingError: string | null;
  busyAction: string | null;
  actionError: string | null;
  recoveryResult: RecoverIncompleteProposalBatchResponse | null;
  onRefreshPending: () => void;
  onApprovalAction: (action: ApprovalBatchAction, approvalId: string) => void | Promise<void>;
  onOperatorRecover: (values: OperatorRecoveryFormValues) => Promise<void>;
};

/**
 * Derived approval/timeline rendering lives here so throwables are caught by
 * AgentPanelErrorBoundary instead of blanking the whole Agent Tasks page.
 */
export function AgentRunResultView({
  result,
  pending,
  pendingLoading,
  pendingError,
  busyAction,
  actionError,
  recoveryResult,
  onRefreshPending,
  onApprovalAction,
  onOperatorRecover,
}: AgentRunResultViewProps) {
  const partialPersistence = resolvePartialPersistence(result);
  const proposedFileChanges = resolveProposedFileChangesSafe(
    result.proposedFileChanges,
    result.proposedFileChange,
  );
  const showInteractiveApproval = shouldShowInteractiveApprovalPanel(result, pending);
  const showOperatorRecovery = shouldShowOperatorRecoverySection(pending, result.status);
  const recoveryEligibility = resolveOperatorRecoveryEligibility(pending, result.status);
  const persistedRecoveryAudit = result.proposalRecoveryAudit ?? null;
  const recoveryAuditSource = recoveryResult ?? persistedRecoveryAudit;
  const showRecoveredAudit =
    Boolean(recoveryAuditSource) || recoveryEligibility.kind === 'recovered';
  const showReadOnlyBatch =
    Boolean(pending) &&
    !showInteractiveApproval &&
    (showOperatorRecovery ||
      showRecoveredAudit ||
      result.status === 'CANCELLED' ||
      pending?.batch?.status === 'REJECTED' ||
      pending?.batch?.hasExpired === true ||
      (pending?.proposalPersistence?.status != null &&
        pending.proposalPersistence.status !== 'COMPLETE'));
  const activityStages = buildActivityTimeline(result, { busyAction });
  const planSteps = Array.isArray(result.implementationPlan?.steps)
    ? result.implementationPlan.steps
    : [];
  const planFiles = Array.isArray(result.implementationPlan?.filesLikelyToChange)
    ? result.implementationPlan.filesLikelyToChange
    : [];
  const planRisks = Array.isArray(result.implementationPlan?.risks)
    ? result.implementationPlan.risks
    : [];
  const actionableTasks = Array.isArray(result.actionableTasks) ? result.actionableTasks : [];
  const codeChunks = Array.isArray(result.relevantCodeChunks) ? result.relevantCodeChunks : [];
  const runErrors = Array.isArray(result.errors) ? result.errors : [];
  const showWaitingBanner = result.status === 'WAITING_APPROVAL';
  const idlePartial = {
    isPartialPersistenceFailure: false,
    persistedCount: 0,
    intendedCount: null as number | null,
    message: null as string | null,
  };

  return (
    <div className="agent-result">
      <p className={statusClass(result.status)}>
        Status: <strong>{result.status}</strong>
        {result.reviewApproved ? ' · Plan approved' : ' · Plan not approved'}
        {` · revisions ${result.revisionCount}`}
      </p>
      <p className="mono muted">executionId: {result.executionId}</p>

      {showWaitingBanner ? (
        <div className="agent-waiting-approval" role="status">
          <h3>Waiting for your approval</h3>
          <p className="hint">
            The agent proposed file changes and paused. Review the diff below, then Approve → Apply
            → Resume. Nothing is written to disk until you apply.
          </p>
          {!pending && !pendingLoading ? (
            <button type="button" onClick={onRefreshPending}>
              Load file change approvals
            </button>
          ) : null}
        </div>
      ) : null}

      {pendingLoading ? <p className="hint">Loading approval batch…</p> : null}
      {pendingError ? (
        <div className="agent-recovery" role="alert">
          <p className="error">{pendingError}</p>
          <button type="button" onClick={onRefreshPending}>
            Retry loading approvals
          </button>
        </div>
      ) : null}

      {(showOperatorRecovery || showRecoveredAudit) && pending ? (
        <OperatorRecoveryPanel
          pending={pending}
          agentRunStatus={result.status}
          busy={busyAction === 'recover'}
          recoveryResult={recoveryAuditSource}
          onRecover={onOperatorRecover}
        />
      ) : null}

      {showInteractiveApproval && pending ? (
        <ApprovalBatchPanel
          pending={pending}
          agentRunStatus={result.status}
          partialPersistence={partialPersistence ?? idlePartial}
          busyAction={busyAction}
          actionError={actionError}
          onAction={onApprovalAction}
        />
      ) : null}

      {showReadOnlyBatch && pending && !showInteractiveApproval ? (
        <ApprovalBatchPanel
          pending={pending}
          agentRunStatus={result.status}
          partialPersistence={partialPersistence ?? idlePartial}
          busyAction={busyAction}
          actionError={actionError}
          onAction={onApprovalAction}
        />
      ) : null}

      {partialPersistence.isPartialPersistenceFailure && !pending ? (
        <div className="agent-recovery" role="alert">
          <h3>Partial persistence failure</h3>
          <p className="error">
            {partialPersistence.message ??
              'Some proposals were persisted before the run failed. This is a recovery state, not a normal approval workflow.'}
          </p>
          <p className="hint">
            Persisted {partialPersistence.persistedCount}
            {partialPersistence.intendedCount != null
              ? ` of ${partialPersistence.intendedCount}`
              : ''}{' '}
            proposal(s). Approve, apply, and resume actions are disabled for orphaned proposals.
            Load the pending approval payload to use Operator Recovery when available.
          </p>
          {proposedFileChanges.length > 0 ? (
            <ul className="agent-proposed-files">
              {proposedFileChanges.map((item) => (
                <li key={item.fileChangeId} className="mono">
                  {item.changeType} {item.filePath} ({item.proposedContentBytes} bytes)
                </li>
              ))}
            </ul>
          ) : null}
        </div>
      ) : null}

      {!partialPersistence.isPartialPersistenceFailure &&
      proposedFileChanges.length > 0 &&
      !showReadOnlyBatch &&
      !showInteractiveApproval ? (
        <div>
          <h3>Proposed file changes</h3>
          <ul className="agent-proposed-files">
            {proposedFileChanges.map((item) => (
              <li key={item.fileChangeId}>
                <span className="mono">
                  {item.changeType} {item.filePath}
                </span>
                <span className="muted"> · {item.proposedContentBytes} bytes</span>
              </li>
            ))}
          </ul>
          {showWaitingBanner ? (
            <p className="hint">
              Full diffs appear in File change approvals once the pending batch loads.
            </p>
          ) : null}
        </div>
      ) : null}

      <AgentActivityTimeline
        stages={activityStages}
        emptyHint={
          shouldPollAgentRun(result.status)
            ? 'Waiting for the first workflow stage…'
            : 'No workflow stages were recorded for this execution.'
        }
      />

      {runErrors.length > 0 ? (
        <div>
          <h3>Errors</h3>
          <ul>
            {runErrors.map((item) => (
              <li key={item}>{item}</li>
            ))}
          </ul>
        </div>
      ) : null}

      {result.analysis ? (
        <div>
          <h3>Analysis</h3>
          <pre className="agent-block">{result.analysis}</pre>
        </div>
      ) : null}

      {result.implementationPlan ? (
        <div>
          <h3>Implementation plan</h3>
          <p>{result.implementationPlan.summary}</p>
          <h4>Steps</h4>
          <ol>
            {planSteps.map((item, index) => (
              <li key={`${index}:${item}`}>{item}</li>
            ))}
          </ol>
          <h4>Files likely to change</h4>
          <ul>
            {planFiles.map((file) => (
              <li key={file} className="mono">
                {file}
              </li>
            ))}
          </ul>
          <h4>Risks</h4>
          <ul>
            {planRisks.map((risk, index) => (
              <li key={`${index}:${risk}`}>{risk}</li>
            ))}
          </ul>
        </div>
      ) : null}

      {result.reviewFeedback ? (
        <div>
          <h3>Review feedback</h3>
          <pre className="agent-block">{result.reviewFeedback}</pre>
        </div>
      ) : null}

      {actionableTasks.length > 0 ? (
        <div>
          <h3>Actionable tasks</h3>
          <ul className="agent-tasks">
            {actionableTasks.map((item) => (
              <li key={item.id}>
                <strong>
                  {item.id}: {item.title}
                </strong>
                <p>{item.description}</p>
                <p className="muted">Validation: {item.validation}</p>
                {Array.isArray(item.dependsOn) && item.dependsOn.length > 0 ? (
                  <p className="muted">Depends on: {item.dependsOn.join(', ')}</p>
                ) : null}
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      {codeChunks.length > 0 ? (
        <div>
          <h3>Retrieved code references</h3>
          <ul>
            {codeChunks.map((chunk) => (
              <li key={`${chunk.filePath}:${chunk.startLine}`}>
                <span className="mono">{chunk.filePath}</span>
                <span className="muted">
                  {' '}
                  lines {chunk.startLine}–{chunk.endLine}
                </span>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </div>
  );
}
