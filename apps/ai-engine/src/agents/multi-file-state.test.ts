import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { StateGraph, START, END, MemorySaver } from '@langchain/langgraph';
import type { AgentProposedFileChangeSummary } from '@devpilot/shared-types';
import { AgentStateAnnotation, type AgentGraphState } from './state';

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

function compileProbeGraph() {
  return new StateGraph(AgentStateAnnotation)
    .addNode('seed', async (): Promise<Partial<AgentGraphState>> => ({}))
    .addEdge(START, 'seed')
    .addEdge('seed', END)
    .compile({ checkpointer: new MemorySaver() });
}

describe('LangGraph multi-file state channels', () => {
  it('defaults proposedFileChanges and resume ID arrays to empty', async () => {
    const graph = compileProbeGraph();
    const state = await graph.invoke(
      {
        executionId: 'exec-defaults',
        workspaceId: 'ws-1',
        userTask: 'probe',
        nestApiBaseUrl: 'http://127.0.0.1:3000',
        maxRevisions: 2,
      },
      { configurable: { thread_id: 'defaults' } },
    );

    assert.deepEqual(state.proposedFileChanges, []);
    assert.equal(state.proposedFileChange, null);
    assert.equal(state.humanApplyConfirmed, false);
    assert.equal(state.resumedApprovalId, null);
    assert.deepEqual(state.resumedApprovalIds, []);
    assert.deepEqual(state.resumedFileChangeIds, []);
  });

  it('stores multiple proposal summaries via overwrite reducer', async () => {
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

    const graph = new StateGraph(AgentStateAnnotation)
      .addNode(
        'write',
        async (): Promise<Partial<AgentGraphState>> => ({
          proposedFileChanges: changes,
          proposedFileChange: changes[0],
        }),
      )
      .addEdge(START, 'write')
      .addEdge('write', END)
      .compile({ checkpointer: new MemorySaver() });

    const state = await graph.invoke(
      {
        executionId: 'exec-multi',
        workspaceId: 'ws-1',
        userTask: 'probe',
        nestApiBaseUrl: 'http://127.0.0.1:3000',
        maxRevisions: 2,
        proposedFileChanges: [summary({ fileChangeId: 'fc-old' })],
      },
      { configurable: { thread_id: 'multi' } },
    );

    assert.deepEqual(state.proposedFileChanges, changes);
    assert.equal(state.proposedFileChange?.fileChangeId, 'fc-1');
  });

  it('stores multiple resumed approval and FileChange IDs', async () => {
    const graph = new StateGraph(AgentStateAnnotation)
      .addNode(
        'resume',
        async (): Promise<Partial<AgentGraphState>> => ({
          humanApplyConfirmed: true,
          resumedApprovalId: 'ap-1',
          resumedApprovalIds: ['ap-1', 'ap-2'],
          resumedFileChangeIds: ['fc-1', 'fc-2'],
        }),
      )
      .addEdge(START, 'resume')
      .addEdge('resume', END)
      .compile({ checkpointer: new MemorySaver() });

    const state = await graph.invoke(
      {
        executionId: 'exec-resume-ids',
        workspaceId: 'ws-1',
        userTask: 'probe',
        nestApiBaseUrl: 'http://127.0.0.1:3000',
        maxRevisions: 2,
      },
      { configurable: { thread_id: 'resume-ids' } },
    );

    assert.equal(state.humanApplyConfirmed, true);
    assert.equal(state.resumedApprovalId, 'ap-1');
    assert.deepEqual(state.resumedApprovalIds, ['ap-1', 'ap-2']);
    assert.deepEqual(state.resumedFileChangeIds, ['fc-1', 'fc-2']);
  });
});
