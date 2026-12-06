import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { makeFileChange, makePair, makePending } from '../agent-approvals/test-fixtures';
import { ApprovalBatchPanel } from './ApprovalBatchPanel';
import { OperatorRecoveryPanel } from './OperatorRecoveryPanel';

const idlePartial = {
  isPartialPersistenceFailure: false,
  persistedCount: 0,
  intendedCount: null,
  message: null,
} as const;

describe('OperatorRecoveryPanel rendering', () => {
  it('renders recovery section for eligible non-actionable batches', () => {
    const pending = makePending(
      [
        makePair({
          approvalId: 'ap-A',
          status: 'PENDING',
          fileChange: makeFileChange({ id: 'fc-A', path: 'src/a.ts' }),
        }),
      ],
      {
        proposalPersistence: { status: 'IN_PROGRESS', intendedCount: 2, persistedCount: 1 },
        agentRunStatus: 'FAILED',
      },
    );

    const html = renderToStaticMarkup(
      createElement(OperatorRecoveryPanel, {
        pending,
        agentRunStatus: 'FAILED',
        busy: false,
        recoveryResult: null,
        onRecover: async () => undefined,
      }),
    );

    assert.match(html, /Operator Recovery/);
    assert.match(html, /not a normal Reject action/i);
    assert.match(html, /Proposal persistence is incomplete or interrupted/i);
    assert.match(html, /Confirm operator recovery/);
    assert.match(html, /OPERATOR_RECOVERY_TOKEN/);
    assert.doesNotMatch(html, /secret-token|OPERATOR_RECOVERY_TOKEN=/);
  });

  it('does not render the recovery form for COMPLETE batches', () => {
    const pending = makePending(
      [
        makePair({
          approvalId: 'ap-A',
          status: 'PENDING',
          fileChange: makeFileChange({ id: 'fc-A', path: 'src/a.ts' }),
        }),
      ],
      {
        proposalPersistence: { status: 'COMPLETE', intendedCount: 1, persistedCount: 1 },
        agentRunStatus: 'WAITING_APPROVAL',
      },
    );

    const html = renderToStaticMarkup(
      createElement(OperatorRecoveryPanel, {
        pending,
        agentRunStatus: 'WAITING_APPROVAL',
        busy: false,
        recoveryResult: null,
        onRecover: async () => undefined,
      }),
    );

    assert.match(html, /normal approval workflow/i);
    assert.doesNotMatch(html, /Confirm operator recovery/);
  });

  it('shows recovered audit and keeps applied changes visible without Approve/Apply/Resume', () => {
    const pending = makePending(
      [
        makePair({
          approvalId: 'ap-A',
          status: 'EXPIRED',
          fileChange: makeFileChange({
            id: 'fc-A',
            path: 'src/applied.ts',
            appliedAt: '2026-01-01T00:00:00.000Z',
          }),
          reason: 'Expired by operator recovery: nest crash',
        }),
      ],
      {
        proposalPersistence: { status: 'INCOMPLETE', intendedCount: 2, persistedCount: 1 },
        agentRunStatus: 'CANCELLED',
      },
    );

    const recoveryHtml = renderToStaticMarkup(
      createElement(OperatorRecoveryPanel, {
        pending,
        agentRunStatus: 'CANCELLED',
        busy: false,
        recoveryResult: {
          executionId: 'run-1',
          workspaceId: 'ws-1',
          agentRunStatus: 'CANCELLED',
          proposalPersistence: pending.proposalPersistence,
          pendingApprovalsExpired: 1,
          expiredApprovalIds: ['ap-A'],
          hasAppliedChangesRemaining: true,
          recovery: {
            operatorId: 'ops-42',
            reason: 'nest crash',
            recoveredAt: '2026-01-02T12:00:00.000Z',
            agentRunId: 'run-1',
            proposalPersistenceStatus: 'INCOMPLETE',
            expiredApprovalIds: ['ap-A'],
            pendingApprovalsExpired: 1,
            hasAppliedChangesRemaining: true,
          },
        },
        onRecover: async () => undefined,
      }),
    );

    assert.match(recoveryHtml, /Recovered \/ cancelled/);
    assert.match(recoveryHtml, /ops-42/);
    assert.match(recoveryHtml, /nest crash/);
    assert.match(recoveryHtml, /2026-01-02T12:00:00.000Z/);
    assert.match(recoveryHtml, /Pending approvals expired: 1/);
    assert.match(recoveryHtml, /Applied changes remain/);
    assert.doesNotMatch(recoveryHtml, /Confirm operator recovery/);

    const batchHtml = renderToStaticMarkup(
      createElement(ApprovalBatchPanel, {
        pending,
        agentRunStatus: 'CANCELLED',
        partialPersistence: idlePartial,
        busyAction: null,
        actionError: null,
        onAction: async () => undefined,
      }),
    );
    assert.match(batchHtml, /src\/applied\.ts/);
    assert.match(batchHtml, /Applied 2026-01-01T00:00:00.000Z/);
    assert.doesNotMatch(batchHtml, />Approve</);
    assert.doesNotMatch(batchHtml, />Apply</);
    assert.doesNotMatch(batchHtml, />Resume agent run</);
  });

  it('keeps COMPLETE approval actions available', () => {
    const pending = makePending(
      [
        makePair({
          approvalId: 'ap-A',
          status: 'PENDING',
          fileChange: makeFileChange({ id: 'fc-A', path: 'src/a.ts' }),
        }),
      ],
      {
        proposalPersistence: { status: 'COMPLETE', intendedCount: 1, persistedCount: 1 },
      },
    );
    const html = renderToStaticMarkup(
      createElement(ApprovalBatchPanel, {
        pending,
        agentRunStatus: 'WAITING_APPROVAL',
        partialPersistence: idlePartial,
        busyAction: null,
        actionError: null,
        onAction: async () => undefined,
      }),
    );
    assert.match(html, />Approve</);
    assert.match(html, />Reject</);
    assert.match(html, /Resume agent run/);
  });

  it('hides normal approval actions for INCOMPLETE lifecycle even when WAITING_APPROVAL', () => {
    const pending = makePending(
      [
        makePair({
          approvalId: 'ap-A',
          status: 'PENDING',
          fileChange: makeFileChange({ id: 'fc-A', path: 'src/a.ts' }),
        }),
      ],
      {
        proposalPersistence: { status: 'INCOMPLETE', intendedCount: 2, persistedCount: 1 },
        agentRunStatus: 'WAITING_APPROVAL',
      },
    );
    const html = renderToStaticMarkup(
      createElement(ApprovalBatchPanel, {
        pending,
        agentRunStatus: 'WAITING_APPROVAL',
        partialPersistence: idlePartial,
        busyAction: null,
        actionError: null,
        onAction: async () => undefined,
      }),
    );
    assert.match(html, /Operator recovery is required|Normal approval is unavailable/i);
    assert.doesNotMatch(html, />Approve</);
    assert.doesNotMatch(html, />Apply</);
    assert.doesNotMatch(html, />Resume agent run</);
  });
});
