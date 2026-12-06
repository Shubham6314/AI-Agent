import {
  BadGatewayException,
  BadRequestException,
  GatewayTimeoutException,
  Inject,
  Injectable,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { Prisma, WorkspaceScanStatus } from '@prisma/client';
import { parseCreateProjectRequest, type CreateProjectRequest } from '@devpilot/shared-types';
import {
  AiEngineClient,
  AiEngineRequestError,
  AiEngineUnavailableError,
} from '../ai-engine/ai-engine.client';

import { PrismaService } from '../prisma/prisma.service';
import { toProjectSummary, toWorkspaceSummary } from './projects.mapper';

@Injectable()
export class ProjectsService {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(AiEngineClient) private readonly aiEngine: AiEngineClient,
  ) {}


  async listProjects() {
    const projects = await this.prisma.project.findMany({
      include: { workspaces: { orderBy: { createdAt: 'asc' } } },
      orderBy: { createdAt: 'desc' },
    });
    return projects.map(toProjectSummary);
  }

  async getProject(projectId: string) {
    const project = await this.prisma.project.findUnique({
      where: { id: projectId },
      include: { workspaces: { orderBy: { createdAt: 'asc' } } },
    });
    if (!project) {
      throw new NotFoundException(`Project not found: ${projectId}`);
    }
    return toProjectSummary(project);
  }

  async createProject(rawBody: unknown) {
    let input: CreateProjectRequest;
    try {
      input = parseCreateProjectRequest(rawBody);
    } catch (error: unknown) {
      throw new BadRequestException(error instanceof Error ? error.message : 'Invalid request');
    }

    this.assertAbsolutePath(input.rootPath);

    const workspaceName = input.workspaceName ?? 'default';

    const project = await this.prisma.project.create({
      data: {
        name: input.name,
        description: input.description ?? null,
        workspaces: {
          create: {
            name: workspaceName,
            rootPath: input.rootPath,
            scanStatus: WorkspaceScanStatus.NEVER_SCANNED,
          },
        },
      },
      include: { workspaces: true },
    });

    return toProjectSummary(project);
  }

  /**
   * Unregisters a project. Prisma cascades remove workspaces, code chunks,
   * and related project-owned rows. Does not delete files on disk.
   */
  async deleteProject(projectId: string) {
    const existing = await this.prisma.project.findUnique({
      where: { id: projectId },
      select: { id: true, name: true, _count: { select: { workspaces: true } } },
    });
    if (!existing) {
      throw new NotFoundException(`Project not found: ${projectId}`);
    }

    await this.prisma.project.delete({ where: { id: projectId } });

    return {
      deleted: true as const,
      id: existing.id,
      name: existing.name,
      workspaceCount: existing._count.workspaces,
    };
  }

  async scanWorkspace(workspaceId: string) {
    const workspace = await this.prisma.workspace.findUnique({
      where: { id: workspaceId },
    });
    if (!workspace) {
      throw new NotFoundException(`Workspace not found: ${workspaceId}`);
    }
    if (!workspace.rootPath) {
      throw new BadRequestException('Workspace has no rootPath configured');
    }
    this.assertAbsolutePath(workspace.rootPath);

    await this.prisma.workspace.update({
      where: { id: workspaceId },
      data: {
        scanStatus: WorkspaceScanStatus.SCANNING,
        scanError: null,
      },
    });

    try {
      const scanResult = await this.aiEngine.scanWorkspace({ rootPath: workspace.rootPath });

      const updated = await this.prisma.workspace.update({
        where: { id: workspaceId },
        data: {
          scanStatus: WorkspaceScanStatus.SUCCEEDED,
          lastScannedAt: new Date(scanResult.scannedAt),
          scanError: null,
          scanMetadata: scanResult as unknown as Prisma.InputJsonValue,
          rootPath: scanResult.rootPath,
        },
      });

      return toWorkspaceSummary(updated);
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : 'Scan failed';

      await this.prisma.workspace.update({
        where: { id: workspaceId },
        data: {
          scanStatus: WorkspaceScanStatus.FAILED,
          scanError: message,
        },
      });

      if (error instanceof AiEngineUnavailableError) {
        if (message.toLowerCase().includes('timed out')) {
          throw new GatewayTimeoutException(message);
        }
        throw new ServiceUnavailableException(message);
      }

      if (error instanceof AiEngineRequestError) {
        if (error.statusCode >= 400 && error.statusCode < 500) {
          throw new BadRequestException(message);
        }
        throw new BadGatewayException(message);
      }

      throw error;
    }
  }

  private assertAbsolutePath(rootPath: string): void {
    const windowsAbsolute = /^[a-zA-Z]:[\\/]/.test(rootPath);
    const uncAbsolute = rootPath.startsWith('\\\\');
    const posixAbsolute = rootPath.startsWith('/');
    if (!windowsAbsolute && !uncAbsolute && !posixAbsolute) {
      throw new BadRequestException('rootPath must be an absolute filesystem path');
    }
  }
}
