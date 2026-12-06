import assert from 'node:assert/strict';
import { BadRequestException, NotFoundException } from '@nestjs/common';
import { before, describe, it } from 'node:test';
import { AiEngineClient } from '../ai-engine/ai-engine.client';
import { PrismaService } from '../prisma/prisma.service';
import { AgentRunsService } from './agent-runs.service';

before(() => {
  process.env.DATABASE_URL ??=
    'postgresql://USER:PASSWORD@localhost:5432/devpilot_db?schema=public';
  process.env.PUBLIC_API_BASE_URL ??= 'http://127.0.0.1:3000';
  process.env.EMBEDDING_MODEL ??= 'gemini-embedding-001';
  process.env.EMBEDDING_DIMENSIONS ??= '768';
});

describe('AgentRunsService', () => {
  it('rejects empty tasks', async () => {
    const service = new AgentRunsService({} as PrismaService, {} as AiEngineClient);
    await assert.rejects(
      () => service.startRun('w1', { task: '  ' }),
      (error: unknown) => error instanceof BadRequestException,
    );
  });

  it('rejects unknown workspaces', async () => {
    const prisma = {
      workspace: { findUnique: async () => null },
    } as unknown as PrismaService;
    const service = new AgentRunsService(prisma, {} as AiEngineClient);
    await assert.rejects(
      () => service.startRun('missing', { task: 'Add feature' }),
      (error: unknown) => error instanceof NotFoundException,
    );
  });

  it('returns RUNNING immediately and persists a successful workflow in the background', async () => {
    const upsertedSteps: unknown[] = [];
    const prisma = {
      workspace: {
        findUnique: async () => ({ id: 'w1', projectId: 'p1' }),
      },
      task: {
        create: async ({ data }: { data: { title: string } }) => ({
          id: 'task-1',
          ...data,
        }),
        update: async () => ({}),
      },
      agentRun: {
        create: async () => ({ id: 'run-1', status: 'RUNNING' }),
        update: async () => ({}),
        findUnique: async () => ({
          proposalPersistenceStatus: 'NONE',
          proposalIntendedCount: null,
          proposalPersistedCount: 0,
        }),
      },
      $transaction: async (fn: (tx: unknown) => Promise<void>) => {
        const tx = {
          agentStep: {
            upsert: async ({ create }: { create: unknown }) => {
              upsertedSteps.push(create);
            },
          },
          task: {
            create: async () => ({}),
            update: async () => ({}),
          },
          agentRun: {
            findUnique: async () => ({
              proposalPersistenceStatus: 'NONE',
              proposalIntendedCount: null,
              proposalPersistedCount: 0,
            }),
            update: async () => ({}),
          },
        };
        await fn(tx);
      },
    } as unknown as PrismaService;

    const aiEngine = {
      runAgentPlan: async () => ({
        executionId: 'run-1',
        workspaceId: 'w1',
        status: 'SUCCEEDED',
        userTask: 'Add feature',
        analysis: 'Found auth module',
        implementationPlan: {
          summary: 'Plan',
          steps: ['A'],
          filesLikelyToChange: ['a.ts'],
          dependencies: [],
          risks: [],
        },
        reviewFeedback: 'Approved',
        reviewApproved: true,
        revisionCount: 0,
        actionableTasks: [
          {
            id: 't1',
            title: 'Do A',
            description: 'desc',
            dependsOn: [],
            validation: 'test',
          },
        ],
        relevantCodeChunks: [],
        proposedFileChange: null,
        steps: [
          { stepIndex: 0, type: 'supervisor', name: 'Supervisor', status: 'SUCCEEDED' },
          { stepIndex: 1, type: 'final', name: 'Final Result', status: 'SUCCEEDED' },
        ],
        errors: [],
      }),
    } as unknown as AiEngineClient;

    const service = new AgentRunsService(prisma, aiEngine);
    const result = await service.startRun('w1', { task: 'Add feature' });
    assert.equal(result.status, 'RUNNING');
    assert.equal(result.executionId, 'run-1');
    assert.equal(result.completedAt, null);
    assert.equal(result.proposalRecoveryAudit, null);

    await service.waitForBackgroundRun('run-1');
    assert.ok(upsertedSteps.length >= 2);
  });

  it('persists WAITING_APPROVAL in the background without completing the run', async () => {
    const agentRunUpdates: unknown[] = [];
    const taskUpdates: unknown[] = [];
    const prisma = {
      workspace: {
        findUnique: async () => ({ id: 'w1', projectId: 'p1' }),
      },
      task: {
        create: async ({ data }: { data: { title: string } }) => ({
          id: 'task-1',
          ...data,
        }),
        update: async ({ data }: { data: unknown }) => {
          taskUpdates.push(data);
          return {};
        },
      },
      agentRun: {
        create: async () => ({ id: 'run-wait', status: 'RUNNING' }),
        update: async () => ({}),
        findUnique: async () => ({
          proposalPersistenceStatus: 'IN_PROGRESS',
          proposalIntendedCount: 1,
          proposalPersistedCount: 1,
        }),
      },
      $transaction: async (fn: (tx: unknown) => Promise<void>) => {
        const tx = {
          agentStep: {
            upsert: async () => ({}),
          },
          task: {
            create: async () => ({}),
            update: async ({ data }: { data: unknown }) => {
              taskUpdates.push(data);
              return {};
            },
          },
          agentRun: {
            findUnique: async () => ({
              proposalPersistenceStatus: 'IN_PROGRESS',
              proposalIntendedCount: 1,
              proposalPersistedCount: 1,
            }),
            update: async ({ data }: { data: unknown }) => {
              agentRunUpdates.push(data);
              return {};
            },
          },
        };
        await fn(tx);
      },
    } as unknown as PrismaService;

    const aiEngine = {
      runAgentPlan: async () => ({
        executionId: 'run-wait',
        workspaceId: 'w1',
        status: 'WAITING_APPROVAL',
        userTask: 'Add count endpoint',
        analysis: 'Found product module',
        implementationPlan: {
          summary: 'Modify controller',
          steps: ['Add GET count'],
          filesLikelyToChange: ['src/product/product.controller.ts'],
          dependencies: [],
          risks: [],
        },
        reviewFeedback: 'Approved',
        reviewApproved: true,
        revisionCount: 0,
        actionableTasks: [
          {
            id: 't1',
            title: 'Add count',
            description: 'Wire endpoint',
            dependsOn: [],
            validation: 'HTTP test',
          },
        ],
        relevantCodeChunks: [],
        proposedFileChange: {
          filePath: 'src/product/product.controller.ts',
          changeType: 'MODIFY',
          proposedContentBytes: 120,
          fileChangeId: 'fc-1',
          approvalId: 'ap-1',
        },
        steps: [
          { stepIndex: 0, type: 'file_propose', name: 'File Change Proposal', status: 'SUCCEEDED' },
          {
            stepIndex: 1,
            type: 'final',
            name: 'Final Result',
            status: 'SUCCEEDED',
            output: { status: 'WAITING_APPROVAL', awaitingHumanApproval: true },
          },
        ],
        errors: [],
      }),
    } as unknown as AiEngineClient;

    const service = new AgentRunsService(prisma, aiEngine);
    const result = await service.startRun('w1', { task: 'Add count endpoint' });

    assert.equal(result.status, 'RUNNING');
    assert.equal(result.completedAt, null);
    await service.waitForBackgroundRun('run-wait');

    assert.equal(agentRunUpdates.length, 1);
    assert.deepEqual(agentRunUpdates[0], {
      status: 'WAITING_APPROVAL',
      error: null,
      completedAt: null,
      proposalPersistenceStatus: 'COMPLETE',
    });
    assert.ok(
      taskUpdates.some(
        (update) =>
          update &&
          typeof update === 'object' &&
          (update as { status?: string }).status === 'IN_PROGRESS',
      ),
    );
  });

  it('upserts live activity steps while the run is RUNNING', async () => {
    const upserts: unknown[] = [];
    const prisma = {
      workspace: {
        findUnique: async () => ({ id: 'w1' }),
      },
      agentRun: {
        findUnique: async () => ({
          id: 'run-1',
          status: 'RUNNING',
          task: { workspaceId: 'w1' },
        }),
      },
      $transaction: async (fn: (tx: unknown) => Promise<void>) => {
        const tx = {
          agentStep: {
            upsert: async (args: unknown) => {
              upserts.push(args);
            },
          },
        };
        await fn(tx);
      },
    } as unknown as PrismaService;

    const service = new AgentRunsService(prisma, {} as AiEngineClient);
    const response = await service.upsertActivitySteps('w1', 'run-1', {
      steps: [
        {
          stepIndex: 0,
          type: 'supervisor',
          name: 'Supervisor',
          status: 'RUNNING',
        },
      ],
    });

    assert.equal(response.upserted, 1);
    assert.equal(upserts.length, 1);
  });

  it('returns live RUNNING steps from getRun without requiring a snapshot', async () => {
    const prisma = {
      workspace: {
        findUnique: async () => ({ id: 'w1' }),
      },
      agentRun: {
        findUnique: async () => ({
          id: 'run-live',
          status: 'RUNNING',
          error: null,
          startedAt: new Date('2026-01-01T00:00:00.000Z'),
          completedAt: null,
          proposalRecoveryAudit: null,
          task: {
            workspaceId: 'w1',
            description: 'Live task',
            title: 'Live task',
          },
          steps: [
            {
              stepIndex: 0,
              type: 'supervisor',
              name: 'Supervisor',
              status: 'SUCCEEDED',
              error: null,
              output: null,
            },
            {
              stepIndex: 1,
              type: 'analysis',
              name: 'Codebase Analysis',
              status: 'RUNNING',
              error: null,
              output: null,
            },
          ],
        }),
      },
    } as unknown as PrismaService;

    const service = new AgentRunsService(prisma, {} as AiEngineClient);
    const result = await service.getRun('w1', 'run-live');
    assert.equal(result.status, 'RUNNING');
    assert.equal(result.steps.length, 2);
    assert.equal(result.steps[1]?.status, 'RUNNING');
    assert.equal(result.steps[1]?.type, 'analysis');
  });

  it('returns persisted proposalRecoveryAudit on getRun after refresh', async () => {
    const audit = {
      operatorId: 'ops-1',
      reason: 'interrupted',
      recoveredAt: '2026-01-02T00:00:00.000Z',
      agentRunId: 'run-1',
      proposalPersistenceStatus: 'IN_PROGRESS',
      expiredApprovalIds: ['ap-A'],
      pendingApprovalsExpired: 1,
      hasAppliedChangesRemaining: true,
    };
    const prisma = {
      workspace: {
        findUnique: async () => ({ id: 'w1' }),
      },
      agentRun: {
        findUnique: async () => ({
          id: 'run-1',
          status: 'CANCELLED',
          error: 'interrupted',
          startedAt: new Date('2026-01-01T00:00:00.000Z'),
          completedAt: new Date('2026-01-02T00:00:00.000Z'),
          proposalRecoveryAudit: audit,
          task: {
            workspaceId: 'w1',
            description: 'Recover me',
            title: 'Recover me',
          },
          steps: [
            {
              stepIndex: 0,
              type: 'final',
              name: 'Final',
              status: 'SUCCEEDED',
              error: null,
              output: {
                executionId: 'run-1',
                workspaceId: 'w1',
                status: 'WAITING_APPROVAL',
                userTask: 'Recover me',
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
                    proposedContentBytes: 4,
                    fileChangeId: 'fc-A',
                    approvalId: 'ap-A',
                  },
                ],
                proposedFileChange: {
                  filePath: 'a.ts',
                  changeType: 'CREATE',
                  proposedContentBytes: 4,
                  fileChangeId: 'fc-A',
                  approvalId: 'ap-A',
                },
                steps: [],
                errors: [],
              },
            },
          ],
        }),
      },
    } as unknown as PrismaService;

    const service = new AgentRunsService(prisma, {} as AiEngineClient);
    const result = await service.getRun('w1', 'run-1');
    assert.equal(result.status, 'CANCELLED');
    assert.deepEqual(result.proposalRecoveryAudit, audit);
    assert.equal(result.proposedFileChanges.length, 1);
    assert.equal(result.proposedFileChange?.approvalId, 'ap-A');
  });
});
