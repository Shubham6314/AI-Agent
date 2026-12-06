import assert from 'node:assert/strict';
import { NotFoundException } from '@nestjs/common';
import { before, describe, it } from 'node:test';
import { AiEngineClient } from '../ai-engine/ai-engine.client';
import { PrismaService } from '../prisma/prisma.service';
import { ProjectsService } from './projects.service';

before(() => {
  process.env.DATABASE_URL ??=
    'postgresql://USER:PASSWORD@localhost:5432/devpilot_db?schema=public';
});

describe('ProjectsService.deleteProject', () => {
  it('rejects unknown projects', async () => {
    const prisma = {
      project: {
        findUnique: async () => null,
        delete: async () => {
          throw new Error('should not delete');
        },
      },
    } as unknown as PrismaService;

    const service = new ProjectsService(prisma, {} as AiEngineClient);
    await assert.rejects(
      () => service.deleteProject('missing'),
      (error: unknown) => error instanceof NotFoundException,
    );
  });

  it('deletes an existing project and returns a summary', async () => {
    let deletedId: string | null = null;
    const prisma = {
      project: {
        findUnique: async () => ({
          id: 'p1',
          name: 'Demo',
          _count: { workspaces: 1 },
        }),
        delete: async ({ where }: { where: { id: string } }) => {
          deletedId = where.id;
          return { id: where.id };
        },
      },
    } as unknown as PrismaService;

    const service = new ProjectsService(prisma, {} as AiEngineClient);
    const result = await service.deleteProject('p1');
    assert.equal(deletedId, 'p1');
    assert.deepEqual(result, {
      deleted: true,
      id: 'p1',
      name: 'Demo',
      workspaceCount: 1,
    });
  });
});
