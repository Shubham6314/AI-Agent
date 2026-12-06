import assert from 'node:assert/strict';
import { BadRequestException, NotFoundException } from '@nestjs/common';
import { before, describe, it } from 'node:test';
import { Prisma } from '@prisma/client';
import { AiEngineClient } from '../ai-engine/ai-engine.client';
import { PrismaService } from '../prisma/prisma.service';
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

function appliedDiff(overrides: Record<string, unknown> = {}) {
  return JSON.stringify({
    summary: 'MODIFY src/a.ts',
    unifiedDiff: '',
    proposedContent: 'new\n',
    proposedContentBytes: 4,
    currentContentBytes: 4,
    currentContent: 'old\n',
    backup: { type: 'CONTENT', content: 'old\n' },
    appliedAt: '2024-01-01T00:00:00.000Z',
    rolledBackAt: null,
    ...overrides,
  });
}

function unappliedDiff() {
  return JSON.stringify({
    summary: 'MODIFY src/b.ts',
    unifiedDiff: '',
    proposedContent: 'b\n',
    proposedContentBytes: 2,
    currentContentBytes: 2,
    currentContent: 'x\n',
    backup: { type: 'CONTENT', content: 'x\n' },
    appliedAt: null,
    rolledBackAt: null,
  });
}

function fileChange(
  id: string,
  path: string,
  diff: string,
  overrides: Record<string, unknown> = {},
) {
  return {
    id,
    agentRunId: 'run-1',
    workspaceId: 'w1',
    path,
    changeType: 'MODIFY',
    diff,
    createdAt: new Date('2024-01-01T00:00:00.000Z'),
    ...overrides,
  };
}

function approval(
  id: string,
  fc: ReturnType<typeof fileChange> | null,
  status: string,
  overrides: Record<string, unknown> = {},
) {
  return {
    id,
    agentRunId: 'run-1',
    fileChangeId: fc?.id ?? null,
    status,
    reason: null,
    decidedAt: null,
    createdAt: new Date('2024-01-01T00:00:00.000Z'),
    fileChange: fc,
    ...overrides,
  };
}

function run(overrides: Record<string, unknown> = {}) {
  return {
    id: 'run-1',
    taskId: 'task-1',
    status: 'WAITING_APPROVAL',
    proposalPersistenceStatus: 'IN_PROGRESS',
    proposalIntendedCount: 3,
    proposalPersistedCount: 2,
    // Mutable in concurrent-CAS tests; widen beyond literal null.
    proposalRecoveryAudit: null as unknown | null,
    error: null,
    completedAt: null,
    task: { id: 'task-1', workspaceId: 'w1', status: 'IN_PROGRESS' },
    ...overrides,
  };
}

type RunState = ReturnType<typeof run>;
type ApprovalRow = ReturnType<typeof approval>;

