import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { ApiRequestError } from '../api/errors';
import {
  OPERATOR_RECOVERY_CONFIRMATION_MESSAGE,
  confirmOperatorRecovery,
  isApprovalSessionActionable,
  isOperatorRecoveryFormValid,
  mapOperatorRecoveryError,
  resolveOperatorRecoveryEligibility,
  resolveRecoveredBatchDisplay,
  shouldShowOperatorRecoverySection,
  validateOperatorRecoveryForm,
} from './operator-recovery';
import { makeFileChange, makePair, makePending } from './test-fixtures';

const idlePartialPairs = [
  makePair({
    approvalId: 'ap-A',
    status: 'PENDING',
    fileChange: makeFileChange({ id: 'fc-A', path: 'a.ts' }),
  }),
];

describe('operator recovery eligibility', () => {
  it('shows recovery for IN_PROGRESS / INCOMPLETE / legacy NONE with records', () => {
    const inProgress = makePending(idlePartialPairs, {
      proposalPersistence: { status: 'IN_PROGRESS', intendedCount: 2, persistedCount: 1 },
      agentRunStatus: 'FAILED',
    });
    assert.equal(shouldShowOperatorRecoverySection(inProgress, 'FAILED'), true);
    assert.equal(resolveOperatorRecoveryEligibility(inProgress, 'FAILED').kind, 'in_progress');

    const incomplete = makePending(idlePartialPairs, {
      proposalPersistence: { status: 'INCOMPLETE', intendedCount: 2, persistedCount: 1 },
      agentRunStatus: 'FAILED',
    });
    assert.equal(shouldShowOperatorRecoverySection(incomplete, 'FAILED'), true);
    assert.match(
      resolveOperatorRecoveryEligibility(incomplete, 'FAILED').message,
      /partial\/incomplete/i,
    );

    const legacy = makePending(idlePartialPairs, {
      proposalPersistence: { status: 'NONE', intendedCount: null, persistedCount: 0 },
      agentRunStatus: 'WAITING_APPROVAL',
    });
    assert.equal(shouldShowOperatorRecoverySection(legacy, 'WAITING_APPROVAL'), true);
    assert.equal(resolveOperatorRecoveryEligibility(legacy, 'WAITING_APPROVAL').kind, 'legacy_none');
  });

  it('does not show recovery for COMPLETE actionable batches', () => {
    const complete = makePending(idlePartialPairs, {
      proposalPersistence: { status: 'COMPLETE', intendedCount: 1, persistedCount: 1 },
      agentRunStatus: 'WAITING_APPROVAL',
    });
    assert.equal(shouldShowOperatorRecoverySection(complete, 'WAITING_APPROVAL'), false);
    assert.equal(resolveOperatorRecoveryEligibility(complete, 'WAITING_APPROVAL').kind, 'complete');
  });

  it('treats recovered CANCELLED incomplete batches as non-actionable recovered state', () => {
    const recovered = makePending(
      [
        makePair({
          approvalId: 'ap-A',
          status: 'EXPIRED',
          fileChange: makeFileChange({
            id: 'fc-A',
            path: 'a.ts',
            appliedAt: '2026-01-01T00:00:00.000Z',
          }),
          reason: 'Expired by operator recovery: stuck mid-batch',
        }),
      ],
      {
        proposalPersistence: { status: 'IN_PROGRESS', intendedCount: 2, persistedCount: 1 },
        agentRunStatus: 'CANCELLED',
      },
    );
    assert.equal(shouldShowOperatorRecoverySection(recovered, 'CANCELLED'), false);
    assert.equal(resolveOperatorRecoveryEligibility(recovered, 'CANCELLED').kind, 'recovered');
    assert.equal(isApprovalSessionActionable('CANCELLED', recovered), false);
  });
});

describe('operator recovery form validation', () => {
  it('rejects blank / whitespace-only reason and operatorId', () => {
    assert.deepEqual(validateOperatorRecoveryForm({ reason: '   ', operatorId: 'ops' }), {
      reason: 'A non-empty operator recovery reason is required.',
    });
    assert.deepEqual(validateOperatorRecoveryForm({ reason: 'stuck', operatorId: '\t' }), {
      operatorId:
        'A non-empty operator ID is required (no authenticated identity is available).',
    });
    assert.equal(isOperatorRecoveryFormValid({ reason: '  ', operatorId: '  ' }), false);
    assert.equal(isOperatorRecoveryFormValid({ reason: 'stuck', operatorId: 'ops-1' }), true);
  });

  it('requires destructive confirmation copy', () => {
    assert.match(OPERATOR_RECOVERY_CONFIRMATION_MESSAGE, /permanently cancels/i);
    assert.match(OPERATOR_RECOVERY_CONFIRMATION_MESSAGE, /not rolled back/i);
    assert.equal(
      confirmOperatorRecovery(() => false),
      false,
    );
    assert.equal(
      confirmOperatorRecovery(() => true),
      true,
    );
  });
});

