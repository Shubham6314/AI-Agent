import { open, readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import type {
  FileChangeProposalType,
  WorkspaceFileApplyResult,
} from '@devpilot/shared-types';
import {
  assertWorkspaceDirectory,
  resolveSafeCreatePath,
  resolveSafePath,
  ScanPathError,
} from '../scanner/path-safety';
import { atomicReplaceFile } from './atomic-write';
import { FILE_READ_LIMITS } from './read-file';
import { assertSafeRelativeFilePath } from './relative-path';

export interface ApplyWorkspaceFileChangeInput {
  rootPath: string;
  filePath: string;
  changeType: FileChangeProposalType;
  proposedContent: string;
  expectedCurrentContent?: string | null;
}

/**
 * Apply a CREATE/MODIFY under a registered workspace root.
 * Re-validates all path-safety rules; never a generic arbitrary writer.
 */
export async function applyWorkspaceFileChange(
  input: ApplyWorkspaceFileChangeInput,
): Promise<WorkspaceFileApplyResult> {
  const changeType = input.changeType;
  if (changeType !== 'CREATE' && changeType !== 'MODIFY') {
    throw new ScanPathError('changeType must be CREATE or MODIFY', 'INVALID_PATH');
  }

  if (typeof input.proposedContent !== 'string') {
    throw new ScanPathError('proposedContent must be a string', 'INVALID_PATH');
  }

  const bytesWritten = Buffer.byteLength(input.proposedContent, 'utf8');
  if (bytesWritten > FILE_READ_LIMITS.maxFileBytes) {
    throw new ScanPathError('proposedContent exceeds maximum size', 'INVALID_PATH');
  }

  const workspaceRealRoot = await assertWorkspaceDirectory(input.rootPath);
  const normalizedRel = assertSafeRelativeFilePath(input.filePath);

  if (changeType === 'CREATE') {
    return applyCreate(workspaceRealRoot, normalizedRel, input.proposedContent, bytesWritten);
  }

  if (typeof input.expectedCurrentContent !== 'string') {
    throw new ScanPathError(
      'expectedCurrentContent is required for MODIFY apply',
      'INVALID_PATH',
    );
  }

  return applyModify(
    workspaceRealRoot,
    normalizedRel,
    input.proposedContent,
    input.expectedCurrentContent,
    bytesWritten,
  );
}

async function applyCreate(
  workspaceRealRoot: string,
  normalizedRel: string,
  proposedContent: string,
  bytesWritten: number,
): Promise<WorkspaceFileApplyResult> {
  const { absolutePath } = await resolveSafeCreatePath(workspaceRealRoot, normalizedRel);

  // Immediate parent must already exist (this milestone does not mkdir).
  const parentAbs = path.dirname(absolutePath);
  const parentRel = path.relative(workspaceRealRoot, parentAbs);
  const parentCandidate = parentRel === '' ? '.' : parentRel;
  await resolveSafePath(workspaceRealRoot, parentCandidate);

  // Reject if the target already exists (including symlink nodes).
  try {
    await stat(absolutePath);
    throw new ScanPathError('File already exists; CREATE cannot overwrite', 'INVALID_PATH');
  } catch (error: unknown) {
    if (error instanceof ScanPathError) {
      throw error;
    }
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
      throw new ScanPathError(`Unable to stat target path: ${normalizedRel}`, 'INVALID_PATH');
    }
  }

  let handle;
  try {
    // Exclusive create — fails if another process races the file into existence.
    handle = await open(absolutePath, 'wx');
    await handle.writeFile(proposedContent, 'utf8');
  } catch (error: unknown) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') {
      throw new ScanPathError('File already exists; CREATE cannot overwrite', 'INVALID_PATH');
    }
    throw error;
  } finally {
    await handle?.close().catch(() => undefined);
  }

  return {
    success: true,
    filePath: normalizedRel,
    changeType: 'CREATE',
    bytesWritten,
    previousContentBytes: null,
  };
}

async function applyModify(
  workspaceRealRoot: string,
  normalizedRel: string,
  proposedContent: string,
  expectedCurrentContent: string,
  bytesWritten: number,
): Promise<WorkspaceFileApplyResult> {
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

  const currentContent = await readFile(realPath, 'utf8');
  if (currentContent !== expectedCurrentContent) {
    throw new ScanPathError(
      'File content has changed since the proposal; refusing stale MODIFY',
      'INVALID_PATH',
    );
  }

  const previousContentBytes = Buffer.byteLength(currentContent, 'utf8');
  await atomicReplaceFile(realPath, proposedContent);

  return {
    success: true,
    filePath: normalizedRel,
    changeType: 'MODIFY',
    bytesWritten,
    previousContentBytes,
  };
}
