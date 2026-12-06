import path from 'node:path';
import {
  isAbsolutePath,
  isSensitiveBasename,
  ScanPathError,
} from '../scanner/path-safety';

/**
 * Normalize and reject unsafe workspace-relative file paths.
 * Shared by read and propose; does not touch the filesystem.
 */
export function assertSafeRelativeFilePath(relativeFilePath: string): string {
  const normalizedRel = relativeFilePath.replace(/\\/g, '/').trim();

  if (!normalizedRel) {
    throw new ScanPathError('filePath is required', 'INVALID_PATH');
  }

  if (normalizedRel.includes('..')) {
    throw new ScanPathError('filePath must not contain .. segments', 'INVALID_PATH');
  }

  if (isAbsolutePath(normalizedRel)) {
    throw new ScanPathError('filePath must be a workspace-relative path', 'INVALID_PATH');
  }

  const basename = path.basename(normalizedRel);
  if (isSensitiveBasename(basename)) {
    throw new ScanPathError('Refusing to access sensitive file', 'UNSAFE_PATH');
  }

  return normalizedRel;
}
