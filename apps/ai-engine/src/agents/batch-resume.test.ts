import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { AgentProposedFileChangeSummary } from '@devpilot/shared-types';
import {
  sameIdSet,
  validateHumanApprovalResumeBatch,
  type HumanApprovalResumePayload,
} from './nodes';
import type { AgentGraphState } from './state';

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

function stateWithProposals(
  proposals: AgentProposedFileChangeSummary[],
): AgentGraphState {
  return {
    executionId: 'exec-1',
    workspaceId: 'ws-1',
    userTask: 'task',
    nestApiBaseUrl: 'http://127.0.0.1:3000',
    maxRevisions: 2,
    relevantCodeChunks: [],
    analysis: null,
    implementationPlan: null,
    reviewFeedback: null,
    reviewApproved: true,
    revisionCount: 0,
    actionableTasks: [],
    proposedFileChanges: proposals,
    proposedFileChange: proposals[0] ?? null,
    humanApplyConfirmed: false,
    resumedApprovalId: null,
    resumedApprovalIds: [],
    resumedFileChangeIds: [],
    executionStatus: 'WAITING_APPROVAL',
    errors: [],
    steps: [],
    supervisorNotes: null,
  } as AgentGraphState;
}

describe('sameIdSet', () => {
  it('compares ID collections as unordered sets', () => {
    assert.equal(sameIdSet(['a', 'b'], ['b', 'a']), true);
    assert.equal(sameIdSet(['a'], ['a']), true);
    assert.equal(sameIdSet(['a', 'b'], ['a']), false);
    assert.equal(sameIdSet(['a', 'b'], ['a', 'c']), false);
    assert.equal(sameIdSet(['a', 'a'], ['a', 'a']), false);
  });
});

describe('validateHumanApprovalResumeBatch', () => {
  const batch = [
    summary({ filePath: 'src/a.ts', fileChangeId: 'fc-1', approvalId: 'ap-1' }),
    summary({
      filePath: 'src/b.ts',
      changeType: 'MODIFY',
      fileChangeId: 'fc-2',
      approvalId: 'ap-2',
      proposedContentBytes: 40,
    }),
  ];

  it('accepts matching ID sets regardless of order', () => {
    const resume: HumanApprovalResumePayload = {
      action: 'continue_after_apply',
      approvalId: 'ap-2',
      approvalIds: ['ap-2', 'ap-1'],
      fileChangeIds: ['fc-2', 'fc-1'],
    };
    const result = validateHumanApprovalResumeBatch(stateWithProposals(batch), resume);
    assert.equal(result.ok, true);
    if (result.ok) {
      assert.deepEqual(result.resumedApprovalIds, ['ap-2', 'ap-1']);
      assert.deepEqual(result.resumedFileChangeIds, ['fc-2', 'fc-1']);
    }
  });

  it('rejects missing, extra, duplicate, or mismatched resume IDs', () => {
    const state = stateWithProposals(batch);

    const missing = validateHumanApprovalResumeBatch(state, {
      action: 'continue_after_apply',
      approvalId: 'ap-1',
      approvalIds: ['ap-1'],
      fileChangeIds: ['fc-1', 'fc-2'],
    });
    assert.equal(missing.ok, false);

    const extra = validateHumanApprovalResumeBatch(state, {
      action: 'continue_after_apply',
      approvalId: 'ap-1',
      approvalIds: ['ap-1', 'ap-2', 'ap-3'],
      fileChangeIds: ['fc-1', 'fc-2'],
    });
    assert.equal(extra.ok, false);

    const duplicate = validateHumanApprovalResumeBatch(state, {
      action: 'continue_after_apply',
      approvalId: 'ap-1',
      approvalIds: ['ap-1', 'ap-1'],
      fileChangeIds: ['fc-1', 'fc-2'],
    });
    assert.equal(duplicate.ok, false);
    if (!duplicate.ok) {
      assert.match(duplicate.message, /duplicate/i);
    }

    const mismatched = validateHumanApprovalResumeBatch(state, {
      action: 'continue_after_apply',
      approvalId: 'ap-1',
      approvalIds: ['ap-1', 'ap-2'],
      fileChangeIds: ['fc-1', 'fc-9'],
    });
    assert.equal(mismatched.ok, false);
  });

  it('rejects incomplete multi-file batch resume', () => {
    const result = validateHumanApprovalResumeBatch(stateWithProposals(batch), {
      action: 'continue_after_apply',
      approvalId: 'ap-1',
      approvalIds: ['ap-1', 'ap-2'],
    });
    assert.equal(result.ok, false);
    if (!result.ok) {
      assert.match(result.message, /incomplete batch/i);
    }
  });

  it('preserves singular approvalId-only resume for a single-file batch', () => {
    const result = validateHumanApprovalResumeBatch(stateWithProposals([batch[0]!]), {
      action: 'continue_after_apply',
      approvalId: 'ap-1',
    });
    assert.equal(result.ok, true);
    if (result.ok) {
      assert.deepEqual(result.resumedApprovalIds, ['ap-1']);
      assert.deepEqual(result.resumedFileChangeIds, ['fc-1']);
    }
  });

  it('fails safely when the checkpoint has no proposals', () => {
    const result = validateHumanApprovalResumeBatch(stateWithProposals([]), {
      action: 'continue_after_apply',
      approvalId: 'ap-1',
    });
    assert.equal(result.ok, false);
    if (!result.ok) {
      assert.match(result.message, /missing proposed file changes/i);
    }
  });
});
