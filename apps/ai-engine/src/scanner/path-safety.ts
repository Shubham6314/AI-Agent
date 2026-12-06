import { lstat, realpath } from 'node:fs/promises';
import path from 'node:path';
import { SENSITIVE_BASENAME_PATTERNS } from './constants';

export class ScanPathError extends Error {
  constructor(
    message: string,
    readonly code: 'INVALID_PATH' | 'NOT_FOUND' | 'NOT_DIRECTORY' | 'UNSAFE_PATH',
  ) {
    super(message);
    this.name = 'ScanPathError';
  }
}

export function isAbsolutePath(input: string): boolean {
  return path.isAbsolute(input);
}

export function isSensitiveBasename(basename: string): boolean {
  return SENSITIVE_BASENAME_PATTERNS.some((pattern) => pattern.test(basename));
}

/**
 * Resolves and validates that `candidate` is an absolute directory under the
 * registered workspace root. Rejects traversal outside the root and broken links.
 */
export async function resolveSafePath(
  workspaceRoot: string,
  candidate: string,
): Promise<{ absolutePath: string; realPath: string }> {
  if (!isAbsolutePath(workspaceRoot)) {
    throw new ScanPathError('Workspace root must be an absolute path', 'INVALID_PATH');
  }

  const normalizedRoot = path.normalize(workspaceRoot);
  const absoluteCandidate = path.normalize(
    path.isAbsolute(candidate) ? candidate : path.join(normalizedRoot, candidate),
  );

  let rootReal: string;
  try {
    rootReal = await realpath(normalizedRoot);
  } catch {
    throw new ScanPathError(`Workspace root does not exist: ${normalizedRoot}`, 'NOT_FOUND');
  }

  let candidateReal: string;
  try {
    candidateReal = await realpath(absoluteCandidate);
  } catch {
    throw new ScanPathError(`Path does not exist: ${absoluteCandidate}`, 'NOT_FOUND');
  }

  const rootPrefix = rootReal.endsWith(path.sep) ? rootReal : `${rootReal}${path.sep}`;
  if (candidateReal !== rootReal && !candidateReal.startsWith(rootPrefix)) {
    throw new ScanPathError('Path escapes the registered workspace root', 'UNSAFE_PATH');
  }

  return { absolutePath: absoluteCandidate, realPath: candidateReal };
}

export async function assertWorkspaceDirectory(rootPath: string): Promise<string> {
  if (!isAbsolutePath(rootPath)) {
    throw new ScanPathError('rootPath must be an absolute path', 'INVALID_PATH');
  }

  const normalized = path.normalize(rootPath.trim());

  let stats;
  try {
    stats = await lstat(normalized);
  } catch {
    throw new ScanPathError(`Directory not found: ${normalized}`, 'NOT_FOUND');
  }

  if (stats.isSymbolicLink()) {
    // Allow the workspace root itself to be a symlink, but resolve and verify it is a directory.
    const real = await realpath(normalized);
    const realStats = await lstat(real);
    if (!realStats.isDirectory()) {
      throw new ScanPathError('rootPath must be a directory', 'NOT_DIRECTORY');
    }
    return real;
  }

  if (!stats.isDirectory()) {
    throw new ScanPathError('rootPath must be a directory', 'NOT_DIRECTORY');
  }

  return realpath(normalized);
}

/**
 * Returns true when following this entry would leave the workspace (symlink escape).
 */
export async function isSymlinkEscape(
  workspaceRealRoot: string,
  entryAbsolutePath: string,
): Promise<boolean> {
  try {
    const stats = await lstat(entryAbsolutePath);
    if (!stats.isSymbolicLink()) {
      return false;
    }
    const targetReal = await realpath(entryAbsolutePath);
    const rootPrefix = workspaceRealRoot.endsWith(path.sep)
      ? workspaceRealRoot
      : `${workspaceRealRoot}${path.sep}`;
    return targetReal !== workspaceRealRoot && !targetReal.startsWith(rootPrefix);
  } catch {
    // Broken symlink — treat as unsafe / skip.
    return true;
  }
}

/**
 * Validates that a not-yet-existing file path would remain inside the workspace.
 * Does not create the file and does not alter {@link resolveSafePath} behavior.
 *
 * Ensures:
 * - the normalized absolute target stays under the real workspace root (lexical)
 * - an existing parent/ancestor directory is inside the workspace via {@link resolveSafePath}
 *   (rejects symlink-escaping parents)
 */
export async function resolveSafeCreatePath(
  workspaceRoot: string,
  candidate: string,
): Promise<{ absolutePath: string; parentRealPath: string }> {
  if (!isAbsolutePath(workspaceRoot)) {
    throw new ScanPathError('Workspace root must be an absolute path', 'INVALID_PATH');
  }

  const normalizedRoot = path.normalize(workspaceRoot);
  const absoluteCandidate = path.normalize(
    path.isAbsolute(candidate) ? candidate : path.join(normalizedRoot, candidate),
  );

  let rootReal: string;
  try {
    rootReal = await realpath(normalizedRoot);
  } catch {
    throw new ScanPathError(`Workspace root does not exist: ${normalizedRoot}`, 'NOT_FOUND');
  }

  const relativeFromRoot = path.relative(rootReal, absoluteCandidate);
  if (
    relativeFromRoot === '' ||
    relativeFromRoot.startsWith(`..${path.sep}`) ||
    relativeFromRoot === '..' ||
    path.isAbsolute(relativeFromRoot)
  ) {
    throw new ScanPathError(
      relativeFromRoot === ''
        ? 'filePath must be a file inside the workspace'
        : 'Path escapes the registered workspace root',
      relativeFromRoot === '' ? 'INVALID_PATH' : 'UNSAFE_PATH',
    );
  }

  // Walk up until an existing directory is found; every step must stay under the root.
  let parentAbs = path.dirname(absoluteCandidate);
  while (true) {
    const parentRel = path.relative(rootReal, parentAbs);
    if (
      parentRel.startsWith(`..${path.sep}`) ||
      parentRel === '..' ||
      path.isAbsolute(parentRel)
    ) {
      throw new ScanPathError('Path escapes the registered workspace root', 'UNSAFE_PATH');
    }

    const parentCandidate = parentRel === '' ? '.' : parentRel;
    try {
      const { realPath: parentRealPath } = await resolveSafePath(rootReal, parentCandidate);
      return { absolutePath: absoluteCandidate, parentRealPath };
    } catch (error: unknown) {
      if (!(error instanceof ScanPathError) || error.code !== 'NOT_FOUND') {
        throw error;
      }

      if (parentAbs === rootReal) {
        throw error;
      }

      const nextParent = path.dirname(parentAbs);
      if (nextParent === parentAbs) {
        throw new ScanPathError('Path escapes the registered workspace root', 'UNSAFE_PATH');
      }
      parentAbs = nextParent;
    }
  }
}
