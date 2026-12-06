import { readFile, stat } from 'node:fs/promises';
import type { WorkspaceFileReadResult } from '@devpilot/shared-types';
import {
  assertWorkspaceDirectory,
  resolveSafePath,
  ScanPathError,
} from '../scanner/path-safety';
import { assertSafeRelativeFilePath } from './relative-path';

/** Soft ceiling for a single workspace file read (UTF-8). */
export const FILE_READ_LIMITS = {
  maxFileBytes: 1024 * 1024,
} as const;

/**
 * Read a single file under a registered workspace root.
 * Read-only: never creates, writes, renames, or deletes.
 */
export async function readWorkspaceFile(
  rootPath: string,
  relativeFilePath: string,
): Promise<WorkspaceFileReadResult> {
  const workspaceRealRoot = await assertWorkspaceDirectory(rootPath);
  const normalizedRel = assertSafeRelativeFilePath(relativeFilePath);

  // resolveSafePath realpath-checks the candidate and rejects workspace escapes
  // (including symlink-based escapes).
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

  if (stats.size > FILE_READ_LIMITS.maxFileBytes) {
    throw new ScanPathError('File exceeds maximum read size', 'INVALID_PATH');
  }

  const content = await readFile(realPath, 'utf8');
  const sizeBytes = Buffer.byteLength(content, 'utf8');

  return {
    filePath: normalizedRel,
    content,
    sizeBytes,
  };
}
