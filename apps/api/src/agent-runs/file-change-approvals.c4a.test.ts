import assert from 'node:assert/strict';
import { BadRequestException } from '@nestjs/common';
import { before, describe, it } from 'node:test';
import { AiEngineClient } from '../ai-engine/ai-engine.client';
import { PrismaService } from '../prisma/prisma.service';
import { AgentRunsService } from './agent-runs.service';
import { FileChangeApprovalsService } from './file-change-approvals.service';

before(() => {
  process.env.DATABASE_URL ??=
    'postgresql://USER:PASSWORD@localhost:5432/devpilot_db?schema=public';
  process.env.PUBLIC_API_BASE_URL ??= 'http://127.0.0.1:3000';
  process.env.EMBEDDING_MODEL ??= 'gemini-embedding-001';
  process.env.EMBEDDING_DIMENSIONS ??= '768';
});

function workspace() {
  return { id: 'w1', projectId: 'p1', rootPath: 'D:\\tmp\\workspace' };
}

function run(overrides: Record<string, unknown> = {}) {
  return {
    id: 'run-1',
    taskId: 'task-1',
    status: 'WAITING_APPROVAL',
    proposalPersistenceStatus: 'COMPLETE',
    proposalIntendedCount: 1,
    proposalPersistedCount: 1,
    task: { id: 'task-1', workspaceId: 'w1' },
    ...overrides,
  };
}

function fileChange(overrides: Record<string, unknown> = {}) {
  return {
    id: 'fc-1',
    agentRunId: 'run-1',
    workspaceId: 'w1',
    path: 'src/a.ts',
    changeType: 'MODIFY',
    diff: JSON.stringify({
      summary: 'MODIFY src/a.ts',
      unifiedDiff: '',
      proposedContent: 'new\n',
      proposedContentBytes: 4,
      currentContentBytes: 4,
      currentContent: 'old\n',
      backup: { type: 'CONTENT', content: 'old\n' },
      appliedAt: null,
      rolledBackAt: null,
    }),
    createdAt: new Date('2024-01-01T00:00:00.000Z'),
    ...overrides,
  };
}

function approval(
  fc: ReturnType<typeof fileChange> | null,
  overrides: Record<string, unknown> = {},
) {
  return {
    id: 'ap-1',
    agentRunId: 'run-1',
    fileChangeId: fc?.id ?? null,
    status: 'PENDING',
    reason: null,
    decidedAt: null,
    createdAt: new Date('2024-01-01T00:00:00.000Z'),
    fileChange: fc,
    ...overrides,
  };
}

function proposeAiEngine(): AiEngineClient {
  return {
    proposeWorkspaceFileChange: async (request: { filePath: string; changeType: string }) => ({
      valid: true,
      filePath: request.filePath,
      changeType: request.changeType,
      workspaceId: 'w1',
      proposedContent: 'body\n',
      proposedContentBytes: 5,
      currentContent: request.changeType === 'MODIFY' ? 'old\n' : null,
      currentContentBytes: request.changeType === 'MODIFY' ? 4 : null,
      diff: `${request.changeType} ${request.filePath}`,
    }),
  } as unknown as AiEngineClient;
}

function proposePrisma(runState: Record<string, unknown>, existingPaths: string[] = []) {
  return {
    workspace: { findUnique: async () => workspace() },
    agentRun: { findUnique: async () => runState },
    $transaction: async (fn: (tx: unknown) => Promise<unknown>) => {
      const tx = {
        fileChange: {
          findFirst: async ({ where }: { where: { path: string } }) =>
            existingPaths.includes(where.path) ? { id: 'dup' } : null,
          create: async ({ data }: { data: Record<string, unknown> }) => ({
            id: `fc-${(runState.proposalPersistedCount as number) + 1}`,
            path: data.path,
            changeType: data.changeType,
            diff: data.diff,
            createdAt: new Date('2024-01-01T00:00:00.000Z'),
          }),
        },
        approval: {
          create: async ({ data }: { data: Record<string, unknown> }) => ({
            id: `ap-${(runState.proposalPersistedCount as number) + 1}`,
            status: data.status,
            reason: null,
            decidedAt: null,
            createdAt: new Date('2024-01-01T00:00:00.000Z'),
            fileChangeId: data.fileChangeId,
          }),
        },
        agentRun: {
          findUnique: async () => runState,
          update: async ({ data }: { data: Record<string, unknown> }) => {
            Object.assign(runState, data);
            return { ...runState };
          },
        },
        task: { update: async () => ({}) },
      };
      return fn(tx);
    },
  } as unknown as PrismaService;
}

