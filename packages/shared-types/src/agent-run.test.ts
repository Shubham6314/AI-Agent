import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  AGENT_MAX_PROPOSED_FILES_PER_RUN,
  AGENT_MAX_PROPOSED_FILES_PER_RUN_CAP,
  firstProposedFileChange,
  isAgentRunResult,
  isAgentWorkflowResponse,
  parseAgentWorkflowResumeRequest,
  parseUniqueIdList,
  parseUpsertAgentRunActivityStepsRequest,
  resolveProposedFileChanges,
  type AgentProposedFileChangeSummary,
  type AgentWorkflowResponse,
} from './agent-run';

const summary = (
  overrides: Partial<AgentProposedFileChangeSummary> = {},
): AgentProposedFileChangeSummary => ({
  filePath: 'src/a.ts',
  changeType: 'CREATE',
  proposedContentBytes: 12,
  fileChangeId: 'fc-1',
  approvalId: 'ap-1',
  ...overrides,
});

const baseWorkflow = (
  overrides: Partial<AgentWorkflowResponse> = {},
): AgentWorkflowResponse => ({
  executionId: 'exec-1',
  workspaceId: 'ws-1',
  status: 'SUCCEEDED',
  userTask: 'Add helper',
  analysis: null,
  implementationPlan: null,
  reviewFeedback: null,
  reviewApproved: true,
  revisionCount: 0,
  actionableTasks: [],
  relevantCodeChunks: [],
  proposedFileChanges: [],
  proposedFileChange: null,
  steps: [],
  errors: [],
  ...overrides,
});

describe('multi-file proposal contracts', () => {
  it('defaults empty proposedFileChanges', () => {
    assert.deepEqual(resolveProposedFileChanges(undefined, null), []);
    assert.deepEqual(resolveProposedFileChanges([], null), []);
    assert.equal(firstProposedFileChange([]), null);

    const response = baseWorkflow();
    assert.ok(isAgentWorkflowResponse(response));
    assert.deepEqual(response.proposedFileChanges, []);
    assert.equal(response.proposedFileChange, null);
  });

  it('accepts multiple proposal summaries and derives singular compatibility', () => {
    const changes = [
      summary({ filePath: 'src/a.ts', fileChangeId: 'fc-1', approvalId: 'ap-1' }),
      summary({
        filePath: 'src/b.ts',
        changeType: 'MODIFY',
        fileChangeId: 'fc-2',
        approvalId: 'ap-2',
        proposedContentBytes: 40,
      }),
    ];
    const response = baseWorkflow({
      status: 'WAITING_APPROVAL',
      proposedFileChanges: changes,
      proposedFileChange: firstProposedFileChange(changes),
    });

    assert.ok(isAgentWorkflowResponse(response));
    assert.equal(response.proposedFileChanges.length, 2);
    assert.equal(response.proposedFileChange?.fileChangeId, 'fc-1');
    assert.deepEqual(resolveProposedFileChanges(changes, null), changes);
  });

  it('keeps singular-only workflow payloads functional for Nest consumers', () => {
    const singular = summary();
    const legacy = {
      ...baseWorkflow({ proposedFileChanges: undefined as unknown as AgentProposedFileChangeSummary[] }),
      proposedFileChange: singular,
    };
    delete (legacy as { proposedFileChanges?: unknown }).proposedFileChanges;

    assert.ok(isAgentWorkflowResponse(legacy));
    assert.deepEqual(resolveProposedFileChanges(undefined, singular), [singular]);
    assert.equal(firstProposedFileChange([singular])?.approvalId, 'ap-1');
  });

  it('accepts AgentRunResult when startedAt is present', () => {
    const result = {
      ...baseWorkflow(),
      startedAt: new Date().toISOString(),
      completedAt: null,
      proposalRecoveryAudit: null,
    };
    assert.ok(isAgentRunResult(result));
  });

  it('accepts AgentRunResult with persisted proposalRecoveryAudit', () => {
    const result = {
      ...baseWorkflow({ status: 'CANCELLED' }),
      startedAt: new Date().toISOString(),
      completedAt: '2026-01-02T00:00:00.000Z',
      proposalRecoveryAudit: {
        operatorId: 'ops-1',
        reason: 'interrupted',
        recoveredAt: '2026-01-02T00:00:00.000Z',
        agentRunId: 'exec-1',
        proposalPersistenceStatus: 'INCOMPLETE' as const,
        expiredApprovalIds: ['ap-1'],
        pendingApprovalsExpired: 1,
        hasAppliedChangesRemaining: false,
      },
    };
    assert.ok(isAgentRunResult(result));
    assert.equal(result.proposalRecoveryAudit?.operatorId, 'ops-1');
  });

  it('rejects AgentRunResult when proposalRecoveryAudit is malformed', () => {
    const result = {
      ...baseWorkflow(),
      startedAt: new Date().toISOString(),
      completedAt: null,
      proposalRecoveryAudit: { operatorId: 'ops-1' },
    };
    assert.equal(isAgentRunResult(result), false);
  });
});

