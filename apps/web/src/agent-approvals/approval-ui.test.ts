import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { deriveApprovalBatchState, isApprovalBatchReadyToResume } from '@devpilot/shared-types';
import {
  canResumeApprovalBatch,
  getApprovalItemActions,
  getApprovalItemDisplayStatus,
  pickResumeApprovalId,
  REJECT_CONFIRMATION_MESSAGE,
  resolvePartialPersistence,
  selectApprovalPair,
  shouldLoadPendingApprovals,
  shouldShowInteractiveApprovalPanel,
} from './approval-ui';
import {
  batchFromPairs,
  makeAgentRun,
  makeFileChange,
  makePair,
  makePending,
  twoFilePendingBatch,
} from './test-fixtures';

describe('approval-ui multi-file helpers', () => {
  it('renders-ready pairs expose distinct file paths and statuses', () => {
    const { pairs } = twoFilePendingBatch();
    assert.equal(pairs.length, 2);
    assert.equal(getApprovalItemDisplayStatus(pairs[0]!), 'PENDING');
    assert.equal(getApprovalItemDisplayStatus(pairs[1]!), 'PENDING');
    assert.equal(pairs[0]!.fileChange?.path, 'src/a.ts');
    assert.equal(pairs[1]!.fileChange?.path, 'src/b.ts');
  });

  it('selects a specific file for diff viewing', () => {
    const { pairs } = twoFilePendingBatch();
    const selected = selectApprovalPair(pairs, 'ap-B');
    assert.equal(selected?.approval.id, 'ap-B');
    assert.match(selected?.fileChange?.unifiedDiff ?? '', /src\/b\.ts/);
  });

  it('allows approve/reject only while PENDING', () => {
    const pending = makePair({
      approvalId: 'ap-1',
      status: 'PENDING',
      fileChange: makeFileChange({ id: 'fc-1', path: 'a.ts' }),
    });
    const actions = getApprovalItemActions(pending, { interactive: true });
    assert.deepEqual(actions, {
      approve: true,
      reject: true,
      apply: false,
      rollback: false,
    });
  });

  it('reject confirmation explains sibling expiry and no auto-rollback', () => {
    assert.match(REJECT_CONFIRMATION_MESSAGE, /cancels the entire agent run/i);
    assert.match(REJECT_CONFIRMATION_MESSAGE, /expire/i);
    assert.match(REJECT_CONFIRMATION_MESSAGE, /not be rolled back automatically/i);
  });

  it('allows apply only for APPROVED unapplied files', () => {
    const approved = makePair({
      approvalId: 'ap-1',
      status: 'APPROVED',
      fileChange: makeFileChange({ id: 'fc-1', path: 'a.ts', appliedAt: null }),
    });
    assert.equal(getApprovalItemDisplayStatus(approved), 'APPROVED');
    assert.deepEqual(getApprovalItemActions(approved, { interactive: true }), {
      approve: false,
      reject: false,
      apply: true,
      rollback: false,
    });
  });

  it('disables resume while any required file remains unapplied', () => {
    const pairs = [
      makePair({
        approvalId: 'ap-A',
        status: 'APPROVED',
        fileChange: makeFileChange({
          id: 'fc-A',
          path: 'a.ts',
          appliedAt: '2026-01-01T00:00:00.000Z',
        }),
      }),
      makePair({
        approvalId: 'ap-B',
        status: 'APPROVED',
        fileChange: makeFileChange({ id: 'fc-B', path: 'b.ts', appliedAt: null }),
      }),
    ];
    const batch = batchFromPairs(pairs);
    assert.equal(batch.status, 'APPROVED');
    assert.equal(isApprovalBatchReadyToResume(batch), false);
    assert.equal(
      canResumeApprovalBatch(
        batch,
        'WAITING_APPROVAL',
        {
          isPartialPersistenceFailure: false,
          persistedCount: 0,
          intendedCount: null,
          message: null,
        },
        { status: 'COMPLETE', intendedCount: 2, persistedCount: 2 },
      ),
      false,
    );
  });

  it('enables resume when the batch is fully applied', () => {
    const pairs = [
      makePair({
        approvalId: 'ap-A',
        status: 'APPROVED',
        fileChange: makeFileChange({
          id: 'fc-A',
          path: 'a.ts',
          appliedAt: '2026-01-01T00:00:00.000Z',
        }),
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
    ];
    const batch = batchFromPairs(pairs);
    assert.equal(batch.status, 'APPLIED');
    assert.equal(isApprovalBatchReadyToResume(batch), true);
    assert.equal(
      canResumeApprovalBatch(
        batch,
        'WAITING_APPROVAL',
        {
          isPartialPersistenceFailure: false,
          persistedCount: 0,
          intendedCount: null,
          message: null,
        },
        { status: 'COMPLETE', intendedCount: 2, persistedCount: 2 },
      ),
      true,
    );
    assert.equal(
      canResumeApprovalBatch(
        batch,
        'WAITING_APPROVAL',
        {
          isPartialPersistenceFailure: false,
          persistedCount: 0,
          intendedCount: null,
          message: null,
        },
        { status: 'INCOMPLETE', intendedCount: 2, persistedCount: 2 },
      ),
      false,
    );
    assert.equal(pickResumeApprovalId(pairs), 'ap-A');
  });

  it('allows rollback for applied files and blocks resume after rollback', () => {
    const rolled = makePair({
      approvalId: 'ap-1',
      status: 'APPROVED',
      fileChange: makeFileChange({
        id: 'fc-1',
        path: 'a.ts',
        appliedAt: '2026-01-01T00:00:00.000Z',
        rolledBackAt: '2026-01-01T00:05:00.000Z',
      }),
    });
    assert.equal(getApprovalItemDisplayStatus(rolled), 'ROLLED_BACK');
    assert.deepEqual(getApprovalItemActions(rolled, { interactive: true }), {
      approve: false,
      reject: false,
      apply: false,
      rollback: false,
    });

    const applied = makePair({
      approvalId: 'ap-2',
      status: 'APPROVED',
      fileChange: makeFileChange({
        id: 'fc-2',
        path: 'b.ts',
        appliedAt: '2026-01-01T00:00:00.000Z',
      }),
    });
    assert.deepEqual(getApprovalItemActions(applied, { interactive: true }), {
      approve: false,
      reject: false,
      apply: false,
      rollback: true,
    });

    const batch = deriveApprovalBatchState([
      {
        id: 'ap-1',
        status: 'APPROVED',
        fileChangeId: 'fc-1',
        linkedFileChangeId: 'fc-1',
        appliedAt: '2026-01-01T00:00:00.000Z',
        rolledBackAt: '2026-01-01T00:05:00.000Z',
      },
    ]);
    assert.equal(batch.status, 'ROLLED_BACK');
    assert.equal(isApprovalBatchReadyToResume(batch), false);
  });

  it('treats failed partial-persistence runs as recovery, not approval workflow', () => {
    const result = makeAgentRun({
      status: 'FAILED',
      proposedFileChanges: [
        {
          filePath: 'src/a.ts',
          changeType: 'CREATE',
          proposedContentBytes: 4,
          fileChangeId: 'fc-A',
          approvalId: 'ap-A',
        },
      ],
      proposedFileChange: {
        filePath: 'src/a.ts',
        changeType: 'CREATE',
        proposedContentBytes: 4,
        fileChangeId: 'fc-A',
        approvalId: 'ap-A',
      },
      errors: [
        'Partial persistence failure after 1/2 proposals: boom. Successfully persisted approvalIds=[ap-A] fileChangeIds=[fc-A].',
      ],
      steps: [
        {
          stepIndex: 4,
          type: 'propose_file_change',
          name: 'Propose file changes',
          status: 'FAILED',
          error: 'Partial persistence failure',
          output: {
            partialPersistence: true,
            persistedCount: 1,
            intendedCount: 2,
          },
        },
      ],
      completedAt: '2026-01-01T00:02:00.000Z',
    });

    const partial = resolvePartialPersistence(result);
    assert.equal(partial.isPartialPersistenceFailure, true);
    assert.equal(partial.persistedCount, 1);
    assert.equal(partial.intendedCount, 2);
    // Still load pending so Operator Recovery can use the durable lifecycle.
    assert.equal(shouldLoadPendingApprovals(result), true);
    assert.equal(
      shouldShowInteractiveApprovalPanel(
        result,
        makePending([], {
          proposalPersistence: { status: 'INCOMPLETE', intendedCount: 2, persistedCount: 1 },
        }),
      ),
      false,
    );
    assert.equal(
      canResumeApprovalBatch(
        batchFromPairs([]),
        result.status,
        partial,
        { status: 'INCOMPLETE', intendedCount: 2, persistedCount: 1 },
      ),
      false,
    );
  });

  it('disables item actions while busy or when not interactive', () => {
    const pending = makePair({
      approvalId: 'ap-1',
      status: 'PENDING',
      fileChange: makeFileChange({ id: 'fc-1', path: 'a.ts' }),
    });
    assert.deepEqual(getApprovalItemActions(pending, { interactive: true, busy: true }), {
      approve: false,
      reject: false,
      apply: false,
      rollback: false,
    });
    assert.deepEqual(getApprovalItemActions(pending, { interactive: false }), {
      approve: false,
      reject: false,
      apply: false,
      rollback: false,
    });
  });

  it('loads pending approvals for WAITING_APPROVAL and cancelled batches with proposals', () => {
    const waiting = makeAgentRun({
      status: 'WAITING_APPROVAL',
      completedAt: null,
      proposedFileChanges: [
        {
          filePath: 'a.ts',
          changeType: 'MODIFY',
          proposedContentBytes: 2,
          fileChangeId: 'fc-1',
          approvalId: 'ap-1',
        },
      ],
    });
    assert.equal(shouldLoadPendingApprovals(waiting), true);

    const cancelled = makeAgentRun({
      status: 'CANCELLED',
      proposedFileChanges: [
        {
          filePath: 'a.ts',
          changeType: 'MODIFY',
          proposedContentBytes: 2,
          fileChangeId: 'fc-1',
          approvalId: 'ap-1',
        },
      ],
    });
    assert.equal(shouldLoadPendingApprovals(cancelled), true);
  });
});
