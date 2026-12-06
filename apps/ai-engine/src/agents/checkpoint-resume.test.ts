import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { isInterrupted, MemorySaver } from '@langchain/langgraph';
import type { TextGenerationInput, TextGenerationProvider } from '../providers/types';
import { loadAiEngineEnv } from '../config/env';
import { createMemoryCheckpointer, threadConfig } from './checkpointer';
import { buildAgentPlanningGraph, createAgentDeps } from './graph';
import type { NestFileProposeClient } from './nest-file-propose';
import type { NestSearchClient } from './nest-search';
import { resumeAgentWorkflow, runAgentWorkflow } from './run';

type LlmTurn = string | Error;

function mockLlm(responses: LlmTurn[]): TextGenerationProvider & {
  prompts: string[];
  callCount: () => number;
} {
  let index = 0;
  const prompts: string[] = [];
  return {
    name: 'groq',
    prompts,
    callCount: () => index,
    async generateText(input: TextGenerationInput) {
      prompts.push(input.message);
      const turn = responses[Math.min(index, responses.length - 1)] ?? '{}';
      index += 1;
      if (turn instanceof Error) throw turn;
      return { provider: 'groq', model: 'test-model', text: turn, usage: {} };
    },
  };
}

function mockSearch(): NestSearchClient {
  return {
    async search() {
      return [
        {
          filePath: 'src/a.ts',
          language: 'TypeScript',
          startLine: 1,
          endLine: 2,
          excerpt: 'export const a = 1;',
          similarity: 0.9,
        },
      ];
    },
  };
}

function mockPropose(): NestFileProposeClient {
  return {
    async propose(_base, _ws, _exec, draft, _batch) {
      return {
        filePath: draft.filePath,
        changeType: draft.changeType,
        proposedContentBytes: Buffer.byteLength(draft.proposedContent, 'utf8'),
        fileChangeId: 'fc-1',
        approvalId: 'ap-1',
      };
    },
  };
}

function proposalTurns(shouldPropose: boolean): string[] {
  const turns = [
    JSON.stringify({ notes: 'ok', route: [] }),
    JSON.stringify({
      analysis: 'enough context',
      relevantFiles: ['src/a.ts'],
      insufficientContext: false,
    }),
    JSON.stringify({
      summary: 'Add helper',
      steps: ['create file'],
      filesLikelyToChange: ['src/helper.ts'],
      dependencies: [],
      risks: [],
    }),
    JSON.stringify({ approved: true, feedback: 'ok', blockingIssues: [] }),
    JSON.stringify({
      tasks: [
        {
          id: 't1',
          title: 'Add helper',
          description: 'Create helper',
          dependsOn: [],
          validation: 'unit test',
        },
      ],
    }),
  ];

  if (!shouldPropose) {
    turns.push(
      JSON.stringify({
        shouldPropose: false,
        rationale: 'plan only',
        files: [],
      }),
    );
    return turns;
  }

  turns.push(
    JSON.stringify({
      shouldPropose: true,
      files: [
        {
          filePath: 'src/helper.ts',
          changeType: 'CREATE',
          rationale: 'new helper',
        },
      ],
    }),
    JSON.stringify({
      proposedContent: 'export const helper = () => 1;\n',
    }),
  );
  return turns;
}

function multiFileProposalTurns(): string[] {
  return [
    ...proposalTurns(false).slice(0, 5),
    JSON.stringify({
      shouldPropose: true,
      files: [
        { filePath: 'src/helper.ts', changeType: 'CREATE', rationale: 'helper' },
        { filePath: 'src/helper.test.ts', changeType: 'CREATE', rationale: 'test' },
      ],
    }),
    JSON.stringify({ proposedContent: 'export const helper = () => 1;\n' }),
    JSON.stringify({ proposedContent: 'import { helper } from "./helper";\n' }),
  ];
}

function mockMultiPropose(): NestFileProposeClient {
  let index = 0;
  return {
    async propose(_base, _ws, _exec, draft, _batch) {
      index += 1;
      return {
        filePath: draft.filePath,
        changeType: draft.changeType,
        proposedContentBytes: Buffer.byteLength(draft.proposedContent, 'utf8'),
        fileChangeId: `fc-${index}`,
        approvalId: `ap-${index}`,
      };
    },
  };
}