describe('operator recovery error mapping', () => {
  it('maps 401 authorization failures without retry semantics', () => {
    const message = mapOperatorRecoveryError(
      new ApiRequestError('Invalid or missing operator recovery token', 401),
    );
    assert.match(message, /Authorization failed \(401\)/);
    assert.match(message, /OPERATOR_RECOVERY_TOKEN/);
  });

  it('maps 409 concurrent / already-recovered conflicts', () => {
    const message = mapOperatorRecoveryError(
      new ApiRequestError('already recovered', 409),
    );
    assert.match(message, /409/);
    assert.match(message, /already-recovered|Concurrent/i);
  });

  it('maps 400 already-recovered style messages', () => {
    const message = mapOperatorRecoveryError(
      new ApiRequestError('Agent run run-1 has already been recovered by an operator', 400),
    );
    assert.match(message, /already recovered/i);
  });
});

describe('recovered batch display + session actionability', () => {
  it('keeps applied changes visible in recovered display', () => {
    const pending = makePending(
      [
        makePair({
          approvalId: 'ap-A',
          status: 'EXPIRED',
          fileChange: makeFileChange({
            id: 'fc-A',
            path: 'a.ts',
            appliedAt: '2026-01-01T00:00:00.000Z',
          }),
          reason: 'Expired by operator recovery: nest crash',
        }),
        makePair({
          approvalId: 'ap-B',
          status: 'APPROVED',
          fileChange: makeFileChange({
            id: 'fc-B',
            path: 'b.ts',
            appliedAt: '2026-01-01T00:00:01.000Z',
          }),
        }),
      ],
      {
        proposalPersistence: { status: 'INCOMPLETE', intendedCount: 2, persistedCount: 2 },
        agentRunStatus: 'CANCELLED',
      },
    );

    const display = resolveRecoveredBatchDisplay(pending, 'CANCELLED', null);
    assert.equal(display.recovered, true);
    assert.equal(display.hasAppliedChangesRemaining, true);
    assert.equal(display.reason, 'nest crash');
    assert.deepEqual(display.expiredApprovalIds, ['ap-A']);
  });

  it('uses recovery API response audit fields when present', () => {
    const pending = makePending(idlePartialPairs, {
      proposalPersistence: { status: 'IN_PROGRESS', intendedCount: 2, persistedCount: 1 },
      agentRunStatus: 'CANCELLED',
    });
    const display = resolveRecoveredBatchDisplay(pending, 'CANCELLED', {
      executionId: 'run-1',
      workspaceId: 'ws-1',
      agentRunStatus: 'CANCELLED',
      proposalPersistence: { status: 'IN_PROGRESS', intendedCount: 2, persistedCount: 1 },
      pendingApprovalsExpired: 1,
      expiredApprovalIds: ['ap-A'],
      hasAppliedChangesRemaining: false,
      recovery: {
        operatorId: 'ops-9',
        reason: 'interrupted',
        recoveredAt: '2026-01-02T00:00:00.000Z',
        agentRunId: 'run-1',
        proposalPersistenceStatus: 'IN_PROGRESS',
        expiredApprovalIds: ['ap-A'],
        pendingApprovalsExpired: 1,
        hasAppliedChangesRemaining: false,
      },
    });
    assert.equal(display.operatorId, 'ops-9');
    assert.equal(display.recoveredAt, '2026-01-02T00:00:00.000Z');
    assert.equal(display.source, 'recovery_response');
  });

  it('prefers persisted AgentRunResult.proposalRecoveryAudit after refresh over Approval.reason inference', () => {
    const pending = makePending(
      [
        makePair({
          approvalId: 'ap-A',
          status: 'EXPIRED',
          fileChange: makeFileChange({ id: 'fc-A', path: 'a.ts' }),
          reason: 'Expired by operator recovery: stale-reason-should-not-win',
        }),
      ],
      {
        proposalPersistence: { status: 'INCOMPLETE', intendedCount: 2, persistedCount: 1 },
        agentRunStatus: 'CANCELLED',
      },
    );

    const display = resolveRecoveredBatchDisplay(pending, 'CANCELLED', {
      operatorId: 'ops-persisted',
      reason: 'real-persisted-audit',
      recoveredAt: '2026-01-03T00:00:00.000Z',
      agentRunId: 'run-1',
      proposalPersistenceStatus: 'INCOMPLETE',
      expiredApprovalIds: ['ap-A'],
      pendingApprovalsExpired: 1,
      hasAppliedChangesRemaining: false,
    });

    assert.equal(display.source, 'recovery_response');
    assert.equal(display.operatorId, 'ops-persisted');
    assert.equal(display.reason, 'real-persisted-audit');
    assert.equal(display.recoveredAt, '2026-01-03T00:00:00.000Z');
  });

  it('does not treat COMPLETE WAITING_APPROVAL as non-actionable for sessions', () => {
    const complete = makePending(idlePartialPairs, {
      proposalPersistence: { status: 'COMPLETE', intendedCount: 1, persistedCount: 1 },
    });
    assert.equal(isApprovalSessionActionable('WAITING_APPROVAL', complete), true);
    assert.equal(
      isApprovalSessionActionable(
        'WAITING_APPROVAL',
        makePending(idlePartialPairs, {
          proposalPersistence: { status: 'IN_PROGRESS', intendedCount: 2, persistedCount: 1 },
        }),
      ),
      false,
    );
  });
});
