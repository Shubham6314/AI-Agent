import { readFile, stat, unlink } from 'node:fs/promises';
import type {
  FileChangeProposalType,
  WorkspaceFileRollbackResult,
} from '@devpilot/shared-types';
import {
  assertWorkspaceDirectory,
  resolveSafePath,
  ScanPathError,
} from '../scanner/path-safety';
import { atomicReplaceFile } from './atomic-write';
import { assertSafeRelativeFilePath } from './relative-path';

export interface RollbackWorkspaceFileChangeInput {
  rootPath: string;
  filePath: string;
  changeType: FileChangeProposalType;
  expectedAppliedContent: string;
  backupType: 'NON_EXISTENT' | 'CONTENT';
  restoreContent?: string | null;
}

/**
 * Explicitly roll back an applied CREATE/MODIFY.
 * Re-validates path safety and refuses to touch files that diverged after apply.
 */
export async function rollbackWorkspaceFileChange(
  input: RollbackWorkspaceFileChangeInput,
): Promise<WorkspaceFileRollbackResult> {
  const changeType = input.changeType;
  if (changeType !== 'CREATE' && changeType !== 'MODIFY') {
    throw new ScanPathError('changeType must be CREATE or MODIFY', 'INVALID_PATH');
  }
  if (typeof input.expectedAppliedContent !== 'string') {
    throw new ScanPathError('expectedAppliedContent must be a string', 'INVALID_PATH');
  }

  const workspaceRealRoot = await assertWorkspaceDirectory(input.rootPath);
  const normalizedRel = assertSafeRelativeFilePath(input.filePath);

  if (changeType === 'CREATE') {
    if (input.backupType !== 'NON_EXISTENT') {
      throw new ScanPathError('CREATE rollback requires NON_EXISTENT backup', 'INVALID_PATH');
    }
    return rollbackCreate(workspaceRealRoot, normalizedRel, input.expectedAppliedContent);
  }

  if (input.backupType !== 'CONTENT' || typeof input.restoreContent !== 'string') {
    throw new ScanPathError(
      'MODIFY rollback requires CONTENT backup with restoreContent',
      'INVALID_PATH',
    );
  }

  return rollbackModify(
    workspaceRealRoot,
    normalizedRel,
    input.expectedAppliedContent,
    input.restoreContent,
  );
}

async function rollbackCreate(
  workspaceRealRoot: string,
  normalizedRel: string,
  expectedAppliedContent: string,
): Promise<WorkspaceFileRollbackResult> {
  const { realPath } = await resolveSafePath(workspaceRealRoot, normalizedRel);

  let stats;
  try {
    stats = await stat(realPath);
  } catch {
    throw new ScanPathError(`Path does not exist: ${normalizedRel}`, 'NOT_FOUND');
  }
  if (!stats.isFile()) {
    throw new ScanPathError('Path is not a regular file', 'INVALID_PATH');
  }

  const current = await readFile(realPath, 'utf8');
  if (current !== expectedAppliedContent) {
    throw new ScanPathError(
      'Created file has changed since apply; refusing CREATE rollback',
      'INVALID_PATH',
    );
  }

  await unlink(realPath);

  return {
    success: true,
    filePath: normalizedRel,
    changeType: 'CREATE',
    action: 'DELETED',
  };
}

async function rollbackModify(
  workspaceRealRoot: string,
  normalizedRel: string,
  expectedAppliedContent: string,
  restoreContent: string,
): Promise<WorkspaceFileRollbackResult> {
  const { realPath } = await resolveSafePath(workspaceRealRoot, normalizedRel);

  let stats;
  try {
    stats = await stat(realPath);
  } catch {
    throw new ScanPathError(`Path does not exist: ${normalizedRel}`, 'NOT_FOUND');
  }
  if (!stats.isFile()) {
    throw new ScanPathError('Path is not a regular file', 'INVALID_PATH');
  }

  const current = await readFile(realPath, 'utf8');
  if (current !== expectedAppliedContent) {
    throw new ScanPathError(
      'File has changed since apply; refusing MODIFY rollback',
      'INVALID_PATH',
    );
  }

  await atomicReplaceFile(realPath, restoreContent);

  return {
    success: true,
    filePath: normalizedRel,
    changeType: 'MODIFY',
    action: 'RESTORED',
  };
}