describe('parseAgentWorkflowResumeRequest batch identity', () => {
  const baseBody = {
    executionId: 'exec-1',
    workspaceId: 'ws-1',
    approvalId: 'ap-1',
    action: 'continue_after_apply' as const,
    nestApiBaseUrl: 'http://127.0.0.1:3000/',
  };

  it('accepts existing singular resume payload', () => {
    const parsed = parseAgentWorkflowResumeRequest({
      ...baseBody,
      fileChangeId: 'fc-1',
      appliedAt: '2026-01-01T00:00:00.000Z',
    });
    assert.deepEqual(parsed, {
      executionId: 'exec-1',
      workspaceId: 'ws-1',
      approvalId: 'ap-1',
      fileChangeId: 'fc-1',
      appliedAt: '2026-01-01T00:00:00.000Z',
      action: 'continue_after_apply',
      nestApiBaseUrl: 'http://127.0.0.1:3000',
    });
  });

  it('accepts resume payload with multiple approval IDs', () => {
    const parsed = parseAgentWorkflowResumeRequest({
      ...baseBody,
      approvalIds: ['ap-1', 'ap-2'],
    });
    assert.deepEqual(parsed.approvalIds, ['ap-1', 'ap-2']);
    assert.equal(parsed.approvalId, 'ap-1');
  });

  it('accepts resume payload with multiple FileChange IDs', () => {
    const parsed = parseAgentWorkflowResumeRequest({
      ...baseBody,
      fileChangeId: 'fc-1',
      fileChangeIds: ['fc-1', 'fc-2'],
    });
    assert.deepEqual(parsed.fileChangeIds, ['fc-1', 'fc-2']);
    assert.equal(parsed.fileChangeId, 'fc-1');
  });

  it('rejects duplicate IDs', () => {
    assert.throws(
      () =>
        parseAgentWorkflowResumeRequest({
          ...baseBody,
          approvalIds: ['ap-1', 'ap-1'],
        }),
      /duplicate/i,
    );
    assert.throws(
      () =>
        parseAgentWorkflowResumeRequest({
          ...baseBody,
          fileChangeIds: ['fc-1', 'fc-1'],
        }),
      /duplicate/i,
    );
  });

  it('rejects invalid or empty IDs', () => {
    assert.throws(
      () =>
        parseAgentWorkflowResumeRequest({
          ...baseBody,
          approvalIds: [],
        }),
      /empty/i,
    );
    assert.throws(
      () =>
        parseAgentWorkflowResumeRequest({
          ...baseBody,
          approvalIds: ['ap-1', '  '],
        }),
      /non-empty/i,
    );
    assert.throws(
      () =>
        parseAgentWorkflowResumeRequest({
          ...baseBody,
          fileChangeIds: [123],
        }),
      /non-empty/i,
    );
    assert.throws(
      () => parseUniqueIdList('approvalIds', 'ap-1'),
      /array/i,
    );
  });
});

describe('AGENT_MAX_PROPOSED_FILES_PER_RUN constants', () => {
  it('exposes default 5 and a safe upper bound', () => {
    assert.equal(AGENT_MAX_PROPOSED_FILES_PER_RUN, 5);
    assert.equal(AGENT_MAX_PROPOSED_FILES_PER_RUN_CAP, 20);
    assert.ok(AGENT_MAX_PROPOSED_FILES_PER_RUN_CAP >= AGENT_MAX_PROPOSED_FILES_PER_RUN);
  });
});

describe('parseUpsertAgentRunActivityStepsRequest', () => {
  it('accepts PENDING and RUNNING live step statuses', () => {
    const parsed = parseUpsertAgentRunActivityStepsRequest({
      steps: [
        {
          stepIndex: 0,
          type: 'supervisor',
          name: 'Supervisor',
          status: 'RUNNING',
        },
        {
          stepIndex: 1,
          type: 'analysis',
          name: 'Codebase Analysis',
          status: 'PENDING',
        },
      ],
    });
    assert.equal(parsed.steps.length, 2);
    assert.equal(parsed.steps[0]?.status, 'RUNNING');
    assert.equal(parsed.steps[1]?.status, 'PENDING');
  });

  it('rejects empty steps', () => {
    assert.throws(() => parseUpsertAgentRunActivityStepsRequest({ steps: [] }), /not be empty/i);
  });
});
