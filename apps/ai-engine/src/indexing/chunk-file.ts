import { readFile } from 'node:fs/promises';
import path from 'node:path';
import type { IndexChunkFileResult } from '@devpilot/shared-types';
import { EXTENSION_LANGUAGE_MAP } from '../scanner/constants';
import {
  assertWorkspaceDirectory,
  resolveSafePath,
  ScanPathError,
} from '../scanner/path-safety';
import { chunkSourceFile } from './chunker';
import { INDEX_LIMITS, INDEXABLE_EXTENSIONS } from './constants';
import { isExcludedIndexPath } from './exclusions';

export async function chunkWorkspaceFile(
  rootPath: string,
  relativeFilePath: string,
): Promise<IndexChunkFileResult> {
  const workspaceRealRoot = await assertWorkspaceDirectory(rootPath);
  const normalizedRel = relativeFilePath.replace(/\\/g, '/');
  const basename = path.basename(normalizedRel);

  if (isExcludedIndexPath(normalizedRel)) {
    throw new ScanPathError('Refusing to index excluded or sensitive file', 'UNSAFE_PATH');
  }

  const ext = path.extname(basename).toLowerCase();
  if (!INDEXABLE_EXTENSIONS.has(ext)) {
    throw new ScanPathError('File type is not indexable', 'INVALID_PATH');
  }

  const { realPath } = await resolveSafePath(workspaceRealRoot, normalizedRel);
  const source = await readFile(realPath, 'utf8');
  if (Buffer.byteLength(source, 'utf8') > INDEX_LIMITS.maxFileBytes) {
    throw new ScanPathError('File exceeds indexing size limit', 'INVALID_PATH');
  }

  const language = EXTENSION_LANGUAGE_MAP[ext] ?? null;
  const chunks = chunkSourceFile(normalizedRel, language, source);

  return {
    filePath: normalizedRel,
    language,
    chunks,
  };
}
