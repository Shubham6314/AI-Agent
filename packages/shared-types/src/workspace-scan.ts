/**
 * Shared contracts for local workspace scanning (Milestone 3).
 * Used by web, API, and AI engine — keep request/response shapes here only.
 */

export type WorkspaceScanStatus =
  | 'NEVER_SCANNED'
  | 'PENDING'
  | 'SCANNING'
  | 'SUCCEEDED'
  | 'FAILED';

export interface WorkspaceScanRequest {
  /** Absolute filesystem path to the registered workspace root. */
  rootPath: string;
}

export interface DetectedLanguage {
  name: string;
  fileCount: number;
}

export interface DetectedFramework {
  name: string;
  evidence: string[];
}

export interface WorkspaceTreeNode {
  name: string;
  path: string;
  type: 'file' | 'directory';
  children?: WorkspaceTreeNode[];
}

export interface WorkspaceScanResult {
  rootPath: string;
  scannedAt: string;
  languages: DetectedLanguage[];
  frameworks: DetectedFramework[];
  fileCount: number;
  directoryCount: number;
  ignoredCount: number;
  truncated: boolean;
  tree: WorkspaceTreeNode;
  warnings: string[];
}

export interface WorkspaceScanErrorBody {
  error: string;
  code:
    | 'INVALID_PATH'
    | 'NOT_FOUND'
    | 'NOT_DIRECTORY'
    | 'UNSAFE_PATH'
    | 'SCAN_FAILED'
    | 'VALIDATION_FAILED';
  message: string;
}

export interface CreateProjectRequest {
  name: string;
  description?: string;
  workspaceName?: string;
  rootPath: string;
}

export interface WorkspaceSummary {
  id: string;
  projectId: string;
  name: string;
  rootPath: string | null;
  scanStatus: WorkspaceScanStatus;
  lastScannedAt: string | null;
  scanError: string | null;
  scanMetadata: WorkspaceScanResult | null;
  indexStatus: import('./indexing').WorkspaceIndexStatus;
  lastIndexedAt: string | null;
  indexError: string | null;
  indexStats: import('./indexing').WorkspaceIndexStats | null;
  createdAt: string;
  updatedAt: string;
}


export interface ProjectSummary {
  id: string;
  name: string;
  description: string | null;
  createdAt: string;
  updatedAt: string;
  workspaces: WorkspaceSummary[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isString(value: unknown): value is string {
  return typeof value === 'string';
}

function isNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function isBoolean(value: unknown): value is boolean {
  return typeof value === 'boolean';
}

function isTreeNode(value: unknown): value is WorkspaceTreeNode {
  if (!isRecord(value)) return false;
  if (!isString(value.name) || !isString(value.path)) return false;
  if (value.type !== 'file' && value.type !== 'directory') return false;
  if (value.children !== undefined) {
    if (!Array.isArray(value.children)) return false;
    return value.children.every(isTreeNode);
  }
  return true;
}

/** Runtime guard used by the API before persisting AI engine scan metadata. */
export function isWorkspaceScanResult(value: unknown): value is WorkspaceScanResult {
  if (!isRecord(value)) return false;
  if (!isString(value.rootPath) || !isString(value.scannedAt)) return false;
  if (!Array.isArray(value.languages) || !Array.isArray(value.frameworks)) return false;
  if (!isNumber(value.fileCount) || !isNumber(value.directoryCount) || !isNumber(value.ignoredCount)) {
    return false;
  }
  if (!isBoolean(value.truncated)) return false;
  if (!Array.isArray(value.warnings) || !value.warnings.every(isString)) return false;
  if (!isTreeNode(value.tree)) return false;

  for (const language of value.languages) {
    if (!isRecord(language) || !isString(language.name) || !isNumber(language.fileCount)) {
      return false;
    }
  }

  for (const framework of value.frameworks) {
    if (
      !isRecord(framework) ||
      !isString(framework.name) ||
      !Array.isArray(framework.evidence) ||
      !framework.evidence.every(isString)
    ) {
      return false;
    }
  }

  return true;
}

export function parseCreateProjectRequest(body: unknown): CreateProjectRequest {
  if (!isRecord(body)) {
    throw new Error('Request body must be an object');
  }

  const name = typeof body.name === 'string' ? body.name.trim() : '';
  const rootPath = typeof body.rootPath === 'string' ? body.rootPath.trim() : '';
  const description =
    body.description === undefined || body.description === null
      ? undefined
      : typeof body.description === 'string'
        ? body.description.trim()
        : undefined;
  const workspaceName =
    body.workspaceName === undefined || body.workspaceName === null
      ? undefined
      : typeof body.workspaceName === 'string'
        ? body.workspaceName.trim()
        : undefined;

  if (!name) {
    throw new Error('name is required');
  }
  if (name.length > 200) {
    throw new Error('name must be at most 200 characters');
  }
  if (!rootPath) {
    throw new Error('rootPath is required');
  }
  if (description !== undefined && description.length > 2000) {
    throw new Error('description must be at most 2000 characters');
  }
  if (workspaceName !== undefined && workspaceName.length > 200) {
    throw new Error('workspaceName must be at most 200 characters');
  }

  return {
    name,
    rootPath,
    ...(description !== undefined ? { description } : {}),
    ...(workspaceName !== undefined && workspaceName !== '' ? { workspaceName } : {}),
  };
}

export function parseWorkspaceScanRequest(body: unknown): WorkspaceScanRequest {
  if (!isRecord(body)) {
    throw new Error('Request body must be an object');
  }
  const rootPath = typeof body.rootPath === 'string' ? body.rootPath.trim() : '';
  if (!rootPath) {
    throw new Error('rootPath is required');
  }
  return { rootPath };
}
