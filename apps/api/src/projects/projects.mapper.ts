import type {
  Project,
  Workspace,
  WorkspaceIndexStatus as PrismaIndexStatus,
  WorkspaceScanStatus as PrismaScanStatus,
} from '@prisma/client';
import {
  isWorkspaceIndexStats,
  isWorkspaceScanResult,
  type ProjectSummary,
  type WorkspaceIndexStats,
  type WorkspaceIndexStatus,
  type WorkspaceScanResult,
  type WorkspaceScanStatus,
  type WorkspaceSummary,
} from '@devpilot/shared-types';

type WorkspaceRow = Workspace;
type ProjectWithWorkspaces = Project & { workspaces: WorkspaceRow[] };

function mapScanStatus(status: PrismaScanStatus): WorkspaceScanStatus {
  return status;
}

function mapIndexStatus(status: PrismaIndexStatus): WorkspaceIndexStatus {
  return status;
}

function mapScanMetadata(value: unknown): WorkspaceScanResult | null {
  if (value === null || value === undefined) {
    return null;
  }
  return isWorkspaceScanResult(value) ? value : null;
}

function mapIndexStats(value: unknown): WorkspaceIndexStats | null {
  if (value === null || value === undefined) {
    return null;
  }
  return isWorkspaceIndexStats(value) ? value : null;
}

export function toWorkspaceSummary(workspace: WorkspaceRow): WorkspaceSummary {
  return {
    id: workspace.id,
    projectId: workspace.projectId,
    name: workspace.name,
    rootPath: workspace.rootPath,
    scanStatus: mapScanStatus(workspace.scanStatus),
    lastScannedAt: workspace.lastScannedAt?.toISOString() ?? null,
    scanError: workspace.scanError,
    scanMetadata: mapScanMetadata(workspace.scanMetadata),
    indexStatus: mapIndexStatus(workspace.indexStatus),
    lastIndexedAt: workspace.lastIndexedAt?.toISOString() ?? null,
    indexError: workspace.indexError,
    indexStats: mapIndexStats(workspace.indexStats),
    createdAt: workspace.createdAt.toISOString(),
    updatedAt: workspace.updatedAt.toISOString(),
  };
}

export function toProjectSummary(project: ProjectWithWorkspaces): ProjectSummary {
  return {
    id: project.id,
    name: project.name,
    description: project.description,
    createdAt: project.createdAt.toISOString(),
    updatedAt: project.updatedAt.toISOString(),
    workspaces: project.workspaces.map(toWorkspaceSummary),
  };
}