function testEnv() {
  return loadAiEngineEnv({
    LLM_PROVIDER: 'groq',
    GROQ_API_KEY: '',
    GEMINI_API_KEY: '',
    NEST_API_BASE_URL: 'http://127.0.0.1:3000',
  });
}

describe('Milestone 7.1.1 durable LangGraph checkpoint pause/resume', () => {
  it('creates a durable checkpoint for the executionId thread', async () => {
    const checkpointer = createMemoryCheckpointer();
    const llm = mockLlm(proposalTurns(true));
    const result = await runAgentWorkflow({
      env: testEnv(),
      request: {
        executionId: 'exec-checkpoint-1',
        workspaceId: 'ws-1',
        task: 'Add helper',
        nestApiBaseUrl: 'http://127.0.0.1:3000',
      },
      llm,
      search: mockSearch(),
      propose: mockPropose(),
      checkpointer,
    });

    assert.equal(result.status, 'WAITING_APPROVAL');
    const tuple = await checkpointer.getTuple(threadConfig('exec-checkpoint-1'));
    assert.ok(tuple, 'expected a checkpoint tuple for executionId');
    assert.equal(tuple.config.configurable?.thread_id, 'exec-checkpoint-1');
  });

  it('pauses at the human approval boundary without final success', async () => {
    const checkpointer = new MemorySaver();
    const llm = mockLlm(proposalTurns(true));
    const result = await runAgentWorkflow({
      env: testEnv(),
      request: {
        executionId: 'exec-pause-1',
        workspaceId: 'ws-1',
        task: 'Add helper',
        nestApiBaseUrl: 'http://127.0.0.1:3000',
      },
      llm,
      search: mockSearch(),
      propose: mockPropose(),
      checkpointer,
    });

    assert.equal(result.status, 'WAITING_APPROVAL');
    assert.ok(result.proposedFileChange);
    assert.equal(result.proposedFileChange?.approvalId, 'ap-1');
    assert.deepEqual(result.proposedFileChanges, [result.proposedFileChange]);
    assert.ok(result.steps.some((step) => step.type === 'awaiting_human'));
    assert.equal(
      result.steps.some((step) => step.type === 'final'),
      false,
    );
    assert.equal(
      result.steps.some((step) => step.type === 'post_approval'),
      false,
    );
  });

  it('resumes the SAME execution without re-running supervisor/analysis/planning', async () => {
    const checkpointer = new MemorySaver();
    const llm = mockLlm(proposalTurns(true));
    const paused = await runAgentWorkflow({
      env: testEnv(),
      request: {
        executionId: 'exec-resume-same',
        workspaceId: 'ws-1',
        task: 'Add helper',
        nestApiBaseUrl: 'http://127.0.0.1:3000',
      },
      llm,
      search: mockSearch(),
      propose: mockPropose(),
      checkpointer,
    });
    assert.equal(paused.status, 'WAITING_APPROVAL');
    const callsAfterPause = llm.callCount();

    const resumed = await resumeAgentWorkflow({
      env: testEnv(),
      request: {
        executionId: 'exec-resume-same',
        workspaceId: 'ws-1',
        approvalId: 'ap-1',
        fileChangeId: 'fc-1',
        appliedAt: '2024-01-02T00:00:00.000Z',
        action: 'continue_after_apply',
        nestApiBaseUrl: 'http://127.0.0.1:3000',
      },
      llm,
      search: mockSearch(),
      propose: mockPropose(),
      checkpointer,
    });

    assert.equal(resumed.status, 'SUCCEEDED');
    assert.equal(llm.callCount(), callsAfterPause, 'resume must not call the LLM again');
    assert.ok(resumed.steps.some((step) => step.type === 'post_approval'));
    assert.ok(resumed.steps.some((step) => step.type === 'final'));
    assert.equal(
      resumed.steps.filter((step) => step.type === 'supervisor').length,
      1,
    );
    assert.equal(
      resumed.steps.filter((step) => step.type === 'analysis').length,
      1,
    );
    assert.equal(
      resumed.steps.filter((step) => step.type === 'planning').length,
      1,
    );
  });

  it('rejects resume when the checkpointed execution is already terminal', async () => {
    const checkpointer = new MemorySaver();
    const llm = mockLlm(proposalTurns(false));
    const done = await runAgentWorkflow({
      env: testEnv(),
      request: {
        executionId: 'exec-already-done',
        workspaceId: 'ws-1',
        task: 'Plan only',
        nestApiBaseUrl: 'http://127.0.0.1:3000',
      },
      llm,
      search: mockSearch(),
      propose: mockPropose(),
      checkpointer,
    });
    assert.equal(done.status, 'SUCCEEDED');

    await assert.rejects(
      () =>
        resumeAgentWorkflow({
          env: testEnv(),
          request: {
            executionId: 'exec-already-done',
            workspaceId: 'ws-1',
            approvalId: 'ap-1',
            action: 'continue_after_apply',
            nestApiBaseUrl: 'http://127.0.0.1:3000',
          },
          llm,
          search: mockSearch(),
          propose: mockPropose(),
          checkpointer,
        }),
      /Cannot resume agent run in status SUCCEEDED/,
    );
  });

  it('loads a checkpoint from a separate graph invocation context', async () => {
    const shared = new MemorySaver();
    const llm = mockLlm(proposalTurns(true));

    const graphA = buildAgentPlanningGraph(
      createAgentDeps(llm, mockSearch(), mockPropose()),
      { checkpointer: shared },
    );
    const paused = await graphA.invoke(
      {
        executionId: 'exec-separate-ctx',
        workspaceId: 'ws-1',
        userTask: 'Add helper',
        nestApiBaseUrl: 'http://127.0.0.1:3000',
        maxRevisions: 2,
        relevantCodeChunks: [],
        analysis: null,
        implementationPlan: null,
        reviewFeedback: null,
        reviewApproved: false,
        revisionCount: 0,
        actionableTasks: [],
        proposedFileChanges: [],
        proposedFileChange: null,
        humanApplyConfirmed: false,
        resumedApprovalId: null,
        resumedApprovalIds: [],
        resumedFileChangeIds: [],
        executionStatus: 'PENDING',
        errors: [],
        steps: [],
        supervisorNotes: null,
      },
      threadConfig('exec-separate-ctx'),
    );
    assert.equal(isInterrupted(paused), true);
    assert.equal(paused.executionStatus, 'WAITING_APPROVAL');

    // Separate compiled graph instance + same durable checkpointer (new request context).
    const graphB = buildAgentPlanningGraph(
      createAgentDeps(llm, mockSearch(), mockPropose()),
      { checkpointer: shared },
    );
    const loaded = await graphB.getState(threadConfig('exec-separate-ctx'));
    assert.ok(loaded.values);
    assert.equal((loaded.values as { executionId?: string }).executionId, 'exec-separate-ctx');
    assert.equal(
      (loaded.values as { executionStatus?: string }).executionStatus,
      'WAITING_APPROVAL',
    );

    const { Command } = await import('@langchain/langgraph');
    const resumed = await graphB.invoke(
      new Command({
        resume: {
          action: 'continue_after_apply',
          approvalId: 'ap-1',
          fileChangeId: 'fc-1',
          appliedAt: '2024-01-02T00:00:00.000Z',
        },
      }),
      threadConfig('exec-separate-ctx'),
    );
    assert.equal(isInterrupted(resumed), false);
    assert.equal(resumed.executionStatus, 'SUCCEEDED');
  });
});

