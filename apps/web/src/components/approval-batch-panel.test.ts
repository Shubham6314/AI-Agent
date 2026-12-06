import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { AgentRunResult } from '@devpilot/shared-types';
import { ApprovalBatchPanel } from './ApprovalBatchPanel';
import { FileDiffViewer } from './FileDiffViewer';
import { AgentRunResultView, AgentTasksPanel } from './AgentTasksPanel';
import {
  makeAgentRun,
  makeFileChange,
  makePair,
  makePending,
  twoFilePendingBatch,
} from '../agent-approvals/test-fixtures';

const idlePartial = {
  isPartialPersistenceFailure: false,
  persistedCount: 0,
  intendedCount: null,
  message: null,
} as const;

describe('ApprovalBatchPanel rendering', () => {
  it('renders multiple approval items with paths and types', () => {
    const { pending } = twoFilePendingBatch();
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

    assert.match(html, /src\/a\.ts/);
    assert.match(html, /src\/b\.ts/);
    assert.match(html, /CREATE/);
    assert.match(html, /MODIFY/);
    assert.match(html, /Batch status/);
    assert.match(html, /Required files: 2/);
    assert.match(html, /Approve/);
    assert.match(html, /Reject/);
  });

  it('displays the selected file diff summary and unified diff as text', () => {
    const pair = makePair({
      approvalId: 'ap-1',
      status: 'PENDING',
      fileChange: makeFileChange({
        id: 'fc-1',
        path: 'src/selected.ts',
        diffSummary: 'CREATE src/selected.ts (3 bytes)',
        unifiedDiff: '--- /dev/null\n+++ b/src/selected.ts\n@@ -0,0 +1 @@\n+hi\n',
      }),
    });
    const html = renderToStaticMarkup(createElement(FileDiffViewer, { pair }));
    assert.match(html, /src\/selected\.ts/);
    assert.match(html, /CREATE src\/selected\.ts \(3 bytes\)/);
    assert.match(html, /\+hi/);
    assert.doesNotMatch(html, /<script/i);
  });

  it('handles missing diffs gracefully', () => {
    const pair = makePair({
      approvalId: 'ap-1',
      status: 'PENDING',
      fileChange: makeFileChange({
        id: 'fc-1',
        path: 'empty.ts',
        diffSummary: '',
        unifiedDiff: '',
      }),
    });
    const html = renderToStaticMarkup(createElement(FileDiffViewer, { pair }));
    assert.match(html, /No diff summary available/);
    assert.match(html, /No unified diff is available/);
  });

  it('renders a WAITING_APPROVAL pending payload with unified diff (live-shaped)', () => {
    const pair = makePair({
      approvalId: 'cmwd5cz4g000tx5twude0uwuq',
      status: 'PENDING',
      fileChange: makeFileChange({
        id: 'cmwd5cz4d000rx5tw552865h2',
        path: 'src/overview/overview.controller.ts',
        changeType: 'MODIFY',
        diffSummary: 'MODIFY src/overview/overview.controller.ts (325 → 196 bytes)',
        unifiedDiff:
          "--- a/src/overview/overview.controller.ts\n+++ b/src/overview/overview.controller.ts\n@@ -1,12 +1,3 @@\n-import { Controller, Get } from '@nestjs/common';\n+add @Get('ping')\n",
        proposedContentBytes: 196,
      }),
    });
    const pending = makePending([pair], {
      executionId: 'cmwd5bxue0003x5twa5awknoe',
      workspaceId: 'cmw0pfbi40003x5iwg79o3o0b',
    });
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

    assert.match(html, /File change approvals/);
    assert.match(html, /src\/overview\/overview\.controller\.ts/);
    assert.match(html, /Waiting for your approval|Approve/i);
    assert.match(html, /Unified diff|add @Get\('ping'\)/);
  });

  it('renders a recovery message when batch metadata is missing instead of crashing', () => {
    const pair = makePair({
      approvalId: 'ap-1',
      status: 'PENDING',
      fileChange: makeFileChange({ id: 'fc-1', path: 'src/a.ts' }),
    });
    const pending = makePending([pair]);
    const broken = {
      ...pending,
      batch: undefined,
      proposalPersistence: undefined,
    } as unknown as typeof pending;

    const html = renderToStaticMarkup(
      createElement(ApprovalBatchPanel, {
        pending: broken,
        agentRunStatus: 'WAITING_APPROVAL',
        partialPersistence: idlePartial,
        busyAction: null,
        actionError: null,
        onAction: async () => undefined,
      }),
    );

    assert.match(html, /missing batch or proposalPersistence/i);
  });

  it('shows Apply for approved files and keeps Resume disabled until fully applied', () => {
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
    const pending = makePending(pairs);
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

    assert.match(html, /Apply/);
    assert.match(html, /Rollback/);
    assert.match(html, /disabled/);
    assert.match(html, /Resume stays disabled/);
  });

  it('enables Resume when every required file is applied', () => {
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
    const pending = makePending(pairs);
    assert.equal(pending.batch.status, 'APPLIED');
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

    assert.match(html, /Resume agent run/);
    assert.match(html, /All required files are applied/);
    assert.doesNotMatch(html, /Resume stays disabled/);
  });

  it('shows rejected/expired batch without interactive resume readiness', () => {
    const pairs = [
      makePair({
        approvalId: 'ap-A',
        status: 'REJECTED',
        fileChange: makeFileChange({ id: 'fc-A', path: 'a.ts' }),
        reason: 'nope',
      }),
      makePair({
        approvalId: 'ap-B',
        status: 'EXPIRED',
        fileChange: makeFileChange({ id: 'fc-B', path: 'b.ts' }),
        reason: 'Expired because a sibling approval was rejected',
      }),
    ];
    const pending = makePending(pairs, { agentRunStatus: 'CANCELLED' });
    const html = renderToStaticMarkup(
      createElement(ApprovalBatchPanel, {
        pending,
        agentRunStatus: 'CANCELLED',
        partialPersistence: idlePartial,
        busyAction: null,
        actionError: null,
        onAction: async () => undefined,
      }),
    );

    assert.match(html, /REJECTED/);
    assert.match(html, /EXPIRED/);
    assert.match(html, /expire/i);
    assert.doesNotMatch(html, />Approve</);
    assert.doesNotMatch(html, />Apply</);
  });

  it('shows API action errors and loading disabled state', () => {
    const { pending } = twoFilePendingBatch();
    const html = renderToStaticMarkup(
      createElement(ApprovalBatchPanel, {
        pending,
        agentRunStatus: 'WAITING_APPROVAL',
        partialPersistence: idlePartial,
        busyAction: 'approve:ap-A',
        actionError: 'Request failed (409)',
        onAction: async () => undefined,
      }),
    );
    assert.match(html, /Approving…/);
    assert.match(html, /Request failed \(409\)/);
    assert.match(html, /disabled/);
    assert.match(html, /Approve|Approving/);
  });

  it('shows empty batch messaging', () => {
    const pending = makePending([]);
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
    assert.match(html, /No approval items are available/);
  });
});

