import type {
  AgentRunApprovalFileChangePair,
  AgentRunPendingApprovalResponse,
  AgentRunResult,
  ApprovalBatchState,
} from '@devpilot/shared-types';
import { deriveApprovalBatchState } from '@devpilot/shared-types';

export function makeFileChange(
  overrides: Partial<AgentRunApprovalFileChangePair['fileChange']> & {
    id: string;
    path: string;
  },
): NonNullable<AgentRunApprovalFileChangePair['fileChange']> {
  return {
    id: overrides.id,
    path: overrides.path,
    changeType: overrides.changeType ?? 'MODIFY',
    diffSummary: overrides.diffSummary ?? `MODIFY ${overrides.path}`,
    unifiedDiff:
      overrides.unifiedDiff ??
      `--- a/${overrides.path}\n+++ b/${overrides.path}\n@@ -1 +1 @@\n-old\n+new\n`,
    proposedContentBytes: overrides.proposedContentBytes ?? 12,
    appliedAt: overrides.appliedAt ?? null,
    rolledBackAt: overrides.rolledBackAt ?? null,
  };
}

export function makePair(input: {
  approvalId: string;
  status: AgentRunApprovalFileChangePair['approval']['status'];
  fileChange?: AgentRunApprovalFileChangePair['fileChange'];
  reason?: string | null;
}): AgentRunApprovalFileChangePair {
  const fileChange = input.fileChange;
  return {
    approval: {
      id: input.approvalId,
      status: input.status,
      reason: input.reason ?? null,
      decidedAt: input.status === 'PENDING' ? null : '2026-01-01T00:00:00.000Z',
      createdAt: '2026-01-01T00:00:00.000Z',
      fileChangeId: fileChange?.id ?? null,
    },
    fileChange: fileChange ?? null,
  };
}

export function batchFromPairs(
  pairs: readonly AgentRunApprovalFileChangePair[],
): ApprovalBatchState {
  return deriveApprovalBatchState(
    pairs.map((pair) => ({
      id: pair.approval.id,
      status: pair.approval.status,
      fileChangeId: pair.approval.fileChangeId,
      linkedFileChangeId: pair.fileChange?.id ?? null,
      appliedAt: pair.fileChange?.appliedAt ?? null,
      rolledBackAt: pair.fileChange?.rolledBackAt ?? null,
    })),
  );
}

export function makePending(
  pairs: AgentRunApprovalFileChangePair[],
  overrides: Partial<AgentRunPendingApprovalResponse> = {},
): AgentRunPendingApprovalResponse {
  const batch = overrides.batch ?? batchFromPairs(pairs);
  const intendedCount = pairs.length > 0 ? pairs.length : null;
  return {
    executionId: overrides.executionId ?? 'run-1',
    workspaceId: overrides.workspaceId ?? 'ws-1',
    agentRunStatus: overrides.agentRunStatus ?? 'WAITING_APPROVAL',
    approval: pairs.find((pair) => pair.approval.status === 'PENDING')?.approval ?? pairs[0]?.approval ?? null,
    fileChanges: pairs
      .map((pair) => pair.fileChange)
      .filter((item): item is NonNullable<typeof item> => item !== null),
    approvals: pairs,
    batch,
    proposalPersistence: {
      status: 'COMPLETE',
      intendedCount,
      persistedCount: pairs.length,
    },
    ...overrides,
  };
}

export function makeAgentRun(overrides: Partial<AgentRunResult> = {}): AgentRunResult {
  return {
    executionId: 'run-1',
    workspaceId: 'ws-1',
    status: 'SUCCEEDED',
    userTask: 'Add feature',
    analysis: 'Analysis text',
    implementationPlan: {
      summary: 'Plan summary',
      steps: ['Step 1'],
      filesLikelyToChange: ['src/a.ts'],
      dependencies: [],
      risks: ['Risk'],
    },
    reviewFeedback: 'Looks good',
    reviewApproved: true,
    revisionCount: 0,
    actionableTasks: [
      {
        id: 't1',
        title: 'Implement',
        description: 'Do the work',
        dependsOn: [],
        validation: 'Tests pass',
      },
    ],
    relevantCodeChunks: [],
    proposedFileChanges: [],
    proposedFileChange: null,
    steps: [
      {
        stepIndex: 0,
        type: 'analysis',
        name: 'Analyze',
        status: 'SUCCEEDED',
      },
    ],
    errors: [],
    startedAt: '2026-01-01T00:00:00.000Z',
    completedAt: '2026-01-01T00:01:00.000Z',
    proposalRecoveryAudit: null,
    ...overrides,
  };
}

export function twoFilePendingBatch(): {
  pairs: AgentRunApprovalFileChangePair[];
  pending: AgentRunPendingApprovalResponse;
} {
  const pairs = [
    makePair({
      approvalId: 'ap-A',
      status: 'PENDING',
      fileChange: makeFileChange({
        id: 'fc-A',
        path: 'src/a.ts',
        changeType: 'CREATE',
        diffSummary: 'CREATE src/a.ts (4 bytes)',
        unifiedDiff: '--- /dev/null\n+++ b/src/a.ts\n@@ -0,0 +1 @@\n+new\n',
      }),
    }),
    makePair({
      approvalId: 'ap-B',
      status: 'PENDING',
      fileChange: makeFileChange({
        id: 'fc-B',
        path: 'src/b.ts',
        changeType: 'MODIFY',
        diffSummary: 'MODIFY src/b.ts (1 → 2 bytes)',
        unifiedDiff: '--- a/src/b.ts\n+++ b/src/b.ts\n@@ -1 +1 @@\n-x\n+xy\n',
      }),
    }),
  ];
  return { pairs, pending: makePending(pairs) };
}