function createRecoveryPrisma(options: {
  runState: RunState;
  approvals: ApprovalRow[];
  workspaceId?: string;
  /** When true, approval.updateMany throws after the run CAS to simulate txn failure. */
  failAfterClaim?: boolean;
  /** Track every mutation for assertions. */
  mutations?: Array<{ type: string; where?: unknown; data?: unknown }>;
}) {
  const mutations = options.mutations ?? [];
  const workspaceId = options.workspaceId ?? 'w1';
  const approvals = options.approvals;
  const runState = options.runState;
  let fileChangeWrites = 0;

  const prisma = {
    workspace: {
      findUnique: async ({ where }: { where: { id: string } }) =>
        where.id === workspaceId ? workspace() : null,
    },
    agentRun: {
      findUnique: async ({ where }: { where: { id: string } }) =>
        where.id === runState.id ? { ...runState } : null,
    },
    approval: {
      findMany: async () => approvals.map((item) => ({ ...item })),
      findUnique: async ({ where }: { where: { id: string } }) =>
        approvals.find((item) => item.id === where.id) ?? null,
    },
    fileChange: {
      count: async () => approvals.filter((item) => item.fileChange).length,
      findUnique: async ({ where }: { where: { id: string } }) => {
        const row = approvals.find((item) => item.fileChange?.id === where.id);
        return row?.fileChange ?? null;
      },
    },
    $transaction: async (fn: (tx: unknown) => Promise<unknown>) => {
      const snapshot = {
        run: { ...runState },
        approvals: approvals.map((item) => ({
          ...item,
          fileChange: item.fileChange ? { ...item.fileChange } : null,
        })),
      };
      const tx = {
        agentRun: {
          updateMany: async ({
            where,
            data,
          }: {
            where: Record<string, unknown>;
            data: Record<string, unknown>;
          }) => {
            mutations.push({ type: 'agentRun.updateMany', where, data });
            const statusOk = Array.isArray((where.status as { in?: string[] })?.in)
              ? ((where.status as { in: string[] }).in.includes(runState.status as string))
              : true;
            const lifecycleOk = Array.isArray(
              (where.proposalPersistenceStatus as { in?: string[] })?.in,
            )
              ? (where.proposalPersistenceStatus as { in: string[] }).in.includes(
                  runState.proposalPersistenceStatus as string,
                )
              : true;
            const auditOk =
              runState.proposalRecoveryAudit == null &&
              (where.proposalRecoveryAudit as { equals?: unknown } | undefined)?.equals ===
                Prisma.DbNull;
            if (
              where.id === runState.id &&
              statusOk &&
              lifecycleOk &&
              auditOk
            ) {
              Object.assign(runState, data);
              return { count: 1 };
            }
            return { count: 0 };
          },
          findUnique: async () => ({ ...runState }),
        },
        approval: {
          updateMany: async ({
            where,
            data,
          }: {
            where: Record<string, unknown>;
            data: Record<string, unknown>;
          }) => {
            mutations.push({ type: 'approval.updateMany', where, data });
            if (options.failAfterClaim) {
              throw new Error('simulated transaction failure');
            }
            const ids = (where.id as { in?: string[] } | undefined)?.in ?? [];
            let count = 0;
            for (const row of approvals) {
              if (
                row.agentRunId === runState.id &&
                row.status === 'PENDING' &&
                (ids.length === 0 || ids.includes(row.id))
              ) {
                Object.assign(row, data);
                count += 1;
              }
            }
            return { count };
          },
        },
        task: {
          update: async ({ data }: { data: Record<string, unknown> }) => {
            mutations.push({ type: 'task.update', data });
            if (runState.task) {
              Object.assign(runState.task, data);
            }
            return {};
          },
        },
        fileChange: {
          update: async () => {
            fileChangeWrites += 1;
            throw new Error('must not mutate FileChange during recovery');
          },
        },
      };
      try {
        return await fn(tx);
      } catch (error) {
        Object.assign(runState, snapshot.run);
        approvals.splice(0, approvals.length, ...snapshot.approvals);
        throw error;
      }
    },
  };

  return {
    prisma: prisma as unknown as PrismaService,
    mutations,
    getFileChangeWrites: () => fileChangeWrites,
    getRun: () => runState,
    getApprovals: () => approvals,
  };
}

function recoveryBody(overrides: Record<string, unknown> = {}) {
  return {
    reason: 'Stuck incomplete batch after Nest crash',
    operatorId: 'ops-alice',
    ...overrides,
  };
}

