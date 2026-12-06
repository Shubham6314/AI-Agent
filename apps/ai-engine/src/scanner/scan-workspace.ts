import { open, readdir } from 'node:fs/promises';
import path from 'node:path';
import type { WorkspaceScanResult, WorkspaceTreeNode } from '@devpilot/shared-types';
import {
  BINARY_EXTENSIONS,
  IGNORED_DIRECTORY_NAMES,
  SCAN_LIMITS,
} from './constants';
import {
  aggregateLanguages,
  detectFrameworksFromManifest,
  frameworksFromMap,
  shouldReadManifest,
} from './detect';
import {
  assertWorkspaceDirectory,
  isSensitiveBasename,
  isSymlinkEscape,
  ScanPathError,
} from './path-safety';

interface ScanState {
  fileCount: number;
  directoryCount: number;
  ignoredCount: number;
  truncated: boolean;
  treeNodes: number;
  fileNames: string[];
  frameworks: Map<string, Set<string>>;
  warnings: string[];
}

async function readManifestSafe(
  absolutePath: string,
  maxBytes: number,
): Promise<string | null> {
  const handle = await open(absolutePath, 'r');
  try {
    const stat = await handle.stat();
    if (stat.size > maxBytes) {
      return null;
    }
    const buffer = Buffer.alloc(Number(stat.size));
    await handle.read(buffer, 0, buffer.length, 0);
    return buffer.toString('utf8');
  } finally {
    await handle.close();
  }
}

async function walkDirectory(
  workspaceRealRoot: string,
  absoluteDir: string,
  relativeDir: string,
  depth: number,
  state: ScanState,
): Promise<WorkspaceTreeNode[]> {
  if (state.truncated) {
    return [];
  }
  if (depth > SCAN_LIMITS.maxDepth) {
    state.truncated = true;
    state.warnings.push(`Maximum depth of ${SCAN_LIMITS.maxDepth} reached`);
    return [];
  }

  let entries;
  try {
    entries = await readdir(absoluteDir, { withFileTypes: true });
  } catch {
    state.warnings.push(`Unable to read directory: ${relativeDir || '.'}`);
    return [];
  }

  entries.sort((a, b) => a.name.localeCompare(b.name));
  const children: WorkspaceTreeNode[] = [];

  for (const entry of entries) {
    if (state.truncated) break;
    if (state.treeNodes >= SCAN_LIMITS.maxTreeNodes) {
      state.truncated = true;
      state.warnings.push(`Maximum tree node limit of ${SCAN_LIMITS.maxTreeNodes} reached`);
      break;
    }

    const absolutePath = path.join(absoluteDir, entry.name);
    const relativePath = relativeDir ? path.join(relativeDir, entry.name) : entry.name;

    if (await isSymlinkEscape(workspaceRealRoot, absolutePath)) {
      state.ignoredCount += 1;
      state.warnings.push(`Skipped symlink escaping workspace: ${relativePath}`);
      continue;
    }

    if (entry.isDirectory()) {
      if (IGNORED_DIRECTORY_NAMES.has(entry.name)) {
        state.ignoredCount += 1;
        continue;
      }
      if (state.directoryCount >= SCAN_LIMITS.maxDirectories) {
        state.truncated = true;
        state.warnings.push(`Maximum directory limit of ${SCAN_LIMITS.maxDirectories} reached`);
        break;
      }

      state.directoryCount += 1;
      state.treeNodes += 1;
      const node: WorkspaceTreeNode = {
        name: entry.name,
        path: relativePath.replace(/\\/g, '/'),
        type: 'directory',
        children: await walkDirectory(
          workspaceRealRoot,
          absolutePath,
          relativePath,
          depth + 1,
          state,
        ),
      };
      children.push(node);
      continue;
    }

    if (!entry.isFile() && !entry.isSymbolicLink()) {
      state.ignoredCount += 1;
      continue;
    }

    // Symlink-to-file already checked for escape; treat as file listing only.
    if (isSensitiveBasename(entry.name)) {
      state.ignoredCount += 1;
      continue;
    }

    const ext = path.extname(entry.name).toLowerCase();
    if (BINARY_EXTENSIONS.has(ext)) {
      state.ignoredCount += 1;
      continue;
    }

    if (state.fileCount >= SCAN_LIMITS.maxFiles) {
      state.truncated = true;
      state.warnings.push(`Maximum file limit of ${SCAN_LIMITS.maxFiles} reached`);
      break;
    }

    state.fileCount += 1;
    state.treeNodes += 1;
    state.fileNames.push(entry.name);

    if (shouldReadManifest(entry.name)) {
      try {
        const content = await readManifestSafe(absolutePath, SCAN_LIMITS.maxManifestBytes);
        detectFrameworksFromManifest(
          entry.name,
          relativePath.replace(/\\/g, '/'),
          content,
          state.frameworks,
        );
        if (content === null) {
          state.warnings.push(`Manifest skipped (too large): ${relativePath}`);
        }
      } catch {
        state.warnings.push(`Unable to read manifest: ${relativePath}`);
        detectFrameworksFromManifest(
          entry.name,
          relativePath.replace(/\\/g, '/'),
          null,
          state.frameworks,
        );
      }
    }

    children.push({
      name: entry.name,
      path: relativePath.replace(/\\/g, '/'),
      type: 'file',
    });
  }

  return children;
}

export async function scanWorkspace(rootPath: string): Promise<WorkspaceScanResult> {
  const workspaceRealRoot = await assertWorkspaceDirectory(rootPath);
  const state: ScanState = {
    fileCount: 0,
    directoryCount: 0,
    ignoredCount: 0,
    truncated: false,
    treeNodes: 1,
    fileNames: [],
    frameworks: new Map(),
    warnings: [],
  };

  const children = await walkDirectory(workspaceRealRoot, workspaceRealRoot, '', 0, state);
  const rootName = path.basename(workspaceRealRoot) || workspaceRealRoot;

  return {
    rootPath: workspaceRealRoot,
    scannedAt: new Date().toISOString(),
    languages: aggregateLanguages(state.fileNames),
    frameworks: frameworksFromMap(state.frameworks),
    fileCount: state.fileCount,
    directoryCount: state.directoryCount,
    ignoredCount: state.ignoredCount,
    truncated: state.truncated,
    tree: {
      name: rootName,
      path: '.',
      type: 'directory',
      children,
    },
    warnings: state.warnings,
  };
}

export { ScanPathError };