describe('Nest-facing resume guards (AI engine)', () => {
  it('does not invent a resume path for missing checkpoints', async () => {
    await assert.rejects(
      () =>
        resumeAgentWorkflow({
          env: testEnv(),
          request: {
            executionId: 'missing-exec',
            workspaceId: 'ws-1',
            approvalId: 'ap-1',
            action: 'continue_after_apply',
            nestApiBaseUrl: 'http://127.0.0.1:3000',
          },
          llm: mockLlm([]),
          search: mockSearch(),
          propose: mockPropose(),
          checkpointer: new MemorySaver(),
        }),
      (error: unknown) =>
        error instanceof Error &&
        /No LangGraph checkpoint found/.test(error.message) &&
        /recoverable/i.test(error.message) &&
        /will not be created/i.test(error.message),
    );
  });

  it('rejects double resume against a terminal checkpoint without re-executing', async () => {
    const checkpointer = createMemoryCheckpointer();
    const llm = mockLlm(proposalTurns(true));

    const paused = await runAgentWorkflow({
      env: testEnv(),
      request: {
        executionId: 'exec-double-resume',
        workspaceId: 'ws-1',
        task: 'Add helper',
        nestApiBaseUrl: 'http://127.0.0.1:3000',
      },
      llm,
      search: mockSearch(),
      propose: mockPropose(),
      checkpointer,
    });
    assert.equal(paused.status, 'WAITING_APPROVAL');
    const callsAfterPause = llm.callCount();

    const first = await resumeAgentWorkflow({
      env: testEnv(),
      request: {
        executionId: 'exec-double-resume',
        workspaceId: 'ws-1',
        approvalId: 'ap-1',
        fileChangeId: 'fc-1',
        appliedAt: '2024-01-02T00:00:00.000Z',
        action: 'continue_after_apply',
        nestApiBaseUrl: 'http://127.0.0.1:3000',
      },
      llm,
      search: mockSearch(),
      propose: mockPropose(),
      checkpointer,
    });
    assert.equal(first.status, 'SUCCEEDED');
    assert.equal(llm.callCount(), callsAfterPause);

    await assert.rejects(
      () =>
        resumeAgentWorkflow({
          env: testEnv(),
          request: {
            executionId: 'exec-double-resume',
            workspaceId: 'ws-1',
            approvalId: 'ap-1',
            action: 'continue_after_apply',
            nestApiBaseUrl: 'http://127.0.0.1:3000',
          },
          llm,
          search: mockSearch(),
          propose: mockPropose(),
          checkpointer,
        }),
      /Cannot resume agent run in status SUCCEEDED/,
    );
    assert.equal(llm.callCount(), callsAfterPause);
  });
});

