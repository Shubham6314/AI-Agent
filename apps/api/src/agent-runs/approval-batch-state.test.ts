import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  deriveApprovalBatchState,
  isApprovalBatchReadyToResume,
  type ApprovalBatchInput,
} from '@devpilot/shared-types';

function row(
  overrides: Partial<ApprovalBatchInput> & Pick<ApprovalBatchInput, 'id' | 'status'>,
): ApprovalBatchInput {
  const fileChangeId = overrides.fileChangeId ?? `fc-${overrides.id}`;
  return {
    fileChangeId,
    linkedFileChangeId: overrides.linkedFileChangeId ?? fileChangeId,
    appliedAt: overrides.appliedAt ?? null,
    rolledBackAt: overrides.rolledBackAt ?? null,
    ...overrides,
  };
}

describe('deriveApprovalBatchState', () => {
  it('A approved, B pending → PENDING', () => {
    const batch = deriveApprovalBatchState([
      row({ id: 'a', status: 'APPROVED', appliedAt: null }),
      row({ id: 'b', status: 'PENDING' }),
    ]);
    assert.equal(batch.status, 'PENDING');
    assert.equal(batch.hasPending, true);
    assert.equal(batch.hasApproved, true);
    assert.equal(isApprovalBatchReadyToResume(batch), false);
  });

  it('all approved, only A applied → APPROVED', () => {
    const batch = deriveApprovalBatchState([
      row({ id: 'a', status: 'APPROVED', appliedAt: '2024-01-01T00:00:00.000Z' }),
      row({ id: 'b', status: 'APPROVED', appliedAt: null }),
    ]);
    assert.equal(batch.status, 'APPROVED');
    assert.equal(batch.hasApplied, true);
    assert.equal(batch.appliedCount, 1);
    assert.equal(batch.approvedCount, 2);
    assert.equal(isApprovalBatchReadyToResume(batch), false);
  });

  it('all approved and applied → APPLIED', () => {
    const batch = deriveApprovalBatchState([
      row({ id: 'a', status: 'APPROVED', appliedAt: '2024-01-01T00:00:00.000Z' }),
      row({ id: 'b', status: 'APPROVED', appliedAt: '2024-01-01T00:00:00.000Z' }),
    ]);
    assert.equal(batch.status, 'APPLIED');
    assert.equal(isApprovalBatchReadyToResume(batch), true);
  });

  it('one rejected → REJECTED (precedence over PENDING siblings)', () => {
    const batch = deriveApprovalBatchState([
      row({ id: 'a', status: 'REJECTED' }),
      row({ id: 'b', status: 'PENDING' }),
    ]);
    assert.equal(batch.status, 'REJECTED');
    assert.equal(batch.hasRejected, true);
    assert.equal(batch.hasPending, true);
  });

  it('one applied file rolled back → ROLLED_BACK', () => {
    const batch = deriveApprovalBatchState([
      row({
        id: 'a',
        status: 'APPROVED',
        appliedAt: '2024-01-01T00:00:00.000Z',
        rolledBackAt: '2024-01-02T00:00:00.000Z',
      }),
      row({ id: 'b', status: 'APPROVED', appliedAt: '2024-01-01T00:00:00.000Z' }),
    ]);
    assert.equal(batch.status, 'ROLLED_BACK');
    assert.equal(batch.hasRolledBack, true);
    assert.equal(isApprovalBatchReadyToResume(batch), false);
  });

  it('missing FileChange relationship → INCONSISTENT (highest precedence)', () => {
    const batch = deriveApprovalBatchState([
      row({
        id: 'a',
        status: 'APPROVED',
        fileChangeId: null,
        linkedFileChangeId: null,
        appliedAt: '2024-01-01T00:00:00.000Z',
      }),
      row({ id: 'b', status: 'PENDING' }),
    ]);
    assert.equal(batch.status, 'INCONSISTENT');
    assert.equal(batch.hasInconsistent, true);
    assert.equal(batch.hasPending, true);
  });

  it('mismatched linkedFileChangeId → INCONSISTENT', () => {
    const batch = deriveApprovalBatchState([
      row({
        id: 'a',
        status: 'APPROVED',
        fileChangeId: 'fc-a',
        linkedFileChangeId: 'fc-other',
        appliedAt: '2024-01-01T00:00:00.000Z',
      }),
    ]);
    assert.equal(batch.status, 'INCONSISTENT');
  });

  it('EXPIRED siblings do not block APPLIED when remaining required rows are applied', () => {
    // Rejection normally cancels the run; this asserts EXPIRED are excluded from requiredCount.
    const batch = deriveApprovalBatchState([
      row({ id: 'a', status: 'APPROVED', appliedAt: '2024-01-01T00:00:00.000Z' }),
      row({ id: 'b', status: 'EXPIRED' }),
    ]);
    assert.equal(batch.status, 'APPLIED');
    assert.equal(batch.requiredCount, 1);
    assert.equal(batch.hasExpired, true);
  });

  it('REJECTED + EXPIRED siblings → REJECTED', () => {
    const batch = deriveApprovalBatchState([
      row({ id: 'a', status: 'REJECTED' }),
      row({ id: 'b', status: 'EXPIRED' }),
    ]);
    assert.equal(batch.status, 'REJECTED');
    assert.equal(batch.hasExpired, true);
  });
});
