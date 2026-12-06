/**
 * Contracts for workspace-scoped file operations (AI engine internal routes).
 * Milestone 6.2.1: read-only.
 * Milestone 6.2.2: structured file-change proposals (never mutate disk).
 */

export interface WorkspaceFileReadRequest {
  /** Absolute filesystem path to the registered workspace root. */
  rootPath: string;
  /** Workspace-relative path to the file (no `..`, not absolute). */
  filePath: string;
}

export interface WorkspaceFileReadResult {
  /** Normalized workspace-relative path (forward slashes). */
  filePath: string;
  /** UTF-8 file contents. */
  content: string;
  /** Byte length of the UTF-8 content. */
  sizeBytes: number;
}

/** Proposal change types for Milestone 6.2.2 (DELETE/RENAME deferred). */
export type FileChangeProposalType = 'CREATE' | 'MODIFY';

export interface WorkspaceFileChangeProposalRequest {
  /** Absolute filesystem path to the registered workspace root. */
  rootPath: string;
  /**
   * Optional workspace id for correlation with Nest/Prisma FileChange rows later.
   * Not required for path validation; the engine validates via rootPath.
   */
  workspaceId?: string;
  /** Workspace-relative path to the file (no `..`, not absolute). */
  filePath: string;
  changeType: FileChangeProposalType;
  /** Full proposed UTF-8 file contents. */
  proposedContent: string;
}

export interface WorkspaceFileChangeProposalResult {
  /** Always true on success; invalid proposals fail with structured errors. */
  valid: true;
  /** Normalized workspace-relative path (forward slashes). */
  filePath: string;
  changeType: FileChangeProposalType;
  workspaceId: string | null;
  proposedContent: string;
  proposedContentBytes: number;
  /** Existing file contents for MODIFY; null for CREATE. */
  currentContent: string | null;
  currentContentBytes: number | null;
  /** Compact metadata suitable for later FileChange.diff persistence. */
  diff: string;
}

/** Milestone 6.2.4: apply an already-approved CREATE/MODIFY. */
export interface WorkspaceFileApplyRequest {
  /** Absolute filesystem path to the registered workspace root. */
  rootPath: string;
  /** Workspace-relative path (no `..`, not absolute). */
  filePath: string;
  changeType: FileChangeProposalType;
  /** Full UTF-8 contents to write. */
  proposedContent: string;
  /**
   * For MODIFY: content observed at proposal time.
   * Apply rejects if the on-disk file no longer matches (stale proposal).
   * Null/omitted for CREATE.
   */
  expectedCurrentContent?: string | null;
}

export interface WorkspaceFileApplyResult {
  success: true;
  filePath: string;
  changeType: FileChangeProposalType;
  bytesWritten: number;
  previousContentBytes: number | null;
}

/** Milestone 6.2.5: explicit rollback of an applied CREATE/MODIFY. */
export type FileChangeRollbackBackupType = 'NON_EXISTENT' | 'CONTENT';

export interface WorkspaceFileRollbackRequest {
  rootPath: string;
  filePath: string;
  changeType: FileChangeProposalType;
  /** Content DevPilot wrote during apply — must still match on disk. */
  expectedAppliedContent: string;
  /**
   * CREATE → NON_EXISTENT (delete file).
   * MODIFY → CONTENT (restore restoreContent).
   */
  backupType: FileChangeRollbackBackupType;
  /** Required when backupType === CONTENT. */
  restoreContent?: string | null;
}

export interface WorkspaceFileRollbackResult {
  success: true;
  filePath: string;
  changeType: FileChangeProposalType;
  action: 'DELETED' | 'RESTORED';
}