describe('AgentTasksPanel regression rendering', () => {
  it('renders agent task chrome without the old no-files milestone message', () => {
    const html = renderToStaticMarkup(createElement(AgentTasksPanel));
    assert.match(html, /Agent Tasks/);
    assert.doesNotMatch(html, /No files are modified in this milestone/);
    assert.match(html, /approve, apply, then resume explicitly/i);
    assert.match(html, /Register a workspace first|Start agent workflow/);
  });

  it('renders WAITING_APPROVAL + pending approvals inside the result view without blanking', () => {
    const pair = makePair({
      approvalId: 'cmwd5cz4g000tx5twude0uwuq',
      status: 'PENDING',
      fileChange: makeFileChange({
        id: 'cmwd5cz4d000rx5tw552865h2',
        path: 'src/overview/overview.controller.ts',
        changeType: 'MODIFY',
        diffSummary: 'MODIFY src/overview/overview.controller.ts (325 → 196 bytes)',
        unifiedDiff:
          "--- a/src/overview/overview.controller.ts\n+++ b/src/overview/overview.controller.ts\n@@ -1,12 +1,3 @@\n-import { Controller, Get } from '@nestjs/common';\n+add @Get('ping')\n",
        proposedContentBytes: 196,
      }),
    });
    const pending = makePending([pair], {
      executionId: 'cmwd5bxue0003x5twa5awknoe',
      workspaceId: 'cmw0pfbi40003x5iwg79o3o0b',
    });
    const result = makeAgentRun({
      executionId: 'cmwd5bxue0003x5twa5awknoe',
      workspaceId: 'cmw0pfbi40003x5iwg79o3o0b',
      status: 'WAITING_APPROVAL',
      completedAt: null,
      reviewApproved: true,
      proposedFileChanges: [
        {
          filePath: 'src/overview/overview.controller.ts',
          changeType: 'MODIFY',
          proposedContentBytes: 196,
          fileChangeId: 'cmwd5cz4d000rx5tw552865h2',
          approvalId: 'cmwd5cz4g000tx5twude0uwuq',
        },
      ],
      proposedFileChange: {
        filePath: 'src/overview/overview.controller.ts',
        changeType: 'MODIFY',
        proposedContentBytes: 196,
        fileChangeId: 'cmwd5cz4d000rx5tw552865h2',
        approvalId: 'cmwd5cz4g000tx5twude0uwuq',
      },
      steps: [
        {
          stepIndex: 5,
          type: 'file_propose',
          name: 'File Change Proposal',
          status: 'SUCCEEDED',
          output: {},
          error: null,
          startedAt: null,
          completedAt: null,
        },
        {
          stepIndex: 6,
          type: 'awaiting_human',
          name: 'Waiting for Human Approval',
          status: 'SUCCEEDED',
          output: { awaitingHumanApproval: true },
          error: null,
          startedAt: null,
          completedAt: null,
        },
      ],
    });

    const html = renderToStaticMarkup(
      createElement(AgentRunResultView, {
        result,
        pending,
        pendingLoading: false,
        pendingError: null,
        busyAction: null,
        actionError: null,
        recoveryResult: null,
        onRefreshPending: () => undefined,
        onApprovalAction: async () => undefined,
        onOperatorRecover: async () => undefined,
      }),
    );

    assert.match(html, /Waiting for your approval/);
    assert.match(html, /File change approvals/);
    assert.match(html, /src\/overview\/overview\.controller\.ts/);
    assert.match(html, /Unified diff|add @Get\('ping'\)/);
    assert.match(html, /Approve/);
  });
});

describe('agent run result regression fixtures', () => {
  it('keeps plan/task/step fields available alongside proposedFileChanges', () => {
    const result: AgentRunResult = makeAgentRun({
      status: 'WAITING_APPROVAL',
      completedAt: null,
      proposedFileChanges: [
        {
          filePath: 'src/a.ts',
          changeType: 'CREATE',
          proposedContentBytes: 4,
          fileChangeId: 'fc-A',
          approvalId: 'ap-A',
        },
        {
          filePath: 'src/b.ts',
          changeType: 'MODIFY',
          proposedContentBytes: 8,
          fileChangeId: 'fc-B',
          approvalId: 'ap-B',
        },
      ],
    });

    assert.equal(result.proposedFileChanges.length, 2);
    assert.equal(result.implementationPlan?.summary, 'Plan summary');
    assert.equal(result.actionableTasks[0]?.id, 't1');
    assert.equal(result.steps[0]?.name, 'Analyze');
    assert.equal(result.analysis, 'Analysis text');
  });
});