describe('Milestone 7.1.3C2 multi-file batch pause/resume', () => {
  it('creates one interrupt for the entire batch with every Approval/FileChange ID', async () => {
    const checkpointer = new MemorySaver();
    const propose = mockMultiPropose();
    const paused = await runAgentWorkflow({
      env: testEnv(),
      request: {
        executionId: 'exec-multi-batch',
        workspaceId: 'ws-1',
        task: 'Add helper + test',
        nestApiBaseUrl: 'http://127.0.0.1:3000',
      },
      llm: mockLlm(multiFileProposalTurns()),
      search: mockSearch(),
      propose,
      checkpointer,
    });

    assert.equal(paused.status, 'WAITING_APPROVAL');
    assert.equal(paused.proposedFileChanges.length, 2);
    assert.equal(paused.proposedFileChange?.approvalId, 'ap-1');
    assert.deepEqual(
      paused.proposedFileChanges.map((item) => item.approvalId),
      ['ap-1', 'ap-2'],
    );
    assert.deepEqual(
      paused.proposedFileChanges.map((item) => item.fileChangeId),
      ['fc-1', 'fc-2'],
    );

    const awaiting = paused.steps.find((step) => step.type === 'awaiting_human');
    assert.ok(awaiting);
    assert.deepEqual(awaiting?.output?.approvalIds, ['ap-1', 'ap-2']);
    assert.deepEqual(awaiting?.output?.fileChangeIds, ['fc-1', 'fc-2']);
    assert.equal(awaiting?.output?.fileCount, 2);
    assert.equal(
      paused.steps.filter((step) => step.type === 'awaiting_human').length,
      1,
    );
  });

  it('resumes when approval/fileChange ID sets match regardless of order', async () => {
    const checkpointer = new MemorySaver();
    const paused = await runAgentWorkflow({
      env: testEnv(),
      request: {
        executionId: 'exec-multi-resume-ok',
        workspaceId: 'ws-1',
        task: 'Add helper + test',
        nestApiBaseUrl: 'http://127.0.0.1:3000',
      },
      llm: mockLlm(multiFileProposalTurns()),
      search: mockSearch(),
      propose: mockMultiPropose(),
      checkpointer,
    });
    assert.equal(paused.status, 'WAITING_APPROVAL');

    const resumed = await resumeAgentWorkflow({
      env: testEnv(),
      request: {
        executionId: 'exec-multi-resume-ok',
        workspaceId: 'ws-1',
        approvalId: 'ap-2',
        approvalIds: ['ap-2', 'ap-1'],
        fileChangeIds: ['fc-2', 'fc-1'],
        appliedAt: '2024-01-02T00:00:00.000Z',
        action: 'continue_after_apply',
        nestApiBaseUrl: 'http://127.0.0.1:3000',
      },
      llm: mockLlm([]),
      search: mockSearch(),
      propose: mockMultiPropose(),
      checkpointer,
    });

    assert.equal(resumed.status, 'SUCCEEDED');
    assert.ok(resumed.steps.some((step) => step.type === 'post_approval'));
  });

  it('rejects resume with missing, extra, or mismatched IDs', async () => {
    const badCases: Array<{
      label: string;
      approvalIds?: string[];
      fileChangeIds?: string[];
      approvalId?: string;
      pattern: RegExp;
    }> = [
      {
        label: 'missing approval',
        approvalId: 'ap-1',
        approvalIds: ['ap-1'],
        fileChangeIds: ['fc-1', 'fc-2'],
        pattern: /approvalIds do not match/i,
      },
      {
        label: 'extra approval',
        approvalId: 'ap-1',
        approvalIds: ['ap-1', 'ap-2', 'ap-3'],
        fileChangeIds: ['fc-1', 'fc-2'],
        pattern: /approvalIds do not match/i,
      },
      {
        label: 'mismatched fileChange',
        approvalId: 'ap-1',
        approvalIds: ['ap-1', 'ap-2'],
        fileChangeIds: ['fc-1', 'fc-999'],
        pattern: /fileChangeIds do not match/i,
      },
      {
        label: 'unknown triggering approval',
        approvalId: 'ap-999',
        approvalIds: ['ap-1', 'ap-2'],
        fileChangeIds: ['fc-1', 'fc-2'],
        pattern: /does not match any checkpointed/i,
      },
    ];

    for (const [index, badCase] of badCases.entries()) {
      const executionId = `exec-multi-resume-bad-${index}`;
      const checkpointer = new MemorySaver();
      const paused = await runAgentWorkflow({
        env: testEnv(),
        request: {
          executionId,
          workspaceId: 'ws-1',
          task: 'Add helper + test',
          nestApiBaseUrl: 'http://127.0.0.1:3000',
        },
        llm: mockLlm(multiFileProposalTurns()),
        search: mockSearch(),
        propose: mockMultiPropose(),
        checkpointer,
      });
      assert.equal(paused.status, 'WAITING_APPROVAL', badCase.label);

      const result = await resumeAgentWorkflow({
        env: testEnv(),
        request: {
          executionId,
          workspaceId: 'ws-1',
          approvalId: badCase.approvalId ?? 'ap-1',
          approvalIds: badCase.approvalIds,
          fileChangeIds: badCase.fileChangeIds,
          action: 'continue_after_apply',
          nestApiBaseUrl: 'http://127.0.0.1:3000',
        },
        llm: mockLlm([]),
        search: mockSearch(),
        propose: mockMultiPropose(),
        checkpointer,
      });
      assert.equal(result.status, 'FAILED', badCase.label);
      assert.ok(
        result.errors.some((item) => badCase.pattern.test(item)),
        `${badCase.label}: ${result.errors.join('; ')}`,
      );
    }
  });

  it('rejects incomplete multi-file batch resume without fileChangeIds', async () => {
    const checkpointer = new MemorySaver();
    const paused = await runAgentWorkflow({
      env: testEnv(),
      request: {
        executionId: 'exec-multi-incomplete',
        workspaceId: 'ws-1',
        task: 'Add helper + test',
        nestApiBaseUrl: 'http://127.0.0.1:3000',
      },
      llm: mockLlm(multiFileProposalTurns()),
      search: mockSearch(),
      propose: mockMultiPropose(),
      checkpointer,
    });
    assert.equal(paused.status, 'WAITING_APPROVAL');

    const result = await resumeAgentWorkflow({
      env: testEnv(),
      request: {
        executionId: 'exec-multi-incomplete',
        workspaceId: 'ws-1',
        approvalId: 'ap-1',
        approvalIds: ['ap-1', 'ap-2'],
        action: 'continue_after_apply',
        nestApiBaseUrl: 'http://127.0.0.1:3000',
      },
      llm: mockLlm([]),
      search: mockSearch(),
      propose: mockMultiPropose(),
      checkpointer,
    });

    assert.equal(result.status, 'FAILED');
    assert.ok(result.errors.some((item) => /incomplete batch/i.test(item)));
  });
});