export interface WorkspaceFileErrorBody {
  error: string;
  code:
    | 'INVALID_PATH'
    | 'NOT_FOUND'
    | 'NOT_DIRECTORY'
    | 'UNSAFE_PATH'
    | 'VALIDATION_FAILED'
    | 'READ_FAILED'
    | 'PROPOSAL_FAILED'
    | 'APPLY_FAILED'
    | 'ROLLBACK_FAILED';
  message: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function looksAbsoluteFilePath(filePath: string): boolean {
  if (filePath.startsWith('/') || filePath.startsWith('\\')) {
    return true;
  }
  // Windows drive-letter paths (e.g. C:\foo or C:/foo)
  return /^[A-Za-z]:[\\/]/.test(filePath);
}

function parseRelativeFilePath(filePathRaw: unknown, fieldName: string): string {
  const filePath = typeof filePathRaw === 'string' ? filePathRaw.trim() : '';
  if (!filePath) {
    throw new Error(`${fieldName} is required`);
  }
  if (filePath.includes('..')) {
    throw new Error(`${fieldName} must be a relative path without ..`);
  }
  if (looksAbsoluteFilePath(filePath)) {
    throw new Error(`${fieldName} must be a workspace-relative path`);
  }
  return filePath.replace(/\\/g, '/');
}

export function isWorkspaceFileReadResult(value: unknown): value is WorkspaceFileReadResult {
  if (!isRecord(value)) return false;
  return (
    typeof value.filePath === 'string' &&
    typeof value.content === 'string' &&
    typeof value.sizeBytes === 'number' &&
    Number.isFinite(value.sizeBytes)
  );
}

export function isWorkspaceFileChangeProposalResult(
  value: unknown,
): value is WorkspaceFileChangeProposalResult {
  if (!isRecord(value)) return false;
  return (
    value.valid === true &&
    typeof value.filePath === 'string' &&
    (value.changeType === 'CREATE' || value.changeType === 'MODIFY') &&
    (value.workspaceId === null || typeof value.workspaceId === 'string') &&
    typeof value.proposedContent === 'string' &&
    typeof value.proposedContentBytes === 'number' &&
    Number.isFinite(value.proposedContentBytes) &&
    (value.currentContent === null || typeof value.currentContent === 'string') &&
    (value.currentContentBytes === null ||
      (typeof value.currentContentBytes === 'number' &&
        Number.isFinite(value.currentContentBytes))) &&
    typeof value.diff === 'string'
  );
}

export function parseWorkspaceFileReadRequest(body: unknown): WorkspaceFileReadRequest {
  if (!isRecord(body)) {
    throw new Error('Request body must be an object');
  }

  const rootPath = typeof body.rootPath === 'string' ? body.rootPath.trim() : '';
  if (!rootPath) {
    throw new Error('rootPath is required');
  }

  return {
    rootPath,
    filePath: parseRelativeFilePath(body.filePath, 'filePath'),
  };
}

export function parseWorkspaceFileChangeProposalRequest(
  body: unknown,
): WorkspaceFileChangeProposalRequest {
  if (!isRecord(body)) {
    throw new Error('Request body must be an object');
  }

  const rootPath = typeof body.rootPath === 'string' ? body.rootPath.trim() : '';
  if (!rootPath) {
    throw new Error('rootPath is required');
  }

  if (body.changeType !== 'CREATE' && body.changeType !== 'MODIFY') {
    throw new Error('changeType must be CREATE or MODIFY');
  }

  if (typeof body.proposedContent !== 'string') {
    throw new Error('proposedContent must be a string');
  }

  const workspaceId =
    typeof body.workspaceId === 'string' && body.workspaceId.trim() !== ''
      ? body.workspaceId.trim()
      : undefined;

  return {
    rootPath,
    workspaceId,
    filePath: parseRelativeFilePath(body.filePath, 'filePath'),
    changeType: body.changeType,
    proposedContent: body.proposedContent,
  };
}

export function isWorkspaceFileApplyResult(value: unknown): value is WorkspaceFileApplyResult {
  if (!isRecord(value)) return false;
  return (
    value.success === true &&
    typeof value.filePath === 'string' &&
    (value.changeType === 'CREATE' || value.changeType === 'MODIFY') &&
    typeof value.bytesWritten === 'number' &&
    Number.isFinite(value.bytesWritten) &&
    (value.previousContentBytes === null ||
      (typeof value.previousContentBytes === 'number' &&
        Number.isFinite(value.previousContentBytes)))
  );
}

export function parseWorkspaceFileApplyRequest(body: unknown): WorkspaceFileApplyRequest {
  if (!isRecord(body)) {
    throw new Error('Request body must be an object');
  }

  const rootPath = typeof body.rootPath === 'string' ? body.rootPath.trim() : '';
  if (!rootPath) {
    throw new Error('rootPath is required');
  }

  if (body.changeType !== 'CREATE' && body.changeType !== 'MODIFY') {
    throw new Error('changeType must be CREATE or MODIFY');
  }

  if (typeof body.proposedContent !== 'string') {
    throw new Error('proposedContent must be a string');
  }

  let expectedCurrentContent: string | null | undefined;
  if (body.expectedCurrentContent === undefined) {
    expectedCurrentContent = undefined;
  } else if (body.expectedCurrentContent === null) {
    expectedCurrentContent = null;
  } else if (typeof body.expectedCurrentContent === 'string') {
    expectedCurrentContent = body.expectedCurrentContent;
  } else {
    throw new Error('expectedCurrentContent must be a string or null');
  }

  if (body.changeType === 'MODIFY' && typeof expectedCurrentContent !== 'string') {
    throw new Error('expectedCurrentContent is required for MODIFY');
  }

  return {
    rootPath,
    filePath: parseRelativeFilePath(body.filePath, 'filePath'),
    changeType: body.changeType,
    proposedContent: body.proposedContent,
    expectedCurrentContent: body.changeType === 'CREATE' ? null : expectedCurrentContent,
  };
}

export function isWorkspaceFileRollbackResult(
  value: unknown,
): value is WorkspaceFileRollbackResult {
  if (!isRecord(value)) return false;
  return (
    value.success === true &&
    typeof value.filePath === 'string' &&
    (value.changeType === 'CREATE' || value.changeType === 'MODIFY') &&
    (value.action === 'DELETED' || value.action === 'RESTORED')
  );
}

export function parseWorkspaceFileRollbackRequest(body: unknown): WorkspaceFileRollbackRequest {
  if (!isRecord(body)) {
    throw new Error('Request body must be an object');
  }

  const rootPath = typeof body.rootPath === 'string' ? body.rootPath.trim() : '';
  if (!rootPath) {
    throw new Error('rootPath is required');
  }

  if (body.changeType !== 'CREATE' && body.changeType !== 'MODIFY') {
    throw new Error('changeType must be CREATE or MODIFY');
  }

  if (typeof body.expectedAppliedContent !== 'string') {
    throw new Error('expectedAppliedContent must be a string');
  }

  if (body.backupType !== 'NON_EXISTENT' && body.backupType !== 'CONTENT') {
    throw new Error('backupType must be NON_EXISTENT or CONTENT');
  }

  if (body.changeType === 'CREATE' && body.backupType !== 'NON_EXISTENT') {
    throw new Error('CREATE rollback requires backupType NON_EXISTENT');
  }
  if (body.changeType === 'MODIFY' && body.backupType !== 'CONTENT') {
    throw new Error('MODIFY rollback requires backupType CONTENT');
  }

  let restoreContent: string | null | undefined;
  if (body.restoreContent === undefined) {
    restoreContent = undefined;
  } else if (body.restoreContent === null) {
    restoreContent = null;
  } else if (typeof body.restoreContent === 'string') {
    restoreContent = body.restoreContent;
  } else {
    throw new Error('restoreContent must be a string or null');
  }

  if (body.backupType === 'CONTENT' && typeof restoreContent !== 'string') {
    throw new Error('restoreContent is required for CONTENT backup rollback');
  }

  return {
    rootPath,
    filePath: parseRelativeFilePath(body.filePath, 'filePath'),
    changeType: body.changeType,
    expectedAppliedContent: body.expectedAppliedContent,
    backupType: body.backupType,
    restoreContent: body.backupType === 'NON_EXISTENT' ? null : restoreContent,
  };
}
