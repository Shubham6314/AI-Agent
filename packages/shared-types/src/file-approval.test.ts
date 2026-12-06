import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  deriveApprovalBatchState,
  isApprovalBatchReadyToResume,
  isApprovalBatchReadyToResumeWithLifecycle,
  isProposalPersistenceComplete,
  parseCreateAgentRunFileChangeProposalRequest,
  parseProposalBatchRecoveryAudit,
  parseRecoverIncompleteProposalBatchRequest,
  toProposalPersistenceLifecycle,
} from './file-approval';

describe('proposal persistence lifecycle contracts (7.1.3C4A)', () => {
  it('requires proposalIntendedCount on proposal requests', () => {
    assert.throws(
      () =>
        parseCreateAgentRunFileChangeProposalRequest({
          filePath: 'a.ts',
          changeType: 'CREATE',
          proposedContent: 'x',
        }),
      /proposalIntendedCount/,
    );

    const parsed = parseCreateAgentRunFileChangeProposalRequest({
      filePath: 'a.ts',
      changeType: 'CREATE',
      proposedContent: 'x',
      proposalIntendedCount: 1,
    });
    assert.equal(parsed.proposalIntendedCount, 1);
  });

  it('treats only COMPLETE matching counts as proposal-complete', () => {
    assert.equal(
      isProposalPersistenceComplete({
        status: 'COMPLETE',
        intendedCount: 2,
        persistedCount: 2,
      }),
      true,
    );
    assert.equal(
      isProposalPersistenceComplete({
        status: 'IN_PROGRESS',
        intendedCount: 2,
        persistedCount: 2,
      }),
      false,
    );
    assert.equal(
      isProposalPersistenceComplete({
        status: 'INCOMPLETE',
        intendedCount: 2,
        persistedCount: 1,
      }),
      false,
    );
    assert.equal(
      isProposalPersistenceComplete({
        status: 'NONE',
        intendedCount: null,
        persistedCount: 0,
      }),
      false,
    );
    assert.equal(
      isProposalPersistenceComplete({
        status: 'COMPLETE',
        intendedCount: 2,
        persistedCount: 1,
      }),
      false,
    );
  });

  it('blocks resume readiness for IN_PROGRESS / INCOMPLETE / NONE even when derived batch looks APPLIED', () => {
    const batch = deriveApprovalBatchState([
      {
        id: 'ap-1',
        status: 'APPROVED',
        fileChangeId: 'fc-1',
        linkedFileChangeId: 'fc-1',
        appliedAt: '2024-01-01T00:00:00.000Z',
        rolledBackAt: null,
      },
    ]);
    assert.equal(isApprovalBatchReadyToResume(batch), true);

    assert.equal(
      isApprovalBatchReadyToResumeWithLifecycle(batch, {
        status: 'IN_PROGRESS',
        intendedCount: 1,
        persistedCount: 1,
      }),
      false,
    );
    assert.equal(
      isApprovalBatchReadyToResumeWithLifecycle(batch, {
        status: 'INCOMPLETE',
        intendedCount: 2,
        persistedCount: 1,
      }),
      false,
    );
    assert.equal(
      isApprovalBatchReadyToResumeWithLifecycle(batch, {
        status: 'NONE',
        intendedCount: null,
        persistedCount: 0,
      }),
      false,
    );
    assert.equal(
      isApprovalBatchReadyToResumeWithLifecycle(batch, {
        status: 'COMPLETE',
        intendedCount: 1,
        persistedCount: 1,
      }),
      true,
    );
    // requiredCount must match intendedCount — do not trust Approval rows alone.
    assert.equal(
      isApprovalBatchReadyToResumeWithLifecycle(batch, {
        status: 'COMPLETE',
        intendedCount: 2,
        persistedCount: 2,
      }),
      false,
    );
  });

  it('normalizes lifecycle fields safely', () => {
    assert.deepEqual(
      toProposalPersistenceLifecycle({
        status: 'COMPLETE',
        intendedCount: 3,
        persistedCount: 3,
      }),
      { status: 'COMPLETE', intendedCount: 3, persistedCount: 3 },
    );
    assert.deepEqual(
      toProposalPersistenceLifecycle({
        status: 'weird',
        intendedCount: undefined,
        persistedCount: null,
      }),
      { status: 'NONE', intendedCount: null, persistedCount: 0 },
    );
  });
});

describe('incomplete proposal-batch recovery contracts (7.1.3C4B)', () => {
  it('requires non-empty reason and operatorId', () => {
    assert.throws(
      () => parseRecoverIncompleteProposalBatchRequest({ operatorId: 'ops' }),
      /reason/,
    );
    assert.throws(
      () => parseRecoverIncompleteProposalBatchRequest({ reason: '  ', operatorId: 'ops' }),
      /reason/,
    );
    assert.throws(
      () => parseRecoverIncompleteProposalBatchRequest({ reason: 'stuck' }),
      /operatorId/,
    );
    assert.throws(
      () => parseRecoverIncompleteProposalBatchRequest({ reason: 'stuck', operatorId: ' ' }),
      /operatorId/,
    );

    const parsed = parseRecoverIncompleteProposalBatchRequest({
      reason: '  stuck after crash  ',
      operatorId: '  ops-alice  ',
    });
    assert.deepEqual(parsed, {
      reason: 'stuck after crash',
      operatorId: 'ops-alice',
    });
  });

  it('parses persisted proposalRecoveryAudit JSON and rejects invalid shapes', () => {
    assert.equal(parseProposalBatchRecoveryAudit(null), null);
    assert.equal(parseProposalBatchRecoveryAudit(undefined), null);
    assert.equal(parseProposalBatchRecoveryAudit({ operatorId: 'ops' }), null);

    const audit = parseProposalBatchRecoveryAudit({
      operatorId: '  ops-1  ',
      reason: '  interrupted  ',
      recoveredAt: '2026-01-02T00:00:00.000Z',
      agentRunId: 'run-1',
      proposalPersistenceStatus: 'IN_PROGRESS',
      expiredApprovalIds: ['ap-A', 'ap-B'],
      pendingApprovalsExpired: 2,
      hasAppliedChangesRemaining: true,
    });
    assert.deepEqual(audit, {
      operatorId: 'ops-1',
      reason: 'interrupted',
      recoveredAt: '2026-01-02T00:00:00.000Z',
      agentRunId: 'run-1',
      proposalPersistenceStatus: 'IN_PROGRESS',
      expiredApprovalIds: ['ap-A', 'ap-B'],
      pendingApprovalsExpired: 2,
      hasAppliedChangesRemaining: true,
    });
  });
});
