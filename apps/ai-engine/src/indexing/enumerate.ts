import { readdir, stat } from 'node:fs/promises';
import path from 'node:path';
import type { IndexableFileInfo, IndexEnumerateResult } from '@devpilot/shared-types';
import { EXTENSION_LANGUAGE_MAP } from '../scanner/constants';
import {
  assertWorkspaceDirectory,
  isSymlinkEscape,
} from '../scanner/path-safety';
import { INDEX_LIMITS, INDEXABLE_EXTENSIONS } from './constants';
import {
  isExcludedIndexPath,
  shouldSkipIndexDirectory,
} from './exclusions';

export async function enumerateIndexableFiles(rootPath: string): Promise<IndexEnumerateResult> {
  const workspaceRealRoot = await assertWorkspaceDirectory(rootPath);
  const files: IndexableFileInfo[] = [];
  const warnings: string[] = [];
  let truncated = false;

  async function walk(absoluteDir: string, relativeDir: string, depth: number): Promise<void> {
    if (truncated) return;
    if (depth > INDEX_LIMITS.maxDepth) {
      truncated = true;
      warnings.push(`Maximum depth of ${INDEX_LIMITS.maxDepth} reached`);
      return;
    }

    let entries;
    try {
      entries = await readdir(absoluteDir, { withFileTypes: true });
    } catch {
      warnings.push(`Unable to read directory: ${relativeDir || '.'}`);
      return;
    }

    entries.sort((a, b) => a.name.localeCompare(b.name));

    for (const entry of entries) {
      if (truncated) break;
      const absolutePath = path.join(absoluteDir, entry.name);
      const relativePath = relativeDir ? path.join(relativeDir, entry.name) : entry.name;
      const normalizedRel = relativePath.replace(/\\/g, '/');

      if (await isSymlinkEscape(workspaceRealRoot, absolutePath)) {
        warnings.push(`Skipped symlink escaping workspace: ${normalizedRel}`);
        continue;
      }

      if (entry.isDirectory()) {
        if (shouldSkipIndexDirectory(relativeDir.replace(/\\/g, '/'), entry.name)) {
          continue;
        }
        await walk(absolutePath, relativePath, depth + 1);
        continue;
      }

      if (!entry.isFile() && !entry.isSymbolicLink()) continue;
      if (isExcludedIndexPath(normalizedRel)) continue;

      const ext = path.extname(entry.name).toLowerCase();
      if (!INDEXABLE_EXTENSIONS.has(ext)) continue;

      let sizeBytes = 0;
      try {
        const fileStat = await stat(absolutePath);
        sizeBytes = fileStat.size;
      } catch {
        warnings.push(`Unable to stat file: ${normalizedRel}`);
        continue;
      }

      if (sizeBytes > INDEX_LIMITS.maxFileBytes) {
        warnings.push(`Skipped oversized file: ${normalizedRel}`);
        continue;
      }

      if (files.length >= INDEX_LIMITS.maxFiles) {
        truncated = true;
        warnings.push(`Maximum file limit of ${INDEX_LIMITS.maxFiles} reached`);
        break;
      }

      files.push({
        path: normalizedRel,
        language: EXTENSION_LANGUAGE_MAP[ext] ?? null,
        sizeBytes,
      });
    }
  }

  await walk(workspaceRealRoot, '', 0);

  return {
    rootPath: workspaceRealRoot,
    files,
    truncated,
    warnings,
  };
}
