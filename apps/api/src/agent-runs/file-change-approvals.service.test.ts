import assert from 'node:assert/strict';
import { BadRequestException, NotFoundException } from '@nestjs/common';
import { before, describe, it } from 'node:test';
import {
  AiEngineClient,
  AiEngineRequestError,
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
  const status = (overrides.status as string | undefined) ?? 'SUCCEEDED';
  const waiting = status === 'WAITING_APPROVAL';
  return {
    id: 'run-1',
    taskId: 'task-1',
    status: 'SUCCEEDED',
    // WAITING_APPROVAL mocks default to a COMPLETE single-file batch so existing
    // approve/apply/resume regressions keep working under C4A guards.
    proposalPersistenceStatus: waiting ? 'COMPLETE' : 'NONE',
    proposalIntendedCount: waiting ? 1 : null,
    proposalPersistedCount: waiting ? 1 : 0,
    task: { id: 'task-1', workspaceId: 'w1' },
    ...overrides,
  };
}

function linkedFileChange(overrides: Record<string, unknown> = {}) {
  return {
    id: 'fc-1',
    agentRunId: 'run-1',
    workspaceId: 'w1',
    path: 'src/app.ts',
    changeType: 'MODIFY',
    diff: JSON.stringify({
      summary: 'MODIFY src/app.ts',
      proposedContent: 'new\n',
      proposedContentBytes: 4,
      currentContentBytes: 4,
      currentContent: 'old\n',
      appliedAt: null,
    }),
    createdAt: new Date('2024-01-01T00:00:00.000Z'),
    ...overrides,
  };
}

function linkedApproval(
  fileChange: ReturnType<typeof linkedFileChange> | null,
  overrides: Record<string, unknown> = {},
) {
  return {
    id: 'ap-1',
    agentRunId: 'run-1',
    fileChangeId: fileChange?.id ?? null,
    status: 'APPROVED',
    reason: null,
    decidedAt: new Date('2024-01-02T00:00:00.000Z'),
    createdAt: new Date('2024-01-01T00:00:00.000Z'),
    fileChange,
    ...overrides,
  };
}

/** Resume batch lookup — returns the same rows findUnique would load. */
function approvalFindMany(...rows: ReturnType<typeof linkedApproval>[]) {
  return async () => rows;
}