describe('Milestone 7.1.3C4A — API safety guards and proposal lifecycle', () => {
  it('1. Approve cannot revive FAILED AgentRun', async () => {
    const prisma = {
      workspace: { findUnique: async () => workspace() },
      agentRun: {
        findUnique: async () =>
          run({ status: 'FAILED', proposalPersistenceStatus: 'INCOMPLETE' }),
      },
      approval: { findUnique: async () => approval(fileChange()) },
    } as unknown as PrismaService;

    await assert.rejects(
      () => new FileChangeApprovalsService(prisma, {} as AiEngineClient).approveFileChange(
        'w1',
        'run-1',
        'ap-1',
      ),
      (error: unknown) =>
        error instanceof BadRequestException && /FAILED/i.test(String(error.message)),
    );
  });

  it('2. Approve cannot revive CANCELLED AgentRun', async () => {
    const prisma = {
      workspace: { findUnique: async () => workspace() },
      agentRun: {
        findUnique: async () =>
          run({ status: 'CANCELLED', proposalPersistenceStatus: 'COMPLETE' }),
      },
      approval: { findUnique: async () => approval(fileChange()) },
    } as unknown as PrismaService;

    await assert.rejects(
      () => new FileChangeApprovalsService(prisma, {} as AiEngineClient).approveFileChange(
        'w1',
        'run-1',
        'ap-1',
      ),
      (error: unknown) =>
        error instanceof BadRequestException && /CANCELLED/i.test(String(error.message)),
    );
  });

  it('3. Reject cannot mutate an ineligible terminal run', async () => {
    const prisma = {
      workspace: { findUnique: async () => workspace() },
      agentRun: {
        findUnique: async () => run({ status: 'FAILED', proposalPersistenceStatus: 'COMPLETE' }),
      },
      approval: { findUnique: async () => approval(fileChange()) },
    } as unknown as PrismaService;

    await assert.rejects(
      () =>
        new FileChangeApprovalsService(prisma, {} as AiEngineClient).rejectFileChange(
          'w1',
          'run-1',
          'ap-1',
          {},
        ),
      (error: unknown) =>
        error instanceof BadRequestException && /FAILED/i.test(String(error.message)),
    );
  });

  it('4. Apply rejects incomplete batches', async () => {
    const fc = fileChange();
    const prisma = {
      workspace: { findUnique: async () => workspace() },
      agentRun: {
        findUnique: async () =>
          run({
            proposalPersistenceStatus: 'INCOMPLETE',
            proposalIntendedCount: 2,
            proposalPersistedCount: 1,
          }),
      },
      approval: { findUnique: async () => approval(fc, { status: 'APPROVED' }) },
    } as unknown as PrismaService;

    await assert.rejects(
      () =>
        new FileChangeApprovalsService(prisma, {} as AiEngineClient).applyApprovedFileChange(
          'w1',
          'run-1',
          'ap-1',
        ),
      (error: unknown) =>
        error instanceof BadRequestException && /not COMPLETE/i.test(String(error.message)),
    );
  });

  it('5. Resume rejects incomplete batches', async () => {
    const fc = fileChange({
      diff: JSON.stringify({
        summary: 'MODIFY src/a.ts',
        proposedContent: 'new\n',
        proposedContentBytes: 4,
        currentContentBytes: 4,
        currentContent: 'old\n',
        backup: { type: 'CONTENT', content: 'old\n' },
        appliedAt: '2024-01-01T00:00:00.000Z',
        rolledBackAt: null,
      }),
    });
    const prisma = {
      workspace: { findUnique: async () => workspace() },
      agentRun: {
        findUnique: async () =>
          run({
            proposalPersistenceStatus: 'IN_PROGRESS',
            proposalIntendedCount: 2,
            proposalPersistedCount: 1,
          }),
      },
      approval: {
        findUnique: async () => approval(fc, { status: 'APPROVED' }),
        findMany: async () => [approval(fc, { status: 'APPROVED' })],
      },
    } as unknown as PrismaService;

    await assert.rejects(
      () =>
        new FileChangeApprovalsService(prisma, {} as AiEngineClient).resumeAfterApply(
          'w1',
          'run-1',
          'ap-1',
        ),
      (error: unknown) =>
        error instanceof BadRequestException && /not COMPLETE/i.test(String(error.message)),
    );
  });

  it('6. Rollback remains available for eligible already-applied changes', async () => {
    const fc = fileChange({
      diff: JSON.stringify({
        summary: 'MODIFY src/a.ts',
        proposedContent: 'new\n',
        proposedContentBytes: 4,
        currentContentBytes: 4,
        currentContent: 'old\n',
        backup: { type: 'CONTENT', content: 'old\n' },
        appliedAt: '2024-01-01T00:00:00.000Z',
        rolledBackAt: null,
      }),
    });
    let rollbackCalls = 0;
    const prisma = {
      workspace: { findUnique: async () => workspace() },
      agentRun: {
        findUnique: async () =>
          run({
            status: 'FAILED',
            proposalPersistenceStatus: 'INCOMPLETE',
            proposalIntendedCount: 2,
            proposalPersistedCount: 1,
          }),
      },
      approval: { findUnique: async () => approval(fc, { status: 'APPROVED' }) },
      $transaction: async (fn: (tx: unknown) => Promise<unknown>) => {
        const tx = {
          fileChange: {
            findUnique: async () => fc,
            update: async () => ({}),
          },
        };
        return fn(tx);
      },
    } as unknown as PrismaService;

    const result = await new FileChangeApprovalsService(prisma, {
      rollbackWorkspaceFileChange: async () => {
        rollbackCalls += 1;
        return {
          success: true,
          filePath: 'src/a.ts',
          changeType: 'MODIFY',
          action: 'RESTORED',
        };
      },
    } as unknown as AiEngineClient).rollbackAppliedFileChange('w1', 'run-1', 'ap-1');

    assert.equal(rollbackCalls, 1);
    assert.equal(result.rollback.action, 'RESTORED');
    assert.equal(result.agentRunStatus, 'FAILED');
  });

  it('7. First proposal initializes intended count', async () => {
    const runState = run({
      status: 'RUNNING',
      proposalPersistenceStatus: 'NONE',
      proposalIntendedCount: null,
      proposalPersistedCount: 0,
    });
    const service = new FileChangeApprovalsService(
      proposePrisma(runState),
      proposeAiEngine(),
    );
    const result = await service.proposeFileChange('w1', 'run-1', {
      filePath: 'a.ts',
      changeType: 'CREATE',
      proposedContent: 'body\n',
      proposalIntendedCount: 3,
    });
    assert.equal(result.proposalPersistence.status, 'IN_PROGRESS');
    assert.equal(result.proposalPersistence.intendedCount, 3);
    assert.equal(result.proposalPersistence.persistedCount, 1);
  });

  it('8. Each proposal updates persisted count correctly', async () => {
    const runState = run({
      status: 'RUNNING',
      proposalPersistenceStatus: 'NONE',
      proposalIntendedCount: null,
      proposalPersistedCount: 0,
    });
    const service = new FileChangeApprovalsService(
      proposePrisma(runState),
      proposeAiEngine(),
    );
    await service.proposeFileChange('w1', 'run-1', {
      filePath: 'a.ts',
      changeType: 'CREATE',
      proposedContent: 'a\n',
      proposalIntendedCount: 2,
    });
    const second = await service.proposeFileChange('w1', 'run-1', {
      filePath: 'b.ts',
      changeType: 'CREATE',
      proposedContent: 'b\n',
      proposalIntendedCount: 2,
    });
    assert.equal(second.proposalPersistence.persistedCount, 2);
    assert.equal(second.proposalPersistence.intendedCount, 2);
    assert.equal(second.proposalPersistence.status, 'IN_PROGRESS');
  });

  it('9. Single-file batch completes correctly via workflow-result persistence', async () => {
    let agentRunUpdate: Record<string, unknown> = {};
    const prisma = {
      workspace: { findUnique: async () => ({ id: 'w1', projectId: 'p1' }) },
      task: {
        create: async ({ data }: { data: Record<string, unknown> }) => ({
          id: 'task-1',
          ...data,
        }),
        update: async () => ({}),
      },
      agentRun: {
        create: async () => ({ id: 'run-1', status: 'RUNNING' }),
        update: async () => ({}),
        findUnique: async () =>
          run({
            status: 'RUNNING',
            proposalPersistenceStatus: 'IN_PROGRESS',
            proposalIntendedCount: 1,
            proposalPersistedCount: 1,
          }),
      },
      $transaction: async (fn: (tx: unknown) => Promise<void>) => {
        const tx = {
          agentStep: { upsert: async () => ({}) },
          task: { create: async () => ({}), update: async () => ({}) },
          agentRun: {
            findUnique: async () =>
              run({
                status: 'RUNNING',
                proposalPersistenceStatus: 'IN_PROGRESS',
                proposalIntendedCount: 1,
                proposalPersistedCount: 1,
              }),
            update: async ({ data }: { data: Record<string, unknown> }) => {
              agentRunUpdate = data;
              return {};
            },
          },
        };
        await fn(tx);
      },
    } as unknown as PrismaService;

    const aiEngine = {
      runAgentPlan: async () => ({
        executionId: 'run-1',
        workspaceId: 'w1',
        status: 'WAITING_APPROVAL',
        userTask: 'task',
        analysis: null,
        implementationPlan: null,
        reviewFeedback: null,
        reviewApproved: true,
        revisionCount: 0,
        actionableTasks: [],
        relevantCodeChunks: [],
        proposedFileChanges: [
          {
            filePath: 'a.ts',
            changeType: 'CREATE',
            proposedContentBytes: 1,
            fileChangeId: 'fc-1',
            approvalId: 'ap-1',
          },
        ],
        proposedFileChange: {
          filePath: 'a.ts',
          changeType: 'CREATE',
          proposedContentBytes: 1,
          fileChangeId: 'fc-1',
          approvalId: 'ap-1',
        },
        steps: [
          {
            stepIndex: 0,
            type: 'awaiting_human',
            name: 'Wait',
            status: 'SUCCEEDED',
          },
        ],
        errors: [],
      }),
    } as unknown as AiEngineClient;

    const service = new AgentRunsService(prisma, aiEngine);
    const started = await service.startRun('w1', { task: 'Add file' });
    assert.equal(started.status, 'RUNNING');
    await service.waitForBackgroundRun(started.executionId);
    assert.equal(agentRunUpdate.status, 'WAITING_APPROVAL');
    assert.equal(agentRunUpdate.proposalPersistenceStatus, 'COMPLETE');
  });

  it('10. Multi-file batch completes only at intended count', async () => {
    const runState = run({
      status: 'RUNNING',
      proposalPersistenceStatus: 'NONE',
      proposalIntendedCount: null,
      proposalPersistedCount: 0,
    });
    const service = new FileChangeApprovalsService(
      proposePrisma(runState),
      proposeAiEngine(),
    );
    const first = await service.proposeFileChange('w1', 'run-1', {
      filePath: 'a.ts',
      changeType: 'CREATE',
      proposedContent: 'a\n',
      proposalIntendedCount: 3,
    });
    assert.equal(first.proposalPersistence.status, 'IN_PROGRESS');
    assert.equal(first.proposalPersistence.persistedCount, 1);

    await service.proposeFileChange('w1', 'run-1', {
      filePath: 'b.ts',
      changeType: 'CREATE',
      proposedContent: 'b\n',
      proposalIntendedCount: 3,
    });
    const third = await service.proposeFileChange('w1', 'run-1', {
      filePath: 'c.ts',
      changeType: 'CREATE',
      proposedContent: 'c\n',
      proposalIntendedCount: 3,
    });
    // Propose never marks COMPLETE — that waits for workflow-result persistence.
    assert.equal(third.proposalPersistence.status, 'IN_PROGRESS');
    assert.equal(third.proposalPersistence.persistedCount, 3);
  });

  it('11. Count mismatch is rejected', async () => {
    const runState = run({
      status: 'WAITING_APPROVAL',
      proposalPersistenceStatus: 'IN_PROGRESS',
      proposalIntendedCount: 2,
      proposalPersistedCount: 1,
    });
    const service = new FileChangeApprovalsService(
      proposePrisma(runState),
      proposeAiEngine(),
    );
    await assert.rejects(
      () =>
        service.proposeFileChange('w1', 'run-1', {
          filePath: 'b.ts',
          changeType: 'CREATE',
          proposedContent: 'b\n',
          proposalIntendedCount: 3,
        }),
      (error: unknown) =>
        error instanceof BadRequestException && /mismatch/i.test(String(error.message)),
    );
  });

  it('12. Duplicate proposal cannot inflate persisted count', async () => {
    const runState = run({
      status: 'WAITING_APPROVAL',
      proposalPersistenceStatus: 'IN_PROGRESS',
      proposalIntendedCount: 2,
      proposalPersistedCount: 1,
    });
    const service = new FileChangeApprovalsService(
      proposePrisma(runState, ['a.ts']),
      proposeAiEngine(),
    );
    await assert.rejects(
      () =>
        service.proposeFileChange('w1', 'run-1', {
          filePath: 'a.ts',
          changeType: 'CREATE',
          proposedContent: 'a\n',
          proposalIntendedCount: 2,
        }),
      (error: unknown) =>
        error instanceof BadRequestException && /Duplicate proposal/i.test(String(error.message)),
    );
    assert.equal(runState.proposalPersistedCount, 1);
  });

  it('13. Proposal beyond intended count is rejected', async () => {
    const runState = run({
      status: 'WAITING_APPROVAL',
      proposalPersistenceStatus: 'IN_PROGRESS',
      proposalIntendedCount: 1,
      proposalPersistedCount: 1,
    });
    const service = new FileChangeApprovalsService(
      proposePrisma(runState),
      proposeAiEngine(),
    );
    await assert.rejects(
      () =>
        service.proposeFileChange('w1', 'run-1', {
          filePath: 'b.ts',
          changeType: 'CREATE',
          proposedContent: 'b\n',
          proposalIntendedCount: 1,
        }),
      (error: unknown) =>
        error instanceof BadRequestException &&
        /beyond intended count/i.test(String(error.message)),
    );
  });

  it('14. Partial persistence marks INCOMPLETE via workflow-result', async () => {
    let agentRunUpdate: Record<string, unknown> = {};
    const prisma = {
      workspace: { findUnique: async () => ({ id: 'w1', projectId: 'p1' }) },
      task: {
        create: async ({ data }: { data: Record<string, unknown> }) => ({
          id: 'task-1',
          ...data,
        }),
        update: async () => ({}),
      },
      agentRun: {
        create: async () => ({ id: 'run-1', status: 'RUNNING' }),
        update: async () => ({}),
        findUnique: async () =>
          run({
            status: 'RUNNING',
            proposalPersistenceStatus: 'IN_PROGRESS',
            proposalIntendedCount: 2,
            proposalPersistedCount: 1,
          }),
      },
      $transaction: async (fn: (tx: unknown) => Promise<void>) => {
        const tx = {
          agentStep: { upsert: async () => ({}) },
          task: { create: async () => ({}), update: async () => ({}) },
          agentRun: {
            findUnique: async () =>
              run({
                status: 'RUNNING',
                proposalPersistenceStatus: 'IN_PROGRESS',
                proposalIntendedCount: 2,
                proposalPersistedCount: 1,
              }),
            update: async ({ data }: { data: Record<string, unknown> }) => {
              agentRunUpdate = data;
              return {};
            },
          },
        };
        await fn(tx);
      },
    } as unknown as PrismaService;

    const service = new AgentRunsService(prisma, {
      runAgentPlan: async () => ({
        executionId: 'run-1',
        workspaceId: 'w1',
        status: 'FAILED',
        userTask: 'task',
        analysis: null,
        implementationPlan: null,
        reviewFeedback: null,
        reviewApproved: true,
        revisionCount: 0,
        actionableTasks: [],
        relevantCodeChunks: [],
        proposedFileChanges: [],
        proposedFileChange: null,
        steps: [
          {
            stepIndex: 0,
            type: 'file_propose',
            name: 'File Change Proposal',
            status: 'FAILED',
            output: { partialPersistence: true, persistedCount: 1, intendedCount: 2 },
          },
        ],
        errors: ['Partial persistence failure after 1/2 proposals'],
      }),
    } as unknown as AiEngineClient);
    const started = await service.startRun('w1', { task: 'Add files' });
    await service.waitForBackgroundRun(started.executionId);

    assert.equal(agentRunUpdate.status, 'FAILED');
    assert.equal(agentRunUpdate.proposalPersistenceStatus, 'INCOMPLETE');
  });

  it('15. Crash simulation between proposals leaves IN_PROGRESS', async () => {
    const runState = run({
      status: 'WAITING_APPROVAL',
      proposalPersistenceStatus: 'IN_PROGRESS',
      proposalIntendedCount: 3,
      proposalPersistedCount: 1,
    });
    const prisma = {
      workspace: { findUnique: async () => workspace() },
      agentRun: { findUnique: async () => runState },
      approval: {
        findMany: async () => [approval(fileChange())],
      },
    } as unknown as PrismaService;

    const pending = await new FileChangeApprovalsService(
      prisma,
      {} as AiEngineClient,
    ).getPendingApproval('w1', 'run-1');
    assert.equal(pending.proposalPersistence.status, 'IN_PROGRESS');
    assert.equal(pending.proposalPersistence.persistedCount, 1);
    assert.equal(pending.proposalPersistence.intendedCount, 3);

    await assert.rejects(
      () =>
        new FileChangeApprovalsService(prisma, {} as AiEngineClient).approveFileChange(
          'w1',
          'run-1',
          'ap-1',
        ),
      (error: unknown) =>
        error instanceof BadRequestException && /not COMPLETE/i.test(String(error.message)),
    );
  });

  it('16. Final workflow-result persistence failure cannot leave an actionable incomplete batch', async () => {
    const catchUpdates: Record<string, unknown>[] = [];
    const prisma = {
      workspace: { findUnique: async () => ({ id: 'w1', projectId: 'p1' }) },
      task: {
        create: async ({ data }: { data: Record<string, unknown> }) => ({
          id: 'task-1',
          ...data,
        }),
        update: async () => ({}),
      },
      agentRun: {
        create: async () => ({ id: 'run-1', status: 'RUNNING' }),
        update: async ({ data }: { data: Record<string, unknown> }) => {
          // Background catch-path after Nest persist throws.
          catchUpdates.push(data);
          return {};
        },
        findUnique: async () =>
          run({
            status: 'WAITING_APPROVAL',
            proposalPersistenceStatus: 'IN_PROGRESS',
            proposalIntendedCount: 2,
            proposalPersistedCount: 2,
          }),
      },
      $transaction: async () => {
        throw new Error('workflow-result persistence failed');
      },
    } as unknown as PrismaService;

    const service = new AgentRunsService(prisma, {
      runAgentPlan: async () => ({
        executionId: 'run-1',
        workspaceId: 'w1',
        status: 'WAITING_APPROVAL',
        userTask: 'task',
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
      }),
    } as unknown as AiEngineClient);
    const started = await service.startRun('w1', { task: 'Add files' });
    assert.equal(started.status, 'RUNNING');
    await service.waitForBackgroundRun(started.executionId);
    assert.ok(
      catchUpdates.some(
        (update) =>
          update.status === 'FAILED' && update.proposalPersistenceStatus === 'INCOMPLETE',
      ),
    );
  });

  it('17. Historical/legacy approval records (NONE) are not treated as COMPLETE', async () => {
    const prisma = {
      workspace: { findUnique: async () => workspace() },
      agentRun: {
        findUnique: async () =>
          run({
            proposalPersistenceStatus: 'NONE',
            proposalIntendedCount: null,
            proposalPersistedCount: 0,
          }),
      },
      approval: {
        findUnique: async () => approval(fileChange()),
        findMany: async () => [approval(fileChange())],
      },
    } as unknown as PrismaService;

    const pending = await new FileChangeApprovalsService(
      prisma,
      {} as AiEngineClient,
    ).getPendingApproval('w1', 'run-1');
    assert.equal(pending.proposalPersistence.status, 'NONE');
    assert.equal(pending.batch.requiredCount, 1);

    await assert.rejects(
      () =>
        new FileChangeApprovalsService(prisma, {} as AiEngineClient).approveFileChange(
          'w1',
          'run-1',
          'ap-1',
        ),
      (error: unknown) =>
        error instanceof BadRequestException && /not COMPLETE/i.test(String(error.message)),
    );
  });

  it('18. Missing proposalIntendedCount is rejected for newly tracked workflows', async () => {
    const runState = run({
      status: 'RUNNING',
      proposalPersistenceStatus: 'NONE',
      proposalIntendedCount: null,
      proposalPersistedCount: 0,
    });
    await assert.rejects(
      () =>
        new FileChangeApprovalsService(
          proposePrisma(runState),
          proposeAiEngine(),
        ).proposeFileChange('w1', 'run-1', {
          filePath: 'a.ts',
          changeType: 'CREATE',
          proposedContent: 'a\n',
        }),
      (error: unknown) =>
        error instanceof BadRequestException &&
        /proposalIntendedCount/i.test(String(error.message)),
    );
  });
});
