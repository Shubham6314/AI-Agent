import assert from 'node:assert/strict';
import { BadRequestException } from '@nestjs/common';
import { before, describe, it } from 'node:test';
import {
  AiEngineClient,
} from '../ai-engine/ai-engine.client';
import { PrismaService } from '../prisma/prisma.service';
import { FileChangeApprovalsService } from './file-change-approvals.service';

before(() => {
  process.env.DATABASE_URL ??=
    'postgresql://USER:PASSWORD@localhost:5432/devpilot_db?schema=public';
  process.env.PUBLIC_API_BASE_URL ??= 'http://127.0.0.1:3000';
  process.env.EMBEDDING_MODEL ??= 'gemini-embedding-001';
  process.env.EMBEDDING_DIMENSIONS ??= '768';
});

function baseWorkspace() {
  return {
    id: 'w1',
    projectId: 'p1',
    rootPath: 'D:\\tmp\\workspace',
  };
}

function baseRun(overrides: Record<string, unknown> = {}) {
  const status = (overrides.status as string | undefined) ?? 'WAITING_APPROVAL';
  const waiting = status === 'WAITING_APPROVAL';
  return {
    id: 'run-1',
    taskId: 'task-1',
    status: 'WAITING_APPROVAL',
    proposalPersistenceStatus: waiting ? 'COMPLETE' : 'NONE',
    proposalIntendedCount: waiting ? 2 : null,
    proposalPersistedCount: waiting ? 2 : 0,
    task: { id: 'task-1', workspaceId: 'w1' },
    ...overrides,
  };
}

function fc(
  id: string,
  path: string,
  overrides: {
    appliedAt?: string | null;
    rolledBackAt?: string | null;
    proposedContent?: string;
    currentContent?: string;
  } = {},
) {
  const proposedContent = overrides.proposedContent ?? `${id}-new\n`;
  const currentContent = overrides.currentContent ?? `${id}-old\n`;
  return {
    id,
    agentRunId: 'run-1',
    workspaceId: 'w1',
    path,
    changeType: 'MODIFY',
    diff: JSON.stringify({
      summary: `MODIFY ${path}`,
      unifiedDiff: '',
      proposedContent,
      proposedContentBytes: proposedContent.length,
      currentContentBytes: currentContent.length,
      currentContent,
      backup: { type: 'CONTENT', content: currentContent },
      appliedAt: overrides.appliedAt ?? null,
      rolledBackAt: overrides.rolledBackAt ?? null,
    }),
    createdAt: new Date('2024-01-01T00:00:00.000Z'),
  };
}

function ap(
  id: string,
  fileChange: ReturnType<typeof fc> | null,
  status: string,
  overrides: Record<string, unknown> = {},
) {
  return {
    id,
    agentRunId: 'run-1',
    fileChangeId: fileChange?.id ?? null,
    status,
    reason: null,
    decidedAt: status === 'PENDING' ? null : new Date('2024-01-02T00:00:00.000Z'),
    createdAt: new Date('2024-01-01T00:00:00.000Z'),
    fileChange,
    ...overrides,
  };
}