describe('FileChangeApprovalsService', () => {
  it('creates FileChange + PENDING Approval and sets WAITING_APPROVAL', async () => {
    const created: { fileChange?: unknown; approval?: unknown; agentRun?: unknown } = {};
    let proposeCalls = 0;
    const runState = baseRun({
      status: 'RUNNING',
      proposalPersistenceStatus: 'NONE',
      proposalIntendedCount: null,
      proposalPersistedCount: 0,
    });

    const prisma = {
      workspace: {
        findUnique: async () => baseWorkspace(),
      },
      agentRun: {
        findUnique: async () => runState,
        update: async ({ data }: { data: unknown }) => {
          created.agentRun = data;
          return {};
        },
      },
      approval: {
        findFirst: async () => null,
      },
      $transaction: async (fn: (tx: unknown) => Promise<unknown>) => {
        const tx = {
          fileChange: {
            findFirst: async () => null,
            create: async ({ data }: { data: Record<string, unknown> }) => {
              created.fileChange = data;
              return {
                id: 'fc-1',
                path: data.path,
                changeType: data.changeType,
                diff: data.diff,
                createdAt: new Date('2024-01-01T00:00:00.000Z'),
              };
            },
          },
          approval: {
            create: async ({ data }: { data: Record<string, unknown> }) => {
              created.approval = data;
              return {
                id: 'ap-1',
                status: data.status,
                reason: null,
                decidedAt: null,
                createdAt: new Date('2024-01-01T00:00:00.000Z'),
                fileChangeId: data.fileChangeId,
              };
            },
          },
          agentRun: {
            findUnique: async () => runState,
            update: async ({ data }: { data: Record<string, unknown> }) => {
              created.agentRun = data;
              Object.assign(runState, data);
              return { ...runState };
            },
          },
          task: {
            update: async () => ({}),
          },
        };
        return fn(tx);
      },
    } as unknown as PrismaService;

    const aiEngine = {
      proposeWorkspaceFileChange: async () => {
        proposeCalls += 1;
        return {
          valid: true,
          filePath: 'src/app.ts',
          changeType: 'MODIFY',
          workspaceId: 'w1',
          proposedContent: 'export const a = 2;\n',
          proposedContentBytes: 20,
          currentContent: 'export const a = 1;\n',
          currentContentBytes: 19,
          diff: 'MODIFY src/app.ts (19 → 20 bytes)',
        };
      },
    } as unknown as AiEngineClient;

    const service = new FileChangeApprovalsService(prisma, aiEngine);
    const result = await service.proposeFileChange('w1', 'run-1', {
      filePath: 'src/app.ts',
      changeType: 'MODIFY',
      proposedContent: 'export const a = 2;\n',
      proposalIntendedCount: 1,
    });

    assert.equal(proposeCalls, 1);
    assert.equal(result.agentRunStatus, 'WAITING_APPROVAL');
    assert.equal(result.approval.status, 'PENDING');
    assert.equal(result.fileChange.path, 'src/app.ts');
    assert.equal(result.fileChange.changeType, 'MODIFY');
    assert.equal((created.approval as { status: string }).status, 'PENDING');
    assert.equal((created.approval as { fileChangeId: string }).fileChangeId, 'fc-1');
    assert.equal((created.agentRun as { status: string }).status, 'WAITING_APPROVAL');
    assert.equal(
      (created.agentRun as { proposalPersistenceStatus: string }).proposalPersistenceStatus,
      'IN_PROGRESS',
    );
    assert.equal((created.agentRun as { proposalIntendedCount: number }).proposalIntendedCount, 1);
    assert.equal((created.agentRun as { proposalPersistedCount: number }).proposalPersistedCount, 1);
    assert.equal(result.proposalPersistence.status, 'IN_PROGRESS');
    assert.equal((created.fileChange as { path: string }).path, 'src/app.ts');
    // Response must not leak full proposed content.
    assert.equal('proposedContent' in result.fileChange, false);
  });

  it('retrieves pending approval metadata without file bodies', async () => {
    const prisma = {
      workspace: {
        findUnique: async () => baseWorkspace(),
      },
      agentRun: {
        findUnique: async () => baseRun({ status: 'WAITING_APPROVAL' }),
      },
      approval: {
        findMany: async () => [
          linkedApproval(
            linkedFileChange({
              diff: JSON.stringify({
                summary: 'MODIFY src/app.ts (19 → 20 bytes)',
                proposedContent: 'SECRET_SHOULD_NOT_LEAK',
                proposedContentBytes: 20,
                currentContentBytes: 19,
              }),
            }),
            {
              status: 'PENDING',
              decidedAt: null,
            },
          ),
        ],
      },
    } as unknown as PrismaService;

    const service = new FileChangeApprovalsService(prisma, {} as AiEngineClient);
    const result = await service.getPendingApproval('w1', 'run-1');

    assert.equal(result.agentRunStatus, 'WAITING_APPROVAL');
    assert.equal(result.approval?.status, 'PENDING');
    assert.equal(result.approval?.fileChangeId, 'fc-1');
    assert.equal(result.approvals.length, 1);
    assert.equal(result.approvals[0]?.fileChange?.id, 'fc-1');
    assert.equal(result.batch.status, 'PENDING');
    assert.equal(result.fileChanges[0]?.diffSummary, 'MODIFY src/app.ts (19 → 20 bytes)');
    assert.equal(result.fileChanges[0]?.proposedContentBytes, 20);
    // proposedContent / currentContent must not appear as API fields.
    assert.equal('proposedContent' in (result.fileChanges[0] as object), false);
    assert.equal('currentContent' in (result.fileChanges[0] as object), false);
    // Legacy payloads without unifiedDiff must not reconstruct full bodies into the response.
    assert.equal(JSON.stringify(result).includes('SECRET_SHOULD_NOT_LEAK'), false);
  });

  it('approves PENDING → APPROVED without applying files', async () => {
    let aiCalls = 0;
    const updates: unknown[] = [];

    const prisma = {
      workspace: {
        findUnique: async () => baseWorkspace(),
      },
      agentRun: {
        findUnique: async () => baseRun({ status: 'WAITING_APPROVAL' }),
      },
      approval: {
        findUnique: async () => ({
          id: 'ap-1',
          agentRunId: 'run-1',
          fileChangeId: 'fc-1',
          status: 'PENDING',
          reason: null,
          decidedAt: null,
          createdAt: new Date('2024-01-01T00:00:00.000Z'),
        }),
      },
      $transaction: async (fn: (tx: unknown) => Promise<unknown>) => {
        const tx = {
          approval: {
            updateMany: async ({ data }: { data: Record<string, unknown> }) => {
              updates.push({ type: 'approval', data });
              return { count: 1 };
            },
            findUnique: async () => ({
              id: 'ap-1',
              fileChangeId: 'fc-1',
              status: 'APPROVED',
              reason: null,
              decidedAt: new Date('2024-01-02T00:00:00.000Z'),
              createdAt: new Date('2024-01-01T00:00:00.000Z'),
            }),
          },
          agentRun: {
            updateMany: async ({ data }: { data: Record<string, unknown> }) => {
              updates.push({ type: 'agentRun', data });
              return { count: 1 };
            },
            findUnique: async () => baseRun({ status: 'WAITING_APPROVAL' }),
          },
        };
        return fn(tx);
      },
    } as unknown as PrismaService;

    const aiEngine = {
      proposeWorkspaceFileChange: async () => {
        aiCalls += 1;
        throw new Error('should not be called');
      },
      applyWorkspaceFileChange: async () => {
        aiCalls += 1;
        throw new Error('apply must not exist yet');
      },
    } as unknown as AiEngineClient;

    const service = new FileChangeApprovalsService(prisma, aiEngine);
    const result = await service.approveFileChange('w1', 'run-1', 'ap-1');

    assert.equal(result.approval.status, 'APPROVED');
    assert.ok(result.approval.decidedAt);
    assert.equal(result.agentRunStatus, 'WAITING_APPROVAL');
    assert.equal(aiCalls, 0);
    assert.ok(updates.some((item) => (item as { type: string }).type === 'approval'));
  });

  it('rejects PENDING → REJECTED and cancels the agent run', async () => {
    const updates: Array<{ type: string; data: Record<string, unknown> }> = [];

    const prisma = {
      workspace: {
        findUnique: async () => baseWorkspace(),
      },
      agentRun: {
        findUnique: async () => baseRun({ status: 'WAITING_APPROVAL' }),
      },
      approval: {
        findUnique: async () => ({
          id: 'ap-1',
          agentRunId: 'run-1',
          fileChangeId: 'fc-1',
          status: 'PENDING',
          reason: null,
          decidedAt: null,
          createdAt: new Date('2024-01-01T00:00:00.000Z'),
        }),
      },
      $transaction: async (fn: (tx: unknown) => Promise<unknown>) => {
        const tx = {
          approval: {
            updateMany: async ({ data }: { data: Record<string, unknown> }) => {
              updates.push({ type: 'approval', data });
              return { count: 1 };
            },
            findUnique: async () => ({
              id: 'ap-1',
              fileChangeId: 'fc-1',
              status: 'REJECTED',
              reason: 'Not wanted',
              decidedAt: new Date('2024-01-02T00:00:00.000Z'),
              createdAt: new Date('2024-01-01T00:00:00.000Z'),
            }),
          },
          agentRun: {
            updateMany: async ({ data }: { data: Record<string, unknown> }) => {
              updates.push({ type: 'agentRun', data });
              return { count: 1 };
            },
            findUnique: async () => baseRun({ status: 'WAITING_APPROVAL' }),
          },
          task: {
            update: async ({ data }: { data: Record<string, unknown> }) => {
              updates.push({ type: 'task', data });
              return {};
            },
          },
        };
        return fn(tx);
      },
    } as unknown as PrismaService;

    const service = new FileChangeApprovalsService(prisma, {} as AiEngineClient);
    const result = await service.rejectFileChange('w1', 'run-1', 'ap-1', {
      reason: 'Not wanted',
    });

    assert.equal(result.approval.status, 'REJECTED');
    assert.equal(result.approval.reason, 'Not wanted');
    assert.equal(result.agentRunStatus, 'CANCELLED');
    assert.equal(
      updates.find((item) => item.type === 'agentRun')?.data.status,
      'CANCELLED',
    );
  });

  it('rejects deciding an already-decided approval', async () => {
    const prisma = {
      workspace: {
        findUnique: async () => baseWorkspace(),
      },
      agentRun: {
        findUnique: async () => baseRun({ status: 'WAITING_APPROVAL' }),
      },
      approval: {
        findUnique: async () => ({
          id: 'ap-1',
          agentRunId: 'run-1',
          status: 'APPROVED',
          reason: null,
          decidedAt: new Date('2024-01-02T00:00:00.000Z'),
          createdAt: new Date('2024-01-01T00:00:00.000Z'),
        }),
      },
    } as unknown as PrismaService;

    const service = new FileChangeApprovalsService(prisma, {} as AiEngineClient);
    await assert.rejects(
      () => service.approveFileChange('w1', 'run-1', 'ap-1'),
      (error: unknown) => error instanceof BadRequestException,
    );
    await assert.rejects(
      () => service.rejectFileChange('w1', 'run-1', 'ap-1', {}),
      (error: unknown) => error instanceof BadRequestException,
    );
  });

  it('rejects wrong AgentRun/workspace relationships', async () => {
    const prisma = {
      workspace: {
        findUnique: async ({ where }: { where: { id: string } }) =>
          where.id === 'w1' ? baseWorkspace() : where.id === 'w2' ? { ...baseWorkspace(), id: 'w2' } : null,
      },
      agentRun: {
        findUnique: async () => baseRun({ status: 'WAITING_APPROVAL' }), // task.workspaceId = w1
      },
      approval: {
        findUnique: async () => ({
          id: 'ap-1',
          agentRunId: 'run-OTHER',
          status: 'PENDING',
          reason: null,
          decidedAt: null,
          createdAt: new Date('2024-01-01T00:00:00.000Z'),
        }),
      },
    } as unknown as PrismaService;

    const service = new FileChangeApprovalsService(prisma, {} as AiEngineClient);

    await assert.rejects(
      () =>
        service.proposeFileChange('w2', 'run-1', {
          filePath: 'a.ts',
          changeType: 'CREATE',
          proposedContent: 'x',
          proposalIntendedCount: 1,
        }),
      (error: unknown) => error instanceof NotFoundException,
    );

    await assert.rejects(
      () => service.approveFileChange('w1', 'run-1', 'ap-1'),
      (error: unknown) => error instanceof NotFoundException,
    );
  });

  it('does not mutate the filesystem on approve or reject', async () => {
    const fsTouch = { called: false };
    const prismaApprove = {
      workspace: { findUnique: async () => baseWorkspace() },
      agentRun: {
        findUnique: async () => baseRun({ status: 'WAITING_APPROVAL' }),
      },
      approval: {
        findUnique: async () => ({
          id: 'ap-1',
          agentRunId: 'run-1',
          fileChangeId: 'fc-1',
          status: 'PENDING',
          reason: null,
          decidedAt: null,
          createdAt: new Date('2024-01-01T00:00:00.000Z'),
        }),
      },
      $transaction: async (fn: (tx: unknown) => Promise<unknown>) => {
        const tx = {
          approval: {
            updateMany: async ({ data }: { data: Record<string, unknown> }) => ({
              count: 1,
              data,
            }),
            findUnique: async () => ({
              id: 'ap-1',
              fileChangeId: 'fc-1',
              status: 'APPROVED',
              reason: null,
              decidedAt: new Date('2024-01-02T00:00:00.000Z'),
              createdAt: new Date('2024-01-01T00:00:00.000Z'),
            }),
          },
          agentRun: {
            updateMany: async () => ({ count: 1 }),
            findUnique: async () => baseRun({ status: 'WAITING_APPROVAL' }),
          },
          task: { update: async () => ({}) },
        };
        return fn(tx);
      },
    } as unknown as PrismaService;

    const aiEngine = new Proxy(
      {},
      {
        get: () => {
          fsTouch.called = true;
          return async () => {
            throw new Error('AI engine FS must not be called');
          };
        },
      },
    ) as unknown as AiEngineClient;

    const service = new FileChangeApprovalsService(prismaApprove, aiEngine);
    await service.approveFileChange('w1', 'run-1', 'ap-1');
    assert.equal(fsTouch.called, false);

    fsTouch.called = false;
    await service.rejectFileChange('w1', 'run-1', 'ap-1', { reason: 'nope' });
    assert.equal(fsTouch.called, false);
  });

  it('applies an APPROVED approval without finishing the LangGraph run', async () => {
    const dbUpdates: Array<{ type: string; data: Record<string, unknown> }> = [];
    let applyCalls = 0;
    const fc = linkedFileChange({
      diff: JSON.stringify({
        summary: 'MODIFY src/app.ts',
        proposedContent: 'new\n',
        proposedContentBytes: 4,
        currentContentBytes: 4,
        currentContent: 'old\n',
        appliedAt: null,
      }),
    });

    const prisma = {
      workspace: { findUnique: async () => baseWorkspace() },
      agentRun: {
        findUnique: async () => baseRun({ status: 'WAITING_APPROVAL' }),
      },
      approval: {
        findUnique: async () => linkedApproval(fc),
      },
      fileChange: {
        findUnique: async () => fc,
      },
      $transaction: async (fn: (tx: unknown) => Promise<unknown>) => {
        const tx = {
          fileChange: {
            findUnique: async () => fc,
            update: async ({ data }: { data: Record<string, unknown> }) => {
              dbUpdates.push({ type: 'fileChange', data });
              return {};
            },
          },
          agentRun: {
            updateMany: async ({ data }: { data: Record<string, unknown> }) => {
              dbUpdates.push({ type: 'agentRun', data });
              return { count: 1 };
            },
            findUnique: async () => baseRun({ status: 'WAITING_APPROVAL' }),
          },
          task: {
            update: async ({ data }: { data: Record<string, unknown> }) => {
              dbUpdates.push({ type: 'task', data });
              return {};
            },
          },
        };
        return fn(tx);
      },
    } as unknown as PrismaService;

    const aiEngine = {
      applyWorkspaceFileChange: async (request: {
        filePath: string;
        changeType: string;
        expectedCurrentContent?: string | null;
      }) => {
        applyCalls += 1;
        assert.equal(request.filePath, 'src/app.ts');
        assert.equal(request.changeType, 'MODIFY');
        assert.equal(request.expectedCurrentContent, 'old\n');
        return {
          success: true,
          filePath: 'src/app.ts',
          changeType: 'MODIFY',
          bytesWritten: 4,
          previousContentBytes: 4,
        };
      },
    } as unknown as AiEngineClient;

    const service = new FileChangeApprovalsService(prisma, aiEngine);
    const result = await service.applyApprovedFileChange('w1', 'run-1', 'ap-1');

    assert.equal(applyCalls, 1);
    assert.equal(result.agentRunStatus, 'WAITING_APPROVAL');
    assert.equal(result.apply.bytesWritten, 4);
    assert.equal(
      dbUpdates.find((item) => item.type === 'agentRun')?.data.status,
      'WAITING_APPROVAL',
    );
    assert.equal(dbUpdates.find((item) => item.type === 'agentRun')?.data.completedAt, null);
    assert.equal(dbUpdates.find((item) => item.type === 'task')?.data.status, 'IN_PROGRESS');
    const diff = String(dbUpdates.find((item) => item.type === 'fileChange')?.data.diff ?? '');
    assert.match(diff, /appliedAt/);
  });

  it('rejects apply for PENDING and REJECTED approvals', async () => {
    const makePrisma = (status: string) =>
      ({
        workspace: { findUnique: async () => baseWorkspace() },
        agentRun: {
          findUnique: async () => baseRun({ status: 'WAITING_APPROVAL' }),
        },
        approval: {
          findUnique: async () => ({
            id: 'ap-1',
            agentRunId: 'run-1',
            status,
            reason: null,
            decidedAt: status === 'PENDING' ? null : new Date(),
            createdAt: new Date('2024-01-01T00:00:00.000Z'),
          }),
        },
      }) as unknown as PrismaService;

    const aiEngine = {
      applyWorkspaceFileChange: async () => {
        throw new Error('must not apply');
      },
    } as unknown as AiEngineClient;

    const pendingService = new FileChangeApprovalsService(makePrisma('PENDING'), aiEngine);
    await assert.rejects(
      () => pendingService.applyApprovedFileChange('w1', 'run-1', 'ap-1'),
      (error: unknown) => error instanceof BadRequestException,
    );

    const rejectedService = new FileChangeApprovalsService(makePrisma('REJECTED'), aiEngine);
    await assert.rejects(
      () => rejectedService.applyApprovedFileChange('w1', 'run-1', 'ap-1'),
      (error: unknown) => error instanceof BadRequestException,
    );
  });

  it('rejects apply for wrong workspace / agent run / missing FileChange', async () => {
    const prismaWrongRun = {
      workspace: {
        findUnique: async ({ where }: { where: { id: string } }) =>
          where.id === 'w2' ? { ...baseWorkspace(), id: 'w2' } : baseWorkspace(),
      },
      agentRun: {
        findUnique: async () => baseRun({ status: 'WAITING_APPROVAL' }),
      },
    } as unknown as PrismaService;

    const serviceWrong = new FileChangeApprovalsService(prismaWrongRun, {} as AiEngineClient);
    await assert.rejects(
      () => serviceWrong.applyApprovedFileChange('w2', 'run-1', 'ap-1'),
      (error: unknown) => error instanceof NotFoundException,
    );

    const prismaMissingFc = {
      workspace: { findUnique: async () => baseWorkspace() },
      agentRun: {
        findUnique: async () => baseRun({ status: 'WAITING_APPROVAL' }),
      },
      approval: {
        findUnique: async () => linkedApproval(null),
      },
    } as unknown as PrismaService;

    const serviceMissing = new FileChangeApprovalsService(prismaMissingFc, {
      applyWorkspaceFileChange: async () => {
        throw new Error('must not apply');
      },
    } as unknown as AiEngineClient);

    await assert.rejects(
      () => serviceMissing.applyApprovedFileChange('w1', 'run-1', 'ap-1'),
      (error: unknown) => error instanceof BadRequestException,
    );

    const prismaWrongApproval = {
      workspace: { findUnique: async () => baseWorkspace() },
      agentRun: {
        findUnique: async () => baseRun({ status: 'WAITING_APPROVAL' }),
      },
      approval: {
        findUnique: async () => ({
          id: 'ap-1',
          agentRunId: 'run-OTHER',
          status: 'APPROVED',
          reason: null,
          decidedAt: new Date(),
          createdAt: new Date(),
        }),
      },
    } as unknown as PrismaService;

    const serviceApproval = new FileChangeApprovalsService(
      prismaWrongApproval,
      {} as AiEngineClient,
    );
    await assert.rejects(
      () => serviceApproval.applyApprovedFileChange('w1', 'run-1', 'ap-1'),
      (error: unknown) => error instanceof NotFoundException,
    );
  });

  it('does not mark the run successful when the AI engine apply fails', async () => {
    const dbUpdates: unknown[] = [];
    const fc = linkedFileChange({
      path: 'a.ts',
      changeType: 'CREATE',
      diff: JSON.stringify({
        summary: 'CREATE a.ts',
        proposedContent: 'x\n',
        proposedContentBytes: 2,
        currentContentBytes: null,
        currentContent: null,
        appliedAt: null,
      }),
    });
    const prisma = {
      workspace: { findUnique: async () => baseWorkspace() },
      agentRun: {
        findUnique: async () => baseRun({ status: 'WAITING_APPROVAL' }),
      },
      approval: {
        findUnique: async () => linkedApproval(fc),
      },
      fileChange: {
        findUnique: async () => fc,
      },
      $transaction: async () => {
        dbUpdates.push('transaction');
      },
    } as unknown as PrismaService;

    const { AiEngineRequestError } = await import('../ai-engine/ai-engine.client');
    const aiEngine = {
      applyWorkspaceFileChange: async () => {
        throw new AiEngineRequestError('disk failed', 500);
      },
    } as unknown as AiEngineClient;

    const service = new FileChangeApprovalsService(prisma, aiEngine);
    await assert.rejects(() => service.applyApprovedFileChange('w1', 'run-1', 'ap-1'));
    assert.equal(dbUpdates.length, 0);
  });

  it('rejects a repeated apply', async () => {
    const prisma = {
      workspace: { findUnique: async () => baseWorkspace() },
      agentRun: {
        findUnique: async () => baseRun({ status: 'SUCCEEDED' }),
      },
      approval: {
        findUnique: async () => ({
          id: 'ap-1',
          agentRunId: 'run-1',
          status: 'APPROVED',
          reason: null,
          decidedAt: new Date(),
          createdAt: new Date(),
        }),
      },
    } as unknown as PrismaService;

    const aiEngine = {
      applyWorkspaceFileChange: async () => {
        throw new Error('must not apply twice');
      },
    } as unknown as AiEngineClient;

    const service = new FileChangeApprovalsService(prisma, aiEngine);
    await assert.rejects(
      () => service.applyApprovedFileChange('w1', 'run-1', 'ap-1'),
      (error: unknown) => error instanceof BadRequestException,
    );
  });

  it('rolls back an applied approval and records rolledBackAt', async () => {
    let rollbackCalls = 0;
    let updatedDiff = '';
    const fc = linkedFileChange({
      path: 'a.ts',
      changeType: 'MODIFY',
      diff: JSON.stringify({
        summary: 'MODIFY a.ts',
        unifiedDiff: '--- a/a.ts\n+++ b/a.ts\n@@ -1,1 +1,1 @@\n-old\n+new\n',
        proposedContent: 'new\n',
        proposedContentBytes: 4,
        currentContentBytes: 4,
        currentContent: 'old\n',
        backup: { type: 'CONTENT', content: 'old\n' },
        appliedAt: '2024-01-02T00:00:00.000Z',
        rolledBackAt: null,
      }),
    });

    const prisma = {
      workspace: { findUnique: async () => baseWorkspace() },
      agentRun: {
        findUnique: async () => baseRun({ status: 'SUCCEEDED' }),
      },
      approval: {
        findUnique: async () => linkedApproval(fc),
      },
      $transaction: async (fn: (tx: unknown) => Promise<unknown>) => {
        const tx = {
          fileChange: {
            findUnique: async () => fc,
            update: async ({ data }: { data: { diff: string } }) => {
              updatedDiff = data.diff;
              return {};
            },
          },
        };
        return fn(tx);
      },
    } as unknown as PrismaService;

    const aiEngine = {
      rollbackWorkspaceFileChange: async (request: {
        changeType: string;
        expectedAppliedContent: string;
        restoreContent?: string | null;
      }) => {
        rollbackCalls += 1;
        assert.equal(request.changeType, 'MODIFY');
        assert.equal(request.expectedAppliedContent, 'new\n');
        assert.equal(request.restoreContent, 'old\n');
        return {
          success: true,
          filePath: 'a.ts',
          changeType: 'MODIFY',
          action: 'RESTORED',
        };
      },
    } as unknown as AiEngineClient;

    const service = new FileChangeApprovalsService(prisma, aiEngine);
    const result = await service.rollbackAppliedFileChange('w1', 'run-1', 'ap-1');

    assert.equal(rollbackCalls, 1);
    assert.equal(result.agentRunStatus, 'SUCCEEDED');
    assert.equal(result.approval.status, 'APPROVED');
    assert.equal(result.rollback.action, 'RESTORED');
    assert.ok(result.fileChange.rolledBackAt);
    assert.match(updatedDiff, /rolledBackAt/);
  });

  it('rejects rollback for PENDING/REJECTED/not-applied/already-rolled-back', async () => {
    const aiEngine = {
      rollbackWorkspaceFileChange: async () => {
        throw new Error('must not rollback');
      },
    } as unknown as AiEngineClient;

    const pending = new FileChangeApprovalsService(
      {
        workspace: { findUnique: async () => baseWorkspace() },
        agentRun: { findUnique: async () => baseRun({ status: 'WAITING_APPROVAL' }) },
        approval: {
          findUnique: async () => ({
            id: 'ap-1',
            agentRunId: 'run-1',
            status: 'PENDING',
            reason: null,
            decidedAt: null,
            createdAt: new Date(),
          }),
        },
      } as unknown as PrismaService,
      aiEngine,
    );
    await assert.rejects(
      () => pending.rollbackAppliedFileChange('w1', 'run-1', 'ap-1'),
      (error: unknown) => error instanceof BadRequestException,
    );

    const rejected = new FileChangeApprovalsService(
      {
        workspace: { findUnique: async () => baseWorkspace() },
        agentRun: { findUnique: async () => baseRun({ status: 'CANCELLED' }) },
        approval: {
          findUnique: async () => ({
            id: 'ap-1',
            agentRunId: 'run-1',
            status: 'REJECTED',
            reason: 'no',
            decidedAt: new Date(),
            createdAt: new Date(),
          }),
        },
      } as unknown as PrismaService,
      aiEngine,
    );
    await assert.rejects(
      () => rejected.rollbackAppliedFileChange('w1', 'run-1', 'ap-1'),
      (error: unknown) => error instanceof BadRequestException,
    );

    const notApplied = new FileChangeApprovalsService(
      {
        workspace: { findUnique: async () => baseWorkspace() },
        agentRun: { findUnique: async () => baseRun({ status: 'WAITING_APPROVAL' }) },
        approval: {
          findUnique: async () =>
            linkedApproval(
              linkedFileChange({
                path: 'a.ts',
                changeType: 'CREATE',
                diff: JSON.stringify({
                  summary: 'CREATE a.ts',
                  proposedContent: 'x\n',
                  proposedContentBytes: 2,
                  currentContentBytes: null,
                  currentContent: null,
                  backup: { type: 'NON_EXISTENT' },
                  appliedAt: null,
                }),
              }),
            ),
        },
      } as unknown as PrismaService,
      aiEngine,
    );
    await assert.rejects(
      () => notApplied.rollbackAppliedFileChange('w1', 'run-1', 'ap-1'),
      (error: unknown) => error instanceof BadRequestException,
    );

    const already = new FileChangeApprovalsService(
      {
        workspace: { findUnique: async () => baseWorkspace() },
        agentRun: { findUnique: async () => baseRun({ status: 'SUCCEEDED' }) },
        approval: {
          findUnique: async () =>
            linkedApproval(
              linkedFileChange({
                path: 'a.ts',
                changeType: 'CREATE',
                diff: JSON.stringify({
                  summary: 'CREATE a.ts',
                  proposedContent: 'x\n',
                  proposedContentBytes: 2,
                  currentContentBytes: null,
                  currentContent: null,
                  backup: { type: 'NON_EXISTENT' },
                  appliedAt: '2024-01-02T00:00:00.000Z',
                  rolledBackAt: '2024-01-03T00:00:00.000Z',
                }),
              }),
            ),
        },
      } as unknown as PrismaService,
      aiEngine,
    );
    await assert.rejects(
      () => already.rollbackAppliedFileChange('w1', 'run-1', 'ap-1'),
      (error: unknown) => error instanceof BadRequestException,
    );
  });

  it('rejects rollback for wrong workspace / missing FileChange', async () => {
    const serviceWrong = new FileChangeApprovalsService(
      {
        workspace: {
          findUnique: async ({ where }: { where: { id: string } }) =>
            where.id === 'w2' ? { ...baseWorkspace(), id: 'w2' } : baseWorkspace(),
        },
        agentRun: {
          findUnique: async () => baseRun({ status: 'SUCCEEDED' }),
        },
      } as unknown as PrismaService,
      {} as AiEngineClient,
    );
    await assert.rejects(
      () => serviceWrong.rollbackAppliedFileChange('w2', 'run-1', 'ap-1'),
      (error: unknown) => error instanceof NotFoundException,
    );

    const serviceMissing = new FileChangeApprovalsService(
      {
        workspace: { findUnique: async () => baseWorkspace() },
        agentRun: { findUnique: async () => baseRun({ status: 'SUCCEEDED' }) },
        approval: {
          findUnique: async () => linkedApproval(null),
        },
      } as unknown as PrismaService,
      {
        rollbackWorkspaceFileChange: async () => {
          throw new Error('must not rollback');
        },
      } as unknown as AiEngineClient,
    );
    await assert.rejects(
      () => serviceMissing.rollbackAppliedFileChange('w1', 'run-1', 'ap-1'),
      (error: unknown) => error instanceof BadRequestException,
    );
  });

  it('does not record rollback metadata when the AI engine fails', async () => {
    let fileChangeUpdates = 0;
    const { AiEngineRequestError } = await import('../ai-engine/ai-engine.client');

    const prisma = {
      workspace: { findUnique: async () => baseWorkspace() },
      agentRun: { findUnique: async () => baseRun({ status: 'SUCCEEDED' }) },
      approval: {
        findUnique: async () =>
          linkedApproval(
            linkedFileChange({
              path: 'a.ts',
              changeType: 'CREATE',
              diff: JSON.stringify({
          summary: 'CREATE a.ts',
          proposedContent: 'x\n',
          proposedContentBytes: 2,
          currentContentBytes: null,
          currentContent: null,
          backup: { type: 'NON_EXISTENT' },
          appliedAt: '2024-01-02T00:00:00.000Z',
          rolledBackAt: null,
        }),
            }),
          ),
        findMany: async () => [
          linkedApproval(
            linkedFileChange({
              path: 'a.ts',
              changeType: 'CREATE',
              diff: JSON.stringify({
          summary: 'CREATE a.ts',
          proposedContent: 'x\n',
          proposedContentBytes: 2,
          currentContentBytes: null,
          currentContent: null,
          backup: { type: 'NON_EXISTENT' },
          appliedAt: '2024-01-02T00:00:00.000Z',
          rolledBackAt: null,
        }),
            }),
          ),
        ],
      },
      fileChange: {
        update: async () => {
          fileChangeUpdates += 1;
          return {};
        },
      },
    } as unknown as PrismaService;

    const aiEngine = {
      rollbackWorkspaceFileChange: async () => {
        throw new AiEngineRequestError('rollback failed', 500);
      },
    } as unknown as AiEngineClient;

    const service = new FileChangeApprovalsService(prisma, aiEngine);
    await assert.rejects(() => service.rollbackAppliedFileChange('w1', 'run-1', 'ap-1'));
    assert.equal(fileChangeUpdates, 0);
  });

  it('rejects resume for REJECTED approvals', async () => {
    const prisma = {
      workspace: { findUnique: async () => baseWorkspace() },
      agentRun: {
        findUnique: async () => baseRun({ status: 'WAITING_APPROVAL' }),
      },
      approval: {
        findUnique: async () => ({
          id: 'ap-1',
          agentRunId: 'run-1',
          status: 'REJECTED',
          reason: 'nope',
          decidedAt: new Date(),
          createdAt: new Date(),
        }),
      },
    } as unknown as PrismaService;

    const aiEngine = {
      resumeAgentPlan: async () => {
        throw new Error('must not resume rejected approval');
      },
    } as unknown as AiEngineClient;

    const service = new FileChangeApprovalsService(prisma, aiEngine);
    await assert.rejects(
      () => service.resumeAfterApply('w1', 'run-1', 'ap-1'),
      (error: unknown) =>
        error instanceof BadRequestException && /REJECTED/i.test(String(error.message)),
    );
  });

  it('rejects resume when apply has not persisted appliedAt', async () => {
    const approval = linkedApproval(
      linkedFileChange({
        path: 'a.ts',
        changeType: 'CREATE',
        diff: JSON.stringify({
          summary: 'CREATE a.ts',
          proposedContent: 'x\n',
          proposedContentBytes: 2,
          currentContentBytes: null,
          currentContent: null,
          backup: { type: 'NON_EXISTENT' },
          appliedAt: null,
        }),
      }),
    );
    const prisma = {
      workspace: { findUnique: async () => baseWorkspace() },
      agentRun: {
        findUnique: async () => baseRun({ status: 'WAITING_APPROVAL' }),
        updateMany: async () => {
          throw new Error('must not claim resume before apply');
        },
      },
      approval: {
        findUnique: async () => approval,
        findMany: approvalFindMany(approval),
      },
    } as unknown as PrismaService;

    const aiEngine = {
      resumeAgentPlan: async () => {
        throw new Error('must not resume before apply');
      },
    } as unknown as AiEngineClient;

    const service = new FileChangeApprovalsService(prisma, aiEngine);
    await assert.rejects(
      () => service.resumeAfterApply('w1', 'run-1', 'ap-1'),
      (error: unknown) =>
        error instanceof BadRequestException &&
        /successfully applied|batch/i.test(String(error.message)),
    );
  });

  it('rejects resume for already completed executions', async () => {
    const prisma = {
      workspace: { findUnique: async () => baseWorkspace() },
      agentRun: {
        findUnique: async () => baseRun({ status: 'SUCCEEDED' }),
      },
      approval: {
        findUnique: async () => ({
          id: 'ap-1',
          agentRunId: 'run-1',
          status: 'APPROVED',
          reason: null,
          decidedAt: new Date(),
          createdAt: new Date(),
        }),
      },
    } as unknown as PrismaService;

    const aiEngine = {
      resumeAgentPlan: async () => {
        throw new Error('must not resume completed run');
      },
    } as unknown as AiEngineClient;

    const service = new FileChangeApprovalsService(prisma, aiEngine);
    await assert.rejects(
      () => service.resumeAfterApply('w1', 'run-1', 'ap-1'),
      (error: unknown) =>
        error instanceof BadRequestException && /already completed/i.test(String(error.message)),
    );
  });

  it('rejects resume for FAILED agent runs', async () => {
    const prisma = {
      workspace: { findUnique: async () => baseWorkspace() },
      agentRun: {
        findUnique: async () => baseRun({ status: 'FAILED', completedAt: new Date() }),
      },
      approval: {
        findUnique: async () => ({
          id: 'ap-1',
          agentRunId: 'run-1',
          status: 'APPROVED',
          reason: null,
          decidedAt: new Date(),
          createdAt: new Date(),
        }),
      },
    } as unknown as PrismaService;

    const aiEngine = {
      resumeAgentPlan: async () => {
        throw new Error('must not resume FAILED run');
      },
    } as unknown as AiEngineClient;

    const service = new FileChangeApprovalsService(prisma, aiEngine);
    await assert.rejects(
      () => service.resumeAfterApply('w1', 'run-1', 'ap-1'),
      (error: unknown) =>
        error instanceof BadRequestException && /FAILED/i.test(String(error.message)),
    );
  });

  it('rejects resume for CANCELLED agent runs after rejection', async () => {
    const prisma = {
      workspace: { findUnique: async () => baseWorkspace() },
      agentRun: {
        findUnique: async () =>
          baseRun({ status: 'CANCELLED', completedAt: new Date(), error: 'Rejected by user' }),
      },
      approval: {
        findUnique: async () => ({
          id: 'ap-1',
          agentRunId: 'run-1',
          status: 'REJECTED',
          reason: 'Rejected by user',
          decidedAt: new Date(),
          createdAt: new Date(),
        }),
      },
    } as unknown as PrismaService;

    const aiEngine = {
      resumeAgentPlan: async () => {
        throw new Error('must not resume CANCELLED run');
      },
    } as unknown as AiEngineClient;

    const service = new FileChangeApprovalsService(prisma, aiEngine);
    await assert.rejects(
      () => service.resumeAfterApply('w1', 'run-1', 'ap-1'),
      (error: unknown) =>
        error instanceof BadRequestException && /CANCELLED/i.test(String(error.message)),
    );
  });

  it('rejects resume when approval belongs to another agent run', async () => {
    const prisma = {
      workspace: { findUnique: async () => baseWorkspace() },
      agentRun: {
        findUnique: async () => baseRun({ status: 'WAITING_APPROVAL' }),
      },
      approval: {
        findUnique: async () => ({
          id: 'ap-other',
          agentRunId: 'run-other',
          status: 'APPROVED',
          reason: null,
          decidedAt: new Date(),
          createdAt: new Date(),
        }),
      },
    } as unknown as PrismaService;

    const aiEngine = {
      resumeAgentPlan: async () => {
        throw new Error('must not resume with foreign approval');
      },
    } as unknown as AiEngineClient;

    const service = new FileChangeApprovalsService(prisma, aiEngine);
    await assert.rejects(
      () => service.resumeAfterApply('w1', 'run-1', 'ap-other'),
      (error: unknown) => error instanceof NotFoundException,
    );
  });

  it('rejects resume after rollback even when appliedAt remains set', async () => {
    const approval = linkedApproval(
      linkedFileChange({
        path: 'a.ts',
        changeType: 'CREATE',
        diff: JSON.stringify({
          summary: 'CREATE a.ts',
          proposedContent: 'x\n',
          proposedContentBytes: 2,
          currentContentBytes: null,
          currentContent: null,
          backup: { type: 'NON_EXISTENT' },
          appliedAt: '2024-01-02T00:00:00.000Z',
          rolledBackAt: '2024-01-03T00:00:00.000Z',
        }),
      }),
    );
    const prisma = {
      workspace: { findUnique: async () => baseWorkspace() },
      agentRun: {
        findUnique: async () => baseRun({ status: 'WAITING_APPROVAL' }),
        updateMany: async () => {
          throw new Error('must not claim resume after rollback');
        },
      },
      approval: {
        findUnique: async () => approval,
        findMany: approvalFindMany(approval),
      },
    } as unknown as PrismaService;

    const aiEngine = {
      resumeAgentPlan: async () => {
        throw new Error('must not resume after rollback');
      },
    } as unknown as AiEngineClient;

    const service = new FileChangeApprovalsService(prisma, aiEngine);
    await assert.rejects(
      () => service.resumeAfterApply('w1', 'run-1', 'ap-1'),
      (error: unknown) =>
        error instanceof BadRequestException && /rolled back/i.test(String(error.message)),
    );
  });

  it('rejects a second resume after the first succeeds', async () => {
    let runStatus: 'WAITING_APPROVAL' | 'RUNNING' | 'SUCCEEDED' = 'WAITING_APPROVAL';
    let resumeCalls = 0;
    const agentRunUpdates: Array<Record<string, unknown>> = [];

    const prisma = {
      workspace: { findUnique: async () => baseWorkspace() },
      agentRun: {
        findUnique: async () => baseRun({ status: runStatus }),
        updateMany: async ({
          where,
          data,
        }: {
          where: { id: string; status?: string };
          data: Record<string, unknown>;
        }) => {
          if (where.status && where.status !== runStatus) {
            return { count: 0 };
          }
          agentRunUpdates.push(data);
          runStatus = data.status as typeof runStatus;
          return { count: 1 };
        },
      },
      approval: {
        findUnique: async () =>
          linkedApproval(
            linkedFileChange({
              diff: JSON.stringify({
                summary: 'MODIFY src/app.ts',
                proposedContent: 'new\n',
                proposedContentBytes: 4,
                currentContentBytes: 4,
                currentContent: 'old\n',
                backup: { type: 'CONTENT', content: 'old\n' },
                appliedAt: '2024-01-02T00:00:00.000Z',
                rolledBackAt: null,
              }),
            }),
          ),
        findMany: async () => [
          linkedApproval(
            linkedFileChange({
              diff: JSON.stringify({
                summary: 'MODIFY src/app.ts',
                proposedContent: 'new\n',
                proposedContentBytes: 4,
                currentContentBytes: 4,
                currentContent: 'old\n',
                backup: { type: 'CONTENT', content: 'old\n' },
                appliedAt: '2024-01-02T00:00:00.000Z',
                rolledBackAt: null,
              }),
            }),
          ),
        ],
      },
      $transaction: async (fn: (tx: unknown) => Promise<unknown>) => {
        const tx = {
          agentStep: {
            findMany: async () => [{ stepIndex: 5 }],
            create: async () => ({}),
          },
          agentRun: {
            updateMany: async ({
              where,
              data,
            }: {
              where: { id: string; status?: string };
              data: Record<string, unknown>;
            }) => {
              if (where.status && where.status !== runStatus) {
                return { count: 0 };
              }
              agentRunUpdates.push(data);
              runStatus = data.status as typeof runStatus;
              return { count: 1 };
            },
          },
          task: {
            update: async () => ({}),
          },
        };
        return fn(tx);
      },
    } as unknown as PrismaService;

    const aiEngine = {
      resumeAgentPlan: async () => {
        resumeCalls += 1;
        return {
          executionId: 'run-1',
          workspaceId: 'w1',
          status: 'SUCCEEDED',
          userTask: 'task',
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
          proposedFileChange: {
            filePath: 'src/app.ts',
            changeType: 'MODIFY',
            proposedContentBytes: 4,
            fileChangeId: 'fc-1',
            approvalId: 'ap-1',
          },
          steps: [
            {
              stepIndex: 6,
              type: 'post_approval',
              name: 'Post Approval Continuation',
              status: 'SUCCEEDED',
            },
            {
              stepIndex: 7,
              type: 'final',
              name: 'Final Result',
              status: 'SUCCEEDED',
              output: { status: 'SUCCEEDED' },
            },
          ],
          errors: [],
        };
      },
    } as unknown as AiEngineClient;

    const service = new FileChangeApprovalsService(prisma, aiEngine);
    const first = await service.resumeAfterApply('w1', 'run-1', 'ap-1');
    assert.equal(first.agentRunStatus, 'SUCCEEDED');
    assert.equal(first.resumeAccepted, true);
    assert.equal(first.graphContinuationCompleted, true);
    assert.equal(resumeCalls, 1);

    await assert.rejects(
      () => service.resumeAfterApply('w1', 'run-1', 'ap-1'),
      (error: unknown) =>
        error instanceof BadRequestException && /already completed/i.test(String(error.message)),
    );
    assert.equal(resumeCalls, 1);
  });

  it('rejects concurrent resume when another resume already claimed RUNNING', async () => {
    let lookups = 0;
    const prisma = {
      workspace: { findUnique: async () => baseWorkspace() },
      agentRun: {
        findUnique: async () => {
          lookups += 1;
          // First lookup is loadScopedRun (WAITING_APPROVAL); post-claim re-read is RUNNING.
          return baseRun({
            status: lookups === 1 ? 'WAITING_APPROVAL' : 'RUNNING',
          });
        },
        updateMany: async () => ({ count: 0 }),
      },
      approval: {
        findUnique: async () =>
          linkedApproval(
            linkedFileChange({
              path: 'a.ts',
              changeType: 'CREATE',
              diff: JSON.stringify({
          summary: 'CREATE a.ts',
          proposedContent: 'x\n',
          proposedContentBytes: 2,
          currentContentBytes: null,
          currentContent: null,
          backup: { type: 'NON_EXISTENT' },
          appliedAt: '2024-01-02T00:00:00.000Z',
          rolledBackAt: null,
        }),
            }),
          ),
        findMany: async () => [
          linkedApproval(
            linkedFileChange({
              path: 'a.ts',
              changeType: 'CREATE',
              diff: JSON.stringify({
          summary: 'CREATE a.ts',
          proposedContent: 'x\n',
          proposedContentBytes: 2,
          currentContentBytes: null,
          currentContent: null,
          backup: { type: 'NON_EXISTENT' },
          appliedAt: '2024-01-02T00:00:00.000Z',
          rolledBackAt: null,
        }),
            }),
          ),
        ],
      },
    } as unknown as PrismaService;

    const aiEngine = {
      resumeAgentPlan: async () => {
        throw new Error('must not resume while another resume is in progress');
      },
    } as unknown as AiEngineClient;

    const service = new FileChangeApprovalsService(prisma, aiEngine);
    await assert.rejects(
      () => service.resumeAfterApply('w1', 'run-1', 'ap-1'),
      (error: unknown) =>
        error instanceof BadRequestException && /already in progress/i.test(String(error.message)),
    );
  });

  it('keeps WAITING_APPROVAL when LangGraph checkpoint is missing', async () => {
    const restoreUpdates: Array<Record<string, unknown>> = [];
    let resumeCalls = 0;

    const prisma = {
      workspace: { findUnique: async () => baseWorkspace() },
      agentRun: {
        findUnique: async () => baseRun({ status: 'WAITING_APPROVAL' }),
        updateMany: async ({ data }: { data: Record<string, unknown> }) => {
          if (data.status === 'RUNNING') {
            return { count: 1 };
          }
          restoreUpdates.push(data);
          return { count: 1 };
        },
      },
      approval: {
        findUnique: async () =>
          linkedApproval(
            linkedFileChange({
              path: 'a.ts',
              changeType: 'CREATE',
              diff: JSON.stringify({
          summary: 'CREATE a.ts',
          proposedContent: 'x\n',
          proposedContentBytes: 2,
          currentContentBytes: null,
          currentContent: null,
          backup: { type: 'NON_EXISTENT' },
          appliedAt: '2024-01-02T00:00:00.000Z',
          rolledBackAt: null,
        }),
            }),
          ),
        findMany: async () => [
          linkedApproval(
            linkedFileChange({
              path: 'a.ts',
              changeType: 'CREATE',
              diff: JSON.stringify({
          summary: 'CREATE a.ts',
          proposedContent: 'x\n',
          proposedContentBytes: 2,
          currentContentBytes: null,
          currentContent: null,
          backup: { type: 'NON_EXISTENT' },
          appliedAt: '2024-01-02T00:00:00.000Z',
          rolledBackAt: null,
        }),
            }),
          ),
        ],
      },
    } as unknown as PrismaService;

    const aiEngine = {
      resumeAgentPlan: async () => {
        resumeCalls += 1;
        throw new AiEngineRequestError(
          'No LangGraph checkpoint found for executionId run-1. Resume is recoverable: the AgentRun was not completed; diagnose or restore the checkpoint before retrying. A new graph execution from START will not be created.',
          400,
        );
      },
    } as unknown as AiEngineClient;

    const service = new FileChangeApprovalsService(prisma, aiEngine);
    await assert.rejects(
      () => service.resumeAfterApply('w1', 'run-1', 'ap-1'),
      (error: unknown) =>
        error instanceof BadRequestException && /checkpoint/i.test(String(error.message)),
    );
    assert.equal(resumeCalls, 1);
    assert.equal(restoreUpdates[0]?.status, 'WAITING_APPROVAL');
    assert.equal(restoreUpdates[0]?.completedAt, null);
    assert.match(String(restoreUpdates[0]?.error), /checkpoint/i);
  });

  it('keeps appliedAt and WAITING_APPROVAL when LangGraph resume throws', async () => {
    const restoreUpdates: Array<Record<string, unknown>> = [];

    const prisma = {
      workspace: { findUnique: async () => baseWorkspace() },
      agentRun: {
        findUnique: async () => baseRun({ status: 'WAITING_APPROVAL' }),
        updateMany: async ({ data }: { data: Record<string, unknown> }) => {
          if (data.status === 'RUNNING') {
            return { count: 1 };
          }
          restoreUpdates.push(data);
          return { count: 1 };
        },
      },
      approval: {
        findUnique: async () =>
          linkedApproval(
            linkedFileChange({
              path: 'a.ts',
              changeType: 'CREATE',
              diff: JSON.stringify({
          summary: 'CREATE a.ts',
          proposedContent: 'x\n',
          proposedContentBytes: 2,
          currentContentBytes: null,
          currentContent: null,
          backup: { type: 'NON_EXISTENT' },
          appliedAt: '2024-01-02T00:00:00.000Z',
          rolledBackAt: null,
        }),
            }),
          ),
        findMany: async () => [
          linkedApproval(
            linkedFileChange({
              path: 'a.ts',
              changeType: 'CREATE',
              diff: JSON.stringify({
          summary: 'CREATE a.ts',
          proposedContent: 'x\n',
          proposedContentBytes: 2,
          currentContentBytes: null,
          currentContent: null,
          backup: { type: 'NON_EXISTENT' },
          appliedAt: '2024-01-02T00:00:00.000Z',
          rolledBackAt: null,
        }),
            }),
          ),
        ],
      },
    } as unknown as PrismaService;

    const aiEngine = {
      resumeAgentPlan: async () => {
        throw new AiEngineRequestError('LangGraph resume exploded', 500);
      },
    } as unknown as AiEngineClient;

    const service = new FileChangeApprovalsService(prisma, aiEngine);
    await assert.rejects(() => service.resumeAfterApply('w1', 'run-1', 'ap-1'));
    assert.equal(restoreUpdates[0]?.status, 'WAITING_APPROVAL');
    assert.equal(restoreUpdates[0]?.completedAt, null);
    assert.match(String(restoreUpdates[0]?.error), /exploded/i);
  });

  it('resumes after successful apply and marks the run SUCCEEDED', async () => {
    const agentRunUpdates: Array<Record<string, unknown>> = [];
    let runStatus: 'WAITING_APPROVAL' | 'RUNNING' | 'SUCCEEDED' = 'WAITING_APPROVAL';
    const prisma = {
      workspace: { findUnique: async () => baseWorkspace() },
      agentRun: {
        findUnique: async () => baseRun({ status: runStatus }),
        updateMany: async ({ data }: { data: Record<string, unknown> }) => {
          agentRunUpdates.push(data);
          runStatus = data.status as typeof runStatus;
          return { count: 1 };
        },
      },
            approval: {
        findUnique: async () =>
          linkedApproval(
            linkedFileChange({
              diff: JSON.stringify({
                summary: 'MODIFY src/app.ts',
                proposedContent: 'new\n',
                proposedContentBytes: 4,
                currentContentBytes: 4,
                currentContent: 'old\n',
                backup: { type: 'CONTENT', content: 'old\n' },
                appliedAt: '2024-01-02T00:00:00.000Z',
                rolledBackAt: null,
              }),
            }),
          ),
        findMany: async () => [
          linkedApproval(
            linkedFileChange({
              diff: JSON.stringify({
                summary: 'MODIFY src/app.ts',
                proposedContent: 'new\n',
                proposedContentBytes: 4,
                currentContentBytes: 4,
                currentContent: 'old\n',
                backup: { type: 'CONTENT', content: 'old\n' },
                appliedAt: '2024-01-02T00:00:00.000Z',
                rolledBackAt: null,
              }),
            }),
          ),
        ],
      },
      $transaction: async (fn: (tx: unknown) => Promise<unknown>) => {
        const tx = {
          agentStep: {
            findMany: async () => [{ stepIndex: 5 }],
            create: async () => ({}),
          },
          agentRun: {
            updateMany: async ({ data }: { data: Record<string, unknown> }) => {
              agentRunUpdates.push(data);
              runStatus = data.status as typeof runStatus;
              return { count: 1 };
            },
          },
          task: {
            update: async () => ({}),
          },
        };
        return fn(tx);
      },
    } as unknown as PrismaService;

    let resumeCalls = 0;
    const aiEngine = {
      resumeAgentPlan: async (request: {
        executionId: string;
        approvalId: string;
        action: string;
      }) => {
        resumeCalls += 1;
        assert.equal(request.executionId, 'run-1');
        assert.equal(request.approvalId, 'ap-1');
        assert.equal(request.action, 'continue_after_apply');
        return {
          executionId: 'run-1',
          workspaceId: 'w1',
          status: 'SUCCEEDED',
          userTask: 'task',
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
          proposedFileChange: {
            filePath: 'src/app.ts',
            changeType: 'MODIFY',
            proposedContentBytes: 4,
            fileChangeId: 'fc-1',
            approvalId: 'ap-1',
          },
          steps: [
            {
              stepIndex: 6,
              type: 'post_approval',
              name: 'Post Approval Continuation',
              status: 'SUCCEEDED',
            },
            {
              stepIndex: 7,
              type: 'final',
              name: 'Final Result',
              status: 'SUCCEEDED',
              output: { status: 'SUCCEEDED' },
            },
          ],
          errors: [],
        };
      },
    } as unknown as AiEngineClient;

    const service = new FileChangeApprovalsService(prisma, aiEngine);
    const result = await service.resumeAfterApply('w1', 'run-1', 'ap-1');

    assert.equal(resumeCalls, 1);
    assert.equal(result.agentRunStatus, 'SUCCEEDED');
    assert.equal(result.resumeAccepted, true);
    assert.equal(result.graphContinuationCompleted, true);
    assert.equal(result.recoverableFailure, null);
    assert.equal(agentRunUpdates[0]?.status, 'RUNNING');
    assert.equal(agentRunUpdates[1]?.status, 'SUCCEEDED');
    assert.ok(agentRunUpdates[1]?.completedAt);
  });

  it('applies the exact FileChange linked to Approval B when two FileChanges exist', async () => {
    const updatedIds: string[] = [];
    let appliedPath = '';

    const fileChangeA = linkedFileChange({
      id: 'fc-A',
      path: 'a.ts',
      diff: JSON.stringify({
        summary: 'MODIFY a.ts',
        proposedContent: 'A-new\n',
        proposedContentBytes: 6,
        currentContentBytes: 6,
        currentContent: 'A-old\n',
        appliedAt: null,
      }),
    });
    const fileChangeB = linkedFileChange({
      id: 'fc-B',
      path: 'b.ts',
      diff: JSON.stringify({
        summary: 'MODIFY b.ts',
        proposedContent: 'B-new\n',
        proposedContentBytes: 6,
        currentContentBytes: 6,
        currentContent: 'B-old\n',
        appliedAt: null,
      }),
    });

    const prisma = {
      workspace: { findUnique: async () => baseWorkspace() },
      agentRun: {
        findUnique: async () =>
          baseRun({
            status: 'WAITING_APPROVAL',
            proposalPersistenceStatus: 'COMPLETE',
            proposalIntendedCount: 2,
            proposalPersistedCount: 2,
          }),
      },
      approval: {
        findUnique: async () =>
          linkedApproval(fileChangeB, {
            id: 'ap-B',
          }),
      },
      // Intentionally present but must never be consulted for association.
      fileChange: {
        findUnique: async () => fileChangeB,
        findMany: async () => [fileChangeA, fileChangeB],
      },
      $transaction: async (fn: (tx: unknown) => Promise<unknown>) => {
        const tx = {
          fileChange: {
            findUnique: async () => fileChangeB,
            update: async ({
              where,
              data,
            }: {
              where: { id: string };
              data: Record<string, unknown>;
            }) => {
              updatedIds.push(where.id);
              assert.match(String(data.diff ?? ''), /appliedAt/);
              return {};
            },
          },
          agentRun: {
            updateMany: async () => ({ count: 1 }),
            findUnique: async () =>
              baseRun({
                status: 'WAITING_APPROVAL',
                proposalPersistenceStatus: 'COMPLETE',
                proposalIntendedCount: 2,
                proposalPersistedCount: 2,
              }),
          },
          task: {
            update: async () => ({}),
          },
        };
        return fn(tx);
      },
    } as unknown as PrismaService;

    const aiEngine = {
      applyWorkspaceFileChange: async (request: { filePath: string }) => {
        appliedPath = request.filePath;
        return {
          success: true,
          filePath: request.filePath,
          changeType: 'MODIFY',
          bytesWritten: 6,
          previousContentBytes: 6,
        };
      },
    } as unknown as AiEngineClient;

    const service = new FileChangeApprovalsService(prisma, aiEngine);
    const result = await service.applyApprovedFileChange('w1', 'run-1', 'ap-B');

    assert.equal(appliedPath, 'b.ts');
    assert.deepEqual(updatedIds, ['fc-B']);
    assert.equal(result.fileChange.id, 'fc-B');
    assert.equal(result.approval.id, 'ap-B');
  });

  it('rolls back the exact FileChange linked to Approval B when two FileChanges exist', async () => {
    const updatedIds: string[] = [];
    let rolledBackPath = '';

    const fileChangeA = linkedFileChange({
      id: 'fc-A',
      path: 'a.ts',
      diff: JSON.stringify({
        summary: 'MODIFY a.ts',
        proposedContent: 'A-new\n',
        proposedContentBytes: 6,
        currentContentBytes: 6,
        currentContent: 'A-old\n',
        backup: { type: 'CONTENT', content: 'A-old\n' },
        appliedAt: '2024-01-02T00:00:00.000Z',
        rolledBackAt: null,
      }),
    });
    const fileChangeB = linkedFileChange({
      id: 'fc-B',
      path: 'b.ts',
      diff: JSON.stringify({
        summary: 'MODIFY b.ts',
        proposedContent: 'B-new\n',
        proposedContentBytes: 6,
        currentContentBytes: 6,
        currentContent: 'B-old\n',
        backup: { type: 'CONTENT', content: 'B-old\n' },
        appliedAt: '2024-01-02T00:00:00.000Z',
        rolledBackAt: null,
      }),
    });

    const prisma = {
      workspace: { findUnique: async () => baseWorkspace() },
      agentRun: {
        findUnique: async () => baseRun({ status: 'WAITING_APPROVAL' }),
      },
      approval: {
        findUnique: async () =>
          linkedApproval(fileChangeB, {
            id: 'ap-B',
          }),
      },
      fileChange: {
        findMany: async () => [fileChangeA, fileChangeB],
      },
      $transaction: async (fn: (tx: unknown) => Promise<unknown>) => {
        const tx = {
          fileChange: {
            findUnique: async () => fileChangeB,
            update: async ({ where }: { where: { id: string } }) => {
              updatedIds.push(where.id);
              return {};
            },
          },
        };
        return fn(tx);
      },
    } as unknown as PrismaService;

    const aiEngine = {
      rollbackWorkspaceFileChange: async (request: { filePath: string }) => {
        rolledBackPath = request.filePath;
        return {
          success: true,
          filePath: request.filePath,
          changeType: 'MODIFY',
          action: 'RESTORED',
        };
      },
    } as unknown as AiEngineClient;

    const service = new FileChangeApprovalsService(prisma, aiEngine);
    const result = await service.rollbackAppliedFileChange('w1', 'run-1', 'ap-B');

    assert.equal(rolledBackPath, 'b.ts');
    assert.deepEqual(updatedIds, ['fc-B']);
    assert.equal(result.fileChange.id, 'fc-B');
    assert.equal(result.approval.id, 'ap-B');
  });

  it('resumes using the exact FileChange linked to Approval B', async () => {
    let resumedFileChangeId = '';
    let runStatus: 'WAITING_APPROVAL' | 'RUNNING' | 'SUCCEEDED' = 'WAITING_APPROVAL';

    const fileChangeA = linkedFileChange({
      id: 'fc-A',
      path: 'a.ts',
      diff: JSON.stringify({
        summary: 'MODIFY a.ts',
        proposedContent: 'A-new\n',
        proposedContentBytes: 6,
        currentContentBytes: 6,
        currentContent: 'A-old\n',
        backup: { type: 'CONTENT', content: 'A-old\n' },
        appliedAt: '2024-01-02T00:00:00.000Z',
        rolledBackAt: null,
      }),
    });
    const fileChangeB = linkedFileChange({
      id: 'fc-B',
      path: 'b.ts',
      diff: JSON.stringify({
        summary: 'MODIFY b.ts',
        proposedContent: 'B-new\n',
        proposedContentBytes: 6,
        currentContentBytes: 6,
        currentContent: 'B-old\n',
        backup: { type: 'CONTENT', content: 'B-old\n' },
        appliedAt: '2024-01-02T00:00:00.000Z',
        rolledBackAt: null,
      }),
    });

    const prisma = {
      workspace: { findUnique: async () => baseWorkspace() },
      agentRun: {
        findUnique: async () =>
          baseRun({
            status: runStatus,
            proposalPersistenceStatus: 'COMPLETE',
            proposalIntendedCount: 2,
            proposalPersistedCount: 2,
          }),
        updateMany: async ({ data }: { data: Record<string, unknown> }) => {
          runStatus = data.status as typeof runStatus;
          return { count: 1 };
        },
      },
      approval: {
        findUnique: async () =>
          linkedApproval(fileChangeB, {
            id: 'ap-B',
          }),
        // Both applied so batch is APPLIED; association still uses fileChangeId on ap-B.
        findMany: async () => [
          linkedApproval(fileChangeA, { id: 'ap-A' }),
          linkedApproval(fileChangeB, { id: 'ap-B' }),
        ],
      },
      fileChange: {
        findMany: async () => [fileChangeA, fileChangeB],
      },
      $transaction: async (fn: (tx: unknown) => Promise<unknown>) => {
        const tx = {
          agentStep: {
            findMany: async () => [{ stepIndex: 5 }],
            create: async () => ({}),
          },
          agentRun: {
            updateMany: async ({ data }: { data: Record<string, unknown> }) => {
              runStatus = data.status as typeof runStatus;
              return { count: 1 };
            },
          },
          task: {
            update: async () => ({}),
          },
        };
        return fn(tx);
      },
    } as unknown as PrismaService;

    const aiEngine = {
      resumeAgentPlan: async (request: { fileChangeId: string; approvalId: string }) => {
        resumedFileChangeId = request.fileChangeId;
        assert.equal(request.approvalId, 'ap-B');
        return {
          executionId: 'run-1',
          workspaceId: 'w1',
          status: 'SUCCEEDED',
          userTask: 'task',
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
          proposedFileChange: {
            filePath: 'b.ts',
            changeType: 'MODIFY',
            proposedContentBytes: 6,
            fileChangeId: 'fc-B',
            approvalId: 'ap-B',
          },
          steps: [
            {
              stepIndex: 6,
              type: 'post_approval',
              name: 'Post Approval Continuation',
              status: 'SUCCEEDED',
            },
            {
              stepIndex: 7,
              type: 'final',
              name: 'Final Result',
              status: 'SUCCEEDED',
              output: { status: 'SUCCEEDED' },
            },
          ],
          errors: [],
        };
      },
    } as unknown as AiEngineClient;

    const service = new FileChangeApprovalsService(prisma, aiEngine);
    const result = await service.resumeAfterApply('w1', 'run-1', 'ap-B');

    assert.equal(resumedFileChangeId, 'fc-B');
    assert.equal(result.fileChange?.id, 'fc-B');
    assert.equal(result.approval.id, 'ap-B');
    assert.equal(result.agentRunStatus, 'SUCCEEDED');
  });

  it('fails apply/rollback/resume safely when Approval.fileChangeId is null', async () => {
    const approval = linkedApproval(null);
    const prisma = {
      workspace: { findUnique: async () => baseWorkspace() },
      agentRun: {
        findUnique: async () => baseRun({ status: 'WAITING_APPROVAL' }),
      },
      approval: {
        findUnique: async () => approval,
        findMany: approvalFindMany(approval),
      },
      fileChange: {
        findMany: async () => [
          linkedFileChange({ id: 'fc-guess-me' }),
        ],
      },
    } as unknown as PrismaService;

    const aiEngine = {
      applyWorkspaceFileChange: async () => {
        throw new Error('must not apply without durable link');
      },
      rollbackWorkspaceFileChange: async () => {
        throw new Error('must not rollback without durable link');
      },
      resumeAgentPlan: async () => {
        throw new Error('must not resume without durable link');
      },
    } as unknown as AiEngineClient;

    const service = new FileChangeApprovalsService(prisma, aiEngine);

    await assert.rejects(
      () => service.applyApprovedFileChange('w1', 'run-1', 'ap-1'),
      (error: unknown) =>
        error instanceof BadRequestException && /not linked to a file change/i.test(String(error.message)),
    );
    await assert.rejects(
      () => service.rollbackAppliedFileChange('w1', 'run-1', 'ap-1'),
      (error: unknown) =>
        error instanceof BadRequestException && /not linked to a file change/i.test(String(error.message)),
    );
    await assert.rejects(
      () => service.resumeAfterApply('w1', 'run-1', 'ap-1'),
      (error: unknown) =>
        error instanceof BadRequestException &&
        /(not linked to a file change|missing or invalid FileChange)/i.test(
          String(error.message),
        ),
    );
  });

  it('pairs getPendingApproval with the linked FileChange, not array order', async () => {
    const olderUnrelated = linkedFileChange({
      id: 'fc-older',
      path: 'older.ts',
      createdAt: new Date('2024-01-01T00:00:00.000Z'),
      diff: JSON.stringify({
        summary: 'MODIFY older.ts',
        proposedContent: 'old\n',
        proposedContentBytes: 4,
        currentContentBytes: 4,
      }),
    });
    const linked = linkedFileChange({
      id: 'fc-linked',
      path: 'linked.ts',
      createdAt: new Date('2024-01-02T00:00:00.000Z'),
      diff: JSON.stringify({
        summary: 'MODIFY linked.ts',
        proposedContent: 'linked\n',
        proposedContentBytes: 7,
        currentContentBytes: 7,
      }),
    });

    const prisma = {
      workspace: { findUnique: async () => baseWorkspace() },
      agentRun: {
        findUnique: async () => baseRun({ status: 'WAITING_APPROVAL' }),
      },
      approval: {
        findMany: async () => [
          linkedApproval(linked, {
            id: 'ap-linked',
            status: 'PENDING',
            decidedAt: null,
          }),
        ],
      },
      fileChange: {
        findMany: async () => [olderUnrelated, linked],
      },
    } as unknown as PrismaService;

    const service = new FileChangeApprovalsService(prisma, {} as AiEngineClient);
    const result = await service.getPendingApproval('w1', 'run-1');

    assert.equal(result.approval?.id, 'ap-linked');
    assert.equal(result.fileChanges.length, 1);
    assert.equal(result.fileChanges[0]?.id, 'fc-linked');
    assert.equal(result.fileChanges[0]?.path, 'linked.ts');
  });
});