describe('Milestone 7.1.3C4B — Operator recovery for incomplete proposal batches', () => {
  it('1. Authorized operator recovers eligible IN_PROGRESS batch', async () => {
    const fcA = fileChange('fc-A', 'a.ts', unappliedDiff());
    const fcB = fileChange('fc-B', 'b.ts', unappliedDiff());
    const approvals = [
      approval('ap-A', fcA, 'PENDING'),
      approval('ap-B', fcB, 'PENDING'),
    ];
    const runState = run({
      status: 'WAITING_APPROVAL',
      proposalPersistenceStatus: 'IN_PROGRESS',
      proposalIntendedCount: 3,
      proposalPersistedCount: 2,
    });
    const { prisma, mutations, getFileChangeWrites } = createRecoveryPrisma({
      runState,
      approvals,
    });
    const aiEngine = {
      rollbackWorkspaceFileChange: async () => {
        throw new Error('must not rollback on recovery');
      },
      applyWorkspaceFileChange: async () => {
        throw new Error('must not apply on recovery');
      },
    } as unknown as AiEngineClient;

    const result = await new FileChangeApprovalsService(
      prisma,
      aiEngine,
    ).recoverIncompleteProposalBatch('w1', 'run-1', recoveryBody());

    assert.equal(result.agentRunStatus, 'CANCELLED');
    assert.equal(result.proposalPersistence.status, 'IN_PROGRESS');
    assert.equal(result.proposalPersistence.intendedCount, 3);
    assert.equal(result.proposalPersistence.persistedCount, 2);
    assert.equal(result.pendingApprovalsExpired, 2);
    assert.deepEqual(result.expiredApprovalIds, ['ap-A', 'ap-B']);
    assert.equal(result.hasAppliedChangesRemaining, false);
    assert.equal(result.recovery.operatorId, 'ops-alice');
    assert.match(result.recovery.reason, /Stuck incomplete/);
    assert.ok(result.recovery.recoveredAt);
    assert.equal(runState.status, 'CANCELLED');
    assert.equal(runState.proposalPersistenceStatus, 'IN_PROGRESS');
    assert.equal((runState.task as { status: string }).status, 'CANCELLED');
    assert.equal(approvals.every((item) => item.status === 'EXPIRED'), true);
    assert.equal(getFileChangeWrites(), 0);
    assert.ok(mutations.some((item) => item.type === 'agentRun.updateMany'));
  });

  it('2. Authorized operator recovers eligible INCOMPLETE batch', async () => {
    const fcA = fileChange('fc-A', 'a.ts', unappliedDiff());
    const approvals = [approval('ap-A', fcA, 'PENDING')];
    const runState = run({
      status: 'FAILED',
      proposalPersistenceStatus: 'INCOMPLETE',
      proposalIntendedCount: 3,
      proposalPersistedCount: 1,
    });
    const { prisma } = createRecoveryPrisma({ runState, approvals });

    const result = await new FileChangeApprovalsService(
      prisma,
      {} as AiEngineClient,
    ).recoverIncompleteProposalBatch('w1', 'run-1', recoveryBody());

    assert.equal(result.agentRunStatus, 'CANCELLED');
    assert.equal(result.proposalPersistence.status, 'INCOMPLETE');
    assert.equal(result.pendingApprovalsExpired, 1);
    assert.equal(runState.proposalPersistenceStatus, 'INCOMPLETE');
  });

  it('3. Authorized operator recovers eligible legacy NONE batch with pending approvals', async () => {
    const fcA = fileChange('fc-A', 'a.ts', unappliedDiff());
    const approvals = [approval('ap-A', fcA, 'PENDING')];
    const runState = run({
      status: 'WAITING_APPROVAL',
      proposalPersistenceStatus: 'NONE',
      proposalIntendedCount: null,
      proposalPersistedCount: 0,
    });
    const { prisma } = createRecoveryPrisma({ runState, approvals });

    const result = await new FileChangeApprovalsService(
      prisma,
      {} as AiEngineClient,
    ).recoverIncompleteProposalBatch('w1', 'run-1', recoveryBody({ reason: 'legacy orphan' }));

    assert.equal(result.proposalPersistence.status, 'NONE');
    assert.equal(result.pendingApprovalsExpired, 1);
    assert.equal(runState.proposalPersistenceStatus, 'NONE');
    assert.equal(runState.status, 'CANCELLED');
  });

  it('4. Missing/blank recovery reason is rejected', async () => {
    const { prisma } = createRecoveryPrisma({
      runState: run(),
      approvals: [approval('ap-A', fileChange('fc-A', 'a.ts', unappliedDiff()), 'PENDING')],
    });
    const service = new FileChangeApprovalsService(prisma, {} as AiEngineClient);

    await assert.rejects(
      () => service.recoverIncompleteProposalBatch('w1', 'run-1', { operatorId: 'ops' }),
      (error: unknown) =>
        error instanceof BadRequestException && /reason/i.test(String(error.message)),
    );
    await assert.rejects(
      () =>
        service.recoverIncompleteProposalBatch('w1', 'run-1', {
          reason: '   ',
          operatorId: 'ops',
        }),
      (error: unknown) =>
        error instanceof BadRequestException && /reason/i.test(String(error.message)),
    );
  });

  it('5. Wrong workspace/run scope is rejected', async () => {
    const { prisma } = createRecoveryPrisma({
      runState: run({ task: { id: 'task-1', workspaceId: 'w1', status: 'IN_PROGRESS' } }),
      approvals: [approval('ap-A', fileChange('fc-A', 'a.ts', unappliedDiff()), 'PENDING')],
    });
    const service = new FileChangeApprovalsService(prisma, {} as AiEngineClient);

    await assert.rejects(
      () => service.recoverIncompleteProposalBatch('other-ws', 'run-1', recoveryBody()),
      (error: unknown) => error instanceof NotFoundException,
    );
  });

  it('6. COMPLETE batch cannot use incomplete-batch recovery', async () => {
    const { prisma } = createRecoveryPrisma({
      runState: run({
        proposalPersistenceStatus: 'COMPLETE',
        proposalIntendedCount: 1,
        proposalPersistedCount: 1,
      }),
      approvals: [approval('ap-A', fileChange('fc-A', 'a.ts', unappliedDiff()), 'PENDING')],
    });

    await assert.rejects(
      () =>
        new FileChangeApprovalsService(prisma, {} as AiEngineClient).recoverIncompleteProposalBatch(
          'w1',
          'run-1',
          recoveryBody(),
        ),
      (error: unknown) =>
        error instanceof BadRequestException && /COMPLETE/i.test(String(error.message)),
    );
  });

  it('7. Healthy active RUNNING run cannot be cancelled', async () => {
    const { prisma } = createRecoveryPrisma({
      runState: run({
        status: 'RUNNING',
        proposalPersistenceStatus: 'IN_PROGRESS',
      }),
      approvals: [approval('ap-A', fileChange('fc-A', 'a.ts', unappliedDiff()), 'PENDING')],
    });

    await assert.rejects(
      () =>
        new FileChangeApprovalsService(prisma, {} as AiEngineClient).recoverIncompleteProposalBatch(
          'w1',
          'run-1',
          recoveryBody(),
        ),
      (error: unknown) =>
        error instanceof BadRequestException && /RUNNING/i.test(String(error.message)),
    );
  });

  it('8. Only PENDING approvals are expired; approved/applied rows preserved', async () => {
    const fcApplied = fileChange('fc-A', 'a.ts', appliedDiff());
    const fcPending = fileChange('fc-B', 'b.ts', unappliedDiff());
    const approvals = [
      approval('ap-A', fcApplied, 'APPROVED', {
        decidedAt: new Date('2024-01-01T00:00:00.000Z'),
      }),
      approval('ap-B', fcPending, 'PENDING'),
      approval('ap-C', fileChange('fc-C', 'c.ts', unappliedDiff()), 'REJECTED', {
        reason: 'earlier',
      }),
    ];
    const runState = run({
      status: 'FAILED',
      proposalPersistenceStatus: 'INCOMPLETE',
      proposalIntendedCount: 3,
      proposalPersistedCount: 2,
    });
    const originalAppliedDiff = fcApplied.diff;
    const { prisma, getFileChangeWrites } = createRecoveryPrisma({ runState, approvals });

    const result = await new FileChangeApprovalsService(
      prisma,
      {
        rollbackWorkspaceFileChange: async () => {
          throw new Error('must not auto-rollback');
        },
      } as unknown as AiEngineClient,
    ).recoverIncompleteProposalBatch('w1', 'run-1', recoveryBody());

    assert.deepEqual(result.expiredApprovalIds, ['ap-B']);
    assert.equal(result.pendingApprovalsExpired, 1);
    assert.equal(result.hasAppliedChangesRemaining, true);
    assert.equal(approvals.find((item) => item.id === 'ap-A')?.status, 'APPROVED');
    assert.equal(approvals.find((item) => item.id === 'ap-B')?.status, 'EXPIRED');
    assert.equal(approvals.find((item) => item.id === 'ap-C')?.status, 'REJECTED');
    assert.equal(fcApplied.diff, originalAppliedDiff);
    assert.equal(getFileChangeWrites(), 0);
  });

  it('9. Legacy NONE with no pending approvals or file changes is rejected', async () => {
    const { prisma } = createRecoveryPrisma({
      runState: run({
        status: 'FAILED',
        proposalPersistenceStatus: 'NONE',
        proposalIntendedCount: null,
        proposalPersistedCount: 0,
      }),
      approvals: [],
    });

    await assert.rejects(
      () =>
        new FileChangeApprovalsService(prisma, {} as AiEngineClient).recoverIncompleteProposalBatch(
          'w1',
          'run-1',
          recoveryBody(),
        ),
      (error: unknown) =>
        error instanceof BadRequestException &&
        /no pending approvals or file changes/i.test(String(error.message)),
    );
  });

  it('10. Repeated recovery is safely rejected', async () => {
    const approvals = [
      approval('ap-A', fileChange('fc-A', 'a.ts', unappliedDiff()), 'PENDING'),
    ];
    const runState = run();
    const { prisma } = createRecoveryPrisma({ runState, approvals });
    const service = new FileChangeApprovalsService(prisma, {} as AiEngineClient);

    await service.recoverIncompleteProposalBatch('w1', 'run-1', recoveryBody());
    await assert.rejects(
      () => service.recoverIncompleteProposalBatch('w1', 'run-1', recoveryBody()),
      (error: unknown) =>
        error instanceof BadRequestException &&
        (/already been recovered|already CANCELLED/i.test(String(error.message))),
    );
  });

  it('11. Concurrent recovery CAS: second claim fails without inconsistent state', async () => {
    const approvals = [
      approval('ap-A', fileChange('fc-A', 'a.ts', unappliedDiff()), 'PENDING'),
    ];
    const runState = run();
    const { prisma } = createRecoveryPrisma({ runState, approvals });
    const service = new FileChangeApprovalsService(prisma, {} as AiEngineClient);

    // Simulate another recovery winning the CAS before this transaction's updateMany.
    const originalTxn = prisma.$transaction.bind(prisma);
    (prisma as { $transaction: typeof prisma.$transaction }).$transaction = (async (
      fn: (tx: unknown) => Promise<unknown>,
    ) => {
      runState.status = 'CANCELLED';
      runState.proposalRecoveryAudit = {
        operatorId: 'other',
        reason: 'won the race',
        recoveredAt: new Date().toISOString(),
        agentRunId: 'run-1',
        proposalPersistenceStatus: 'IN_PROGRESS',
        expiredApprovalIds: ['ap-A'],
        pendingApprovalsExpired: 1,
        hasAppliedChangesRemaining: false,
      };
      approvals[0]!.status = 'EXPIRED';
      return originalTxn(fn);
    }) as typeof prisma.$transaction;

    await assert.rejects(
      () => service.recoverIncompleteProposalBatch('w1', 'run-1', recoveryBody()),
      (error: unknown) =>
        error instanceof BadRequestException &&
        /already been recovered|not eligible/i.test(String(error.message)),
    );
  });

  it('12. Transaction failure leaves original state unchanged', async () => {
    const approvals = [
      approval('ap-A', fileChange('fc-A', 'a.ts', unappliedDiff()), 'PENDING'),
    ];
    const runState = run({
      status: 'WAITING_APPROVAL',
      proposalPersistenceStatus: 'IN_PROGRESS',
    });
    const { prisma, getRun, getApprovals } = createRecoveryPrisma({
      runState,
      approvals,
      failAfterClaim: true,
    });

    await assert.rejects(
      () =>
        new FileChangeApprovalsService(prisma, {} as AiEngineClient).recoverIncompleteProposalBatch(
          'w1',
          'run-1',
          recoveryBody(),
        ),
      /simulated transaction failure/,
    );

    assert.equal(getRun().status, 'WAITING_APPROVAL');
    assert.equal(getRun().proposalRecoveryAudit, null);
    assert.equal(getApprovals()[0]!.status, 'PENDING');
    assert.equal((getRun().task as { status: string }).status, 'IN_PROGRESS');
  });

  it('13. Recovered batches cannot subsequently be approved, applied, or resumed', async () => {
    const fc = fileChange('fc-A', 'a.ts', unappliedDiff());
    const approvals = [approval('ap-A', fc, 'EXPIRED')];
    const runState = run({
      status: 'CANCELLED',
      proposalPersistenceStatus: 'IN_PROGRESS',
      proposalRecoveryAudit: {
        operatorId: 'ops-alice',
        reason: 'done',
        recoveredAt: '2024-01-01T00:00:00.000Z',
        agentRunId: 'run-1',
        proposalPersistenceStatus: 'IN_PROGRESS',
        expiredApprovalIds: ['ap-A'],
        pendingApprovalsExpired: 1,
        hasAppliedChangesRemaining: false,
      },
    });
    const prisma = {
      workspace: { findUnique: async () => workspace() },
      agentRun: { findUnique: async () => runState },
      approval: {
        findUnique: async () => approvals[0],
        findMany: async () => approvals,
      },
    } as unknown as PrismaService;
    const service = new FileChangeApprovalsService(prisma, {} as AiEngineClient);

    await assert.rejects(
      () => service.approveFileChange('w1', 'run-1', 'ap-A'),
      (error: unknown) =>
        error instanceof BadRequestException && /CANCELLED/i.test(String(error.message)),
    );
    await assert.rejects(
      () => service.applyApprovedFileChange('w1', 'run-1', 'ap-A'),
      (error: unknown) =>
        error instanceof BadRequestException && /EXPIRED/i.test(String(error.message)),
    );
    await assert.rejects(
      () => service.resumeAfterApply('w1', 'run-1', 'ap-A'),
      (error: unknown) =>
        error instanceof BadRequestException && /CANCELLED/i.test(String(error.message)),
    );
  });

  it('14. Normal rollback remains available for eligible applied changes after recovery', async () => {
    const fc = fileChange('fc-A', 'a.ts', appliedDiff());
    const ap = approval('ap-A', fc, 'APPROVED', {
      decidedAt: new Date('2024-01-01T00:00:00.000Z'),
    });
    const runState = run({
      status: 'CANCELLED',
      proposalPersistenceStatus: 'INCOMPLETE',
      proposalRecoveryAudit: {
        operatorId: 'ops-alice',
        reason: 'recovered',
        recoveredAt: '2024-01-01T00:00:00.000Z',
        agentRunId: 'run-1',
        proposalPersistenceStatus: 'INCOMPLETE',
        expiredApprovalIds: ['ap-B'],
        pendingApprovalsExpired: 1,
        hasAppliedChangesRemaining: true,
      },
    });

    let rollbackCalls = 0;
    const prisma = {
      workspace: { findUnique: async () => workspace() },
      agentRun: { findUnique: async () => runState },
      approval: { findUnique: async () => ap },
      $transaction: async (fn: (tx: unknown) => Promise<unknown>) => {
        const tx = {
          fileChange: {
            findUnique: async () => fc,
            update: async ({ data }: { data: { diff: string } }) => {
              fc.diff = data.diff;
              return fc;
            },
          },
        };
        return fn(tx);
      },
    } as unknown as PrismaService;

    const result = await new FileChangeApprovalsService(prisma, {
      rollbackWorkspaceFileChange: async () => {
        rollbackCalls += 1;
        return {
          filePath: 'a.ts',
          changeType: 'MODIFY',
          action: 'RESTORED',
        };
      },
    } as unknown as AiEngineClient).rollbackAppliedFileChange('w1', 'run-1', 'ap-A');

    assert.equal(rollbackCalls, 1);
    assert.equal(result.rollback.action, 'RESTORED');
    assert.equal(result.agentRunStatus, 'CANCELLED');
    assert.match(String(fc.diff), /rolledBackAt/);
  });

  it('15. Pending endpoint stays read-only for recovered batches', async () => {
    const fc = fileChange('fc-A', 'a.ts', unappliedDiff());
    const approvals = [
      approval('ap-A', fc, 'EXPIRED', {
        reason: 'Expired by operator recovery: stuck',
        decidedAt: new Date('2024-01-02T00:00:00.000Z'),
      }),
    ];
    const runState = run({
      status: 'CANCELLED',
      proposalPersistenceStatus: 'IN_PROGRESS',
      proposalRecoveryAudit: { operatorId: 'ops' },
    });
    const prisma = {
      workspace: { findUnique: async () => workspace() },
      agentRun: { findUnique: async () => runState },
      approval: { findMany: async () => approvals },
    } as unknown as PrismaService;

    const pending = await new FileChangeApprovalsService(
      prisma,
      {} as AiEngineClient,
    ).getPendingApproval('w1', 'run-1');

    assert.equal(pending.agentRunStatus, 'CANCELLED');
    assert.equal(pending.proposalPersistence.status, 'IN_PROGRESS');
    assert.equal(pending.batch.hasPending, false);
    assert.equal(pending.approvals[0]?.approval.status, 'EXPIRED');
  });

  it('16. Audit record contains actor, reason, timestamp, and affected approval IDs', async () => {
    const approvals = [
      approval('ap-A', fileChange('fc-A', 'a.ts', unappliedDiff()), 'PENDING'),
      approval('ap-B', fileChange('fc-B', 'b.ts', unappliedDiff()), 'PENDING'),
    ];
    const runState = run({ proposalPersistenceStatus: 'INCOMPLETE', status: 'FAILED' });
    const { prisma, getRun } = createRecoveryPrisma({ runState, approvals });

    const result = await new FileChangeApprovalsService(
      prisma,
      {} as AiEngineClient,
    ).recoverIncompleteProposalBatch(
      'w1',
      'run-1',
      recoveryBody({ reason: 'manual cleanup', operatorId: 'ops-bob' }),
    );

    const audit = getRun().proposalRecoveryAudit as Record<string, unknown>;
    assert.equal(audit.operatorId, 'ops-bob');
    assert.equal(audit.reason, 'manual cleanup');
    assert.ok(typeof audit.recoveredAt === 'string');
    assert.deepEqual(audit.expiredApprovalIds, ['ap-A', 'ap-B']);
    assert.equal(audit.agentRunId, 'run-1');
    assert.deepEqual(result.recovery.expiredApprovalIds, ['ap-A', 'ap-B']);
  });

  it('17. Concurrent approve cannot succeed against an incomplete batch during recovery', async () => {
    const fc = fileChange('fc-A', 'a.ts', unappliedDiff());
    const ap = approval('ap-A', fc, 'PENDING');
    const runState = run({
      status: 'WAITING_APPROVAL',
      proposalPersistenceStatus: 'IN_PROGRESS',
    });
    const prisma = {
      workspace: { findUnique: async () => workspace() },
      agentRun: { findUnique: async () => runState },
      approval: { findUnique: async () => ap },
    } as unknown as PrismaService;

    await assert.rejects(
      () =>
        new FileChangeApprovalsService(prisma, {} as AiEngineClient).approveFileChange(
          'w1',
          'run-1',
          'ap-A',
        ),
      (error: unknown) =>
        error instanceof BadRequestException && /not COMPLETE/i.test(String(error.message)),
    );
  });
});