describe('FileChangeApprovalsService multi-approval batch (7.1.3B1)', () => {
  it('allows two linked Approval/FileChange pairs under one AgentRun', async () => {
    const created: Array<{ fileChangeId?: string; path?: string }> = [];
    let pendingGuardCalled = false;
    const runState = baseRun({
      status: 'RUNNING',
      proposalPersistenceStatus: 'NONE',
      proposalIntendedCount: null,
      proposalPersistedCount: 0,
    });

    const prisma = {
      workspace: { findUnique: async () => baseWorkspace() },
      agentRun: {
        findUnique: async () => runState,
      },
      approval: {
        findFirst: async () => {
          pendingGuardCalled = true;
          return ap('ap-existing', fc('fc-existing', 'old.ts'), 'PENDING');
        },
      },
      $transaction: async (fn: (tx: unknown) => Promise<unknown>) => {
        const tx = {
          fileChange: {
            findFirst: async () => null,
            create: async ({ data }: { data: Record<string, unknown> }) => {
              const id = `fc-${created.length + 1}`;
              created.push({ path: String(data.path) });
              return {
                id,
                path: data.path,
                changeType: data.changeType,
                diff: data.diff,
                createdAt: new Date(),
              };
            },
          },
          approval: {
            create: async ({ data }: { data: Record<string, unknown> }) => {
              created[created.length - 1]!.fileChangeId = String(data.fileChangeId);
              return {
                id: `ap-${created.length}`,
                status: data.status,
                reason: null,
                decidedAt: null,
                createdAt: new Date(),
                fileChangeId: data.fileChangeId,
              };
            },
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

    const aiEngine = {
      proposeWorkspaceFileChange: async (request: { filePath: string }) => ({
        valid: true,
        filePath: request.filePath,
        changeType: 'MODIFY',
        workspaceId: 'w1',
        proposedContent: 'x\n',
        proposedContentBytes: 2,
        currentContent: 'y\n',
        currentContentBytes: 2,
        diff: `MODIFY ${request.filePath}`,
      }),
    } as unknown as AiEngineClient;

    const service = new FileChangeApprovalsService(prisma, aiEngine);
    const first = await service.proposeFileChange('w1', 'run-1', {
      filePath: 'a.ts',
      changeType: 'MODIFY',
      proposedContent: 'x\n',
      proposalIntendedCount: 2,
    });
    const second = await service.proposeFileChange('w1', 'run-1', {
      filePath: 'b.ts',
      changeType: 'MODIFY',
      proposedContent: 'x\n',
      proposalIntendedCount: 2,
    });

    assert.equal(pendingGuardCalled, false);
    assert.equal(created.length, 2);
    assert.equal(first.approval.fileChangeId, 'fc-1');
    assert.equal(second.approval.fileChangeId, 'fc-2');
    assert.notEqual(first.approval.id, second.approval.id);
    assert.equal(first.proposalPersistence.status, 'IN_PROGRESS');
    assert.equal(second.proposalPersistence.persistedCount, 2);
    assert.equal(second.proposalPersistence.intendedCount, 2);
  });

  it('returns multiple pending approvals together with exact linked FileChanges', async () => {
    const a = fc('fc-A', 'a.ts');
    const b = fc('fc-B', 'b.ts');
    const prisma = {
      workspace: { findUnique: async () => baseWorkspace() },
      agentRun: { findUnique: async () => baseRun() },
      approval: {
        findMany: async () => [
          ap('ap-A', a, 'PENDING'),
          ap('ap-B', b, 'PENDING'),
        ],
      },
    } as unknown as PrismaService;

    const service = new FileChangeApprovalsService(prisma, {} as AiEngineClient);
    const result = await service.getPendingApproval('w1', 'run-1');

    assert.equal(result.approvals.length, 2);
    assert.equal(result.approvals[0]?.approval.id, 'ap-A');
    assert.equal(result.approvals[0]?.approval.fileChangeId, 'fc-A');
    assert.equal(result.approvals[0]?.fileChange?.id, 'fc-A');
    assert.equal(result.approvals[1]?.approval.id, 'ap-B');
    assert.equal(result.approvals[1]?.fileChange?.id, 'fc-B');
    assert.equal(result.batch.status, 'PENDING');
    assert.equal(result.fileChanges.length, 2);
  });

  it('exposes batch PENDING / APPROVED / APPLIED / REJECTED / ROLLED_BACK / INCONSISTENT', async () => {
    async function pendingFor(rows: ReturnType<typeof ap>[]) {
      const prisma = {
        workspace: { findUnique: async () => baseWorkspace() },
        agentRun: { findUnique: async () => baseRun() },
        approval: { findMany: async () => rows },
      } as unknown as PrismaService;
      return new FileChangeApprovalsService(prisma, {} as AiEngineClient).getPendingApproval(
        'w1',
        'run-1',
      );
    }

    const a = fc('fc-A', 'a.ts');
    const b = fc('fc-B', 'b.ts');

    assert.equal(
      (await pendingFor([ap('ap-A', a, 'APPROVED'), ap('ap-B', b, 'PENDING')])).batch.status,
      'PENDING',
    );

    assert.equal(
      (
        await pendingFor([
          ap('ap-A', fc('fc-A', 'a.ts', { appliedAt: '2024-01-01T00:00:00.000Z' }), 'APPROVED'),
          ap('ap-B', b, 'APPROVED'),
        ])
      ).batch.status,
      'APPROVED',
    );

    assert.equal(
      (
        await pendingFor([
          ap('ap-A', fc('fc-A', 'a.ts', { appliedAt: '2024-01-01T00:00:00.000Z' }), 'APPROVED'),
          ap('ap-B', fc('fc-B', 'b.ts', { appliedAt: '2024-01-01T00:00:00.000Z' }), 'APPROVED'),
        ])
      ).batch.status,
      'APPLIED',
    );

    assert.equal(
      (await pendingFor([ap('ap-A', a, 'REJECTED'), ap('ap-B', b, 'PENDING')])).batch.status,
      'REJECTED',
    );

    assert.equal(
      (
        await pendingFor([
          ap(
            'ap-A',
            fc('fc-A', 'a.ts', {
              appliedAt: '2024-01-01T00:00:00.000Z',
              rolledBackAt: '2024-01-02T00:00:00.000Z',
            }),
            'APPROVED',
          ),
          ap('ap-B', fc('fc-B', 'b.ts', { appliedAt: '2024-01-01T00:00:00.000Z' }), 'APPROVED'),
        ])
      ).batch.status,
      'ROLLED_BACK',
    );

    assert.equal(
      (await pendingFor([ap('ap-A', null, 'APPROVED'), ap('ap-B', b, 'PENDING')])).batch.status,
      'INCONSISTENT',
    );
  });

  it('blocks resume while any approval remains pending', async () => {
    const a = fc('fc-A', 'a.ts', { appliedAt: '2024-01-01T00:00:00.000Z' });
    const b = fc('fc-B', 'b.ts');
    const prisma = {
      workspace: { findUnique: async () => baseWorkspace() },
      agentRun: {
        findUnique: async () => baseRun(),
        updateMany: async () => {
          throw new Error('must not claim');
        },
      },
      approval: {
        findUnique: async () => ap('ap-A', a, 'APPROVED'),
        findMany: async () => [ap('ap-A', a, 'APPROVED'), ap('ap-B', b, 'PENDING')],
      },
    } as unknown as PrismaService;

    const service = new FileChangeApprovalsService(prisma, {
      resumeAgentPlan: async () => {
        throw new Error('must not resume');
      },
    } as unknown as AiEngineClient);

    await assert.rejects(
      () => service.resumeAfterApply('w1', 'run-1', 'ap-A'),
      (error: unknown) =>
        error instanceof BadRequestException && /PENDING/i.test(String(error.message)),
    );
  });

  it('blocks resume while any approved FileChange remains unapplied', async () => {
    const a = fc('fc-A', 'a.ts', { appliedAt: '2024-01-01T00:00:00.000Z' });
    const b = fc('fc-B', 'b.ts', { appliedAt: null });
    const prisma = {
      workspace: { findUnique: async () => baseWorkspace() },
      agentRun: {
        findUnique: async () => baseRun(),
        updateMany: async () => {
          throw new Error('must not claim');
        },
      },
      approval: {
        findUnique: async () => ap('ap-A', a, 'APPROVED'),
        findMany: async () => [ap('ap-A', a, 'APPROVED'), ap('ap-B', b, 'APPROVED')],
      },
    } as unknown as PrismaService;

    const service = new FileChangeApprovalsService(prisma, {
      resumeAgentPlan: async () => {
        throw new Error('must not resume');
      },
    } as unknown as AiEngineClient);

    await assert.rejects(
      () => service.resumeAfterApply('w1', 'run-1', 'ap-A'),
      (error: unknown) =>
        error instanceof BadRequestException && /applied/i.test(String(error.message)),
    );
  });

  it('blocks resume if any FileChange is rolled back', async () => {
    const a = fc('fc-A', 'a.ts', {
      appliedAt: '2024-01-01T00:00:00.000Z',
      rolledBackAt: '2024-01-02T00:00:00.000Z',
    });
    const b = fc('fc-B', 'b.ts', { appliedAt: '2024-01-01T00:00:00.000Z' });
    const prisma = {
      workspace: { findUnique: async () => baseWorkspace() },
      agentRun: {
        findUnique: async () => baseRun(),
        updateMany: async () => {
          throw new Error('must not claim');
        },
      },
      approval: {
        findUnique: async () => ap('ap-A', a, 'APPROVED'),
        findMany: async () => [ap('ap-A', a, 'APPROVED'), ap('ap-B', b, 'APPROVED')],
      },
    } as unknown as PrismaService;

    const service = new FileChangeApprovalsService(prisma, {
      resumeAgentPlan: async () => {
        throw new Error('must not resume');
      },
    } as unknown as AiEngineClient);

    await assert.rejects(
      () => service.resumeAfterApply('w1', 'run-1', 'ap-A'),
      (error: unknown) =>
        error instanceof BadRequestException && /rolled back/i.test(String(error.message)),
    );
  });

  it('resumes only when every required FileChange is applied', async () => {
    let resumeCalls = 0;
    let resumeRequest: Record<string, unknown> = {};
    let runStatus: 'WAITING_APPROVAL' | 'RUNNING' | 'SUCCEEDED' = 'WAITING_APPROVAL';
    const a = fc('fc-A', 'a.ts', { appliedAt: '2024-01-01T00:00:00.000Z' });
    const b = fc('fc-B', 'b.ts', { appliedAt: '2024-01-01T00:00:00.000Z' });

    const prisma = {
      workspace: { findUnique: async () => baseWorkspace() },
      agentRun: {
        findUnique: async () => baseRun({ status: runStatus }),
        updateMany: async ({ data }: { data: Record<string, unknown> }) => {
          runStatus = data.status as typeof runStatus;
          return { count: 1 };
        },
      },
      approval: {
        findUnique: async () => ap('ap-B', b, 'APPROVED'),
        findMany: async () => [ap('ap-A', a, 'APPROVED'), ap('ap-B', b, 'APPROVED')],
      },
      $transaction: async (fn: (tx: unknown) => Promise<unknown>) => {
        const tx = {
          agentStep: {
            findMany: async () => [{ stepIndex: 1 }],
            create: async () => ({}),
          },
          agentRun: {
            updateMany: async ({ data }: { data: Record<string, unknown> }) => {
              runStatus = data.status as typeof runStatus;
              return { count: 1 };
            },
          },
          task: { update: async () => ({}) },
        };
        return fn(tx);
      },
    } as unknown as PrismaService;

    const service = new FileChangeApprovalsService(prisma, {
      resumeAgentPlan: async (request: Record<string, unknown>) => {
        resumeCalls += 1;
        resumeRequest = request;
        return {
          executionId: 'run-1',
          workspaceId: 'w1',
          status: 'SUCCEEDED',
          userTask: 't',
          analysis: 'a',
          implementationPlan: {
            summary: 's',
            steps: [],
            filesLikelyToChange: [],
            dependencies: [],
            risks: [],
          },
          reviewFeedback: 'ok',
          reviewApproved: true,
          revisionCount: 0,
          actionableTasks: [],
          relevantCodeChunks: [],
          proposedFileChanges: [],
          proposedFileChange: null,
          steps: [
            {
              stepIndex: 2,
              type: 'post_approval',
              name: 'Post Approval Continuation',
              status: 'SUCCEEDED',
            },
            {
              stepIndex: 3,
              type: 'final',
              name: 'Final Result',
              status: 'SUCCEEDED',
              output: { status: 'SUCCEEDED' },
            },
          ],
          errors: [],
        };
      },
    } as unknown as AiEngineClient);

    const result = await service.resumeAfterApply('w1', 'run-1', 'ap-B');
    assert.equal(resumeCalls, 1);
    assert.equal(result.agentRunStatus, 'SUCCEEDED');
    assert.equal(result.resumeAccepted, true);
    assert.equal(resumeRequest.approvalId, 'ap-B');
    assert.equal(resumeRequest.fileChangeId, 'fc-B');
    assert.deepEqual(resumeRequest.approvalIds, ['ap-A', 'ap-B']);
    assert.deepEqual(resumeRequest.fileChangeIds, ['fc-A', 'fc-B']);
  });

  it('rejection expires pending siblings and cancels the run without rolling back applied files', async () => {
    const updates: Array<{ type: string; data: Record<string, unknown>; where?: unknown }> = [];
    const a = fc('fc-A', 'a.ts', { appliedAt: '2024-01-01T00:00:00.000Z' });
    const b = fc('fc-B', 'b.ts');

    const prisma = {
      workspace: { findUnique: async () => baseWorkspace() },
      agentRun: { findUnique: async () => baseRun() },
      approval: {
        findUnique: async () => ap('ap-B', b, 'PENDING'),
      },
      $transaction: async (fn: (tx: unknown) => Promise<unknown>) => {
        const tx = {
          approval: {
            updateMany: async ({
              where,
              data,
            }: {
              where: Record<string, unknown>;
              data: Record<string, unknown>;
            }) => {
              updates.push({ type: 'approval.updateMany', where, data });
              return { count: 1 };
            },
            findUnique: async () => ap('ap-B', b, 'REJECTED', { reason: 'stop' }),
          },
          agentRun: {
            updateMany: async ({ data }: { data: Record<string, unknown> }) => {
              updates.push({ type: 'agentRun', data });
              return { count: 1 };
            },
            findUnique: async () => baseRun(),
          },
          task: {
            update: async ({ data }: { data: Record<string, unknown> }) => {
              updates.push({ type: 'task', data });
              return {};
            },
          },
          fileChange: {
            update: async () => {
              throw new Error('must not mutate FileChange on reject');
            },
          },
        };
        return fn(tx);
      },
    } as unknown as PrismaService;

    const aiEngine = {
      rollbackWorkspaceFileChange: async () => {
        throw new Error('must not auto-rollback on reject');
      },
    } as unknown as AiEngineClient;

    const service = new FileChangeApprovalsService(prisma, aiEngine);
    const result = await service.rejectFileChange('w1', 'run-1', 'ap-B', { reason: 'stop' });

    assert.equal(result.approval.status, 'REJECTED');
    assert.equal(result.agentRunStatus, 'CANCELLED');
    assert.equal(
      updates.find((item) => item.type === 'agentRun')?.data.status,
      'CANCELLED',
    );
    assert.equal(updates.find((item) => item.type === 'task')?.data.status, 'CANCELLED');

    const expire = updates.find(
      (item) =>
        item.type === 'approval.updateMany' &&
        (item.data as { status?: string }).status === 'EXPIRED',
    );
    assert.ok(expire);
    assert.equal((expire!.where as { status?: string }).status, 'PENDING');
    // Applied sibling A is not touched — only PENDING rows are expired; no FileChange write.
    assert.equal(
      updates.some((item) => item.type === 'fileChange'),
      false,
    );
    assert.match(String(a.diff), /"appliedAt":"2024-01-01T00:00:00.000Z"/);
  });

  it('duplicate approval decisions fail safely via conditional updates', async () => {
    const prisma = {
      workspace: { findUnique: async () => baseWorkspace() },
      agentRun: { findUnique: async () => baseRun() },
      approval: {
        findUnique: async () => ap('ap-1', fc('fc-1', 'a.ts'), 'PENDING'),
      },
      $transaction: async (fn: (tx: unknown) => Promise<unknown>) => {
        const tx = {
          approval: {
            updateMany: async () => ({ count: 0 }),
            findUnique: async () => ap('ap-1', fc('fc-1', 'a.ts'), 'APPROVED'),
          },
          agentRun: {
            updateMany: async () => ({ count: 1 }),
            findUnique: async () => baseRun(),
          },
          task: { update: async () => ({}) },
        };
        return fn(tx);
      },
    } as unknown as PrismaService;

    const service = new FileChangeApprovalsService(prisma, {} as AiEngineClient);
    await assert.rejects(
      () => service.approveFileChange('w1', 'run-1', 'ap-1'),
      (error: unknown) =>
        error instanceof BadRequestException && /no longer PENDING/i.test(String(error.message)),
    );
    await assert.rejects(
      () => service.rejectFileChange('w1', 'run-1', 'ap-1', {}),
      (error: unknown) =>
        error instanceof BadRequestException && /no longer PENDING/i.test(String(error.message)),
    );
  });

  it('applying one file keeps WAITING_APPROVAL and never resumes the graph', async () => {
    let resumeCalls = 0;
    const file = fc('fc-A', 'a.ts');
    const prisma = {
      workspace: { findUnique: async () => baseWorkspace() },
      agentRun: { findUnique: async () => baseRun() },
      approval: { findUnique: async () => ap('ap-A', file, 'APPROVED') },
      fileChange: { findUnique: async () => file },
      $transaction: async (fn: (tx: unknown) => Promise<unknown>) => {
        const tx = {
          fileChange: {
            findUnique: async () => file,
            update: async () => ({}),
          },
          agentRun: {
            updateMany: async ({ data }: { data: Record<string, unknown> }) => {
              assert.equal(data.status, 'WAITING_APPROVAL');
              assert.equal(data.completedAt, null);
              return { count: 1 };
            },
            findUnique: async () => baseRun(),
          },
          task: { update: async () => ({}) },
        };
        return fn(tx);
      },
    } as unknown as PrismaService;

    const service = new FileChangeApprovalsService(prisma, {
      applyWorkspaceFileChange: async () => ({
        success: true,
        filePath: 'a.ts',
        changeType: 'MODIFY',
        bytesWritten: 6,
        previousContentBytes: 6,
      }),
      resumeAgentPlan: async () => {
        resumeCalls += 1;
        throw new Error('apply must not resume');
      },
    } as unknown as AiEngineClient);

    const result = await service.applyApprovedFileChange('w1', 'run-1', 'ap-A');
    assert.equal(result.agentRunStatus, 'WAITING_APPROVAL');
    assert.equal(resumeCalls, 0);
  });
});
