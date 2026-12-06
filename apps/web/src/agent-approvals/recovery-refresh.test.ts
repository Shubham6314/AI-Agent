import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import {
  recoverIncompleteProposalBatch,
  setOperatorRecoveryTokenOverride,
} from '../api/client';
import {
  clearApprovalSession,
  loadApprovalSession,
  saveApprovalSession,
  syncApprovalSessionForLifecycle,
} from './approval-session';
import { resolveRecoveredBatchDisplay } from './operator-recovery';
import { makeFileChange, makePair, makePending } from './test-fixtures';

const originalFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = originalFetch;
  setOperatorRecoveryTokenOverride(null);
});

function memoryStorage(): Storage {
  const map = new Map<string, string>();
  return {
    get length() {
      return map.size;
    },
    clear() {
      map.clear();
    },
    getItem(key: string) {
      return map.has(key) ? map.get(key)! : null;
    },
    key(index: number) {
      return [...map.keys()][index] ?? null;
    },
    removeItem(key: string) {
      map.delete(key);
    },
    setItem(key: string, value: string) {
      map.set(key, value);
    },
  };
}

describe('successful operator recovery refresh contract', () => {
  it('clears approval-session state after recovery and keeps cancelled pending payload usable', async () => {
    const storage = memoryStorage();
    saveApprovalSession(storage, { workspaceId: 'ws-1', executionId: 'run-1' });
    setOperatorRecoveryTokenOverride('token');

    globalThis.fetch = (async () =>
      new Response(
        JSON.stringify({
          executionId: 'run-1',
          workspaceId: 'ws-1',
          agentRunStatus: 'CANCELLED',
          proposalPersistence: { status: 'IN_PROGRESS', intendedCount: 2, persistedCount: 1 },
          pendingApprovalsExpired: 1,
          expiredApprovalIds: ['ap-A'],
          hasAppliedChangesRemaining: true,
          recovery: {
            operatorId: 'ops-1',
            reason: 'interrupted',
            recoveredAt: '2026-01-02T00:00:00.000Z',
            agentRunId: 'run-1',
            proposalPersistenceStatus: 'IN_PROGRESS',
            expiredApprovalIds: ['ap-A'],
            pendingApprovalsExpired: 1,
            hasAppliedChangesRemaining: true,
          },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      )) as typeof fetch;

    const recovery = await recoverIncompleteProposalBatch('ws-1', 'run-1', {
      reason: 'interrupted',
      operatorId: 'ops-1',
    });

    assert.equal(recovery.agentRunStatus, 'CANCELLED');
    assert.equal(recovery.hasAppliedChangesRemaining, true);

    // Simulate AgentTasksPanel syncAfterAction after recovery:
    const refreshedPending = makePending(
      [
        makePair({
          approvalId: 'ap-A',
          status: 'EXPIRED',
          fileChange: makeFileChange({
            id: 'fc-A',
            path: 'a.ts',
            appliedAt: '2026-01-01T00:00:00.000Z',
          }),
          reason: 'Expired by operator recovery: interrupted',
        }),
      ],
      {
        proposalPersistence: recovery.proposalPersistence,
        agentRunStatus: 'CANCELLED',
      },
    );

    assert.equal(
      syncApprovalSessionForLifecycle(
        storage,
        { workspaceId: 'ws-1', executionId: 'run-1' },
        'CANCELLED',
        refreshedPending,
      ),
      'cleared',
    );
    assert.equal(loadApprovalSession(storage), null);

    // Historical applied change remains on the refreshed pending payload.
    const appliedPair = refreshedPending.approvals.find((pair) => pair.approval.id === 'ap-A');
    assert.equal(appliedPair?.fileChange?.appliedAt != null, true);

    // After browser refresh, AgentRunResult.proposalRecoveryAudit supplies the real audit.
    const refreshedDisplay = resolveRecoveredBatchDisplay(
      refreshedPending,
      'CANCELLED',
      recovery.recovery,
    );
    assert.equal(refreshedDisplay.source, 'recovery_response');
    assert.equal(refreshedDisplay.operatorId, 'ops-1');
    assert.equal(refreshedDisplay.reason, 'interrupted');
    clearApprovalSession(storage);
  });
});
