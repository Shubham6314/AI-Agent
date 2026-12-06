import path from 'node:path';
import { BINARY_EXTENSIONS, IGNORED_DIRECTORY_NAMES } from '../scanner/constants';
import { isSensitiveBasename } from '../scanner/path-safety';

/** Directory basenames never walked during indexing. */
export const INDEX_IGNORED_DIRECTORIES = new Set([
  ...IGNORED_DIRECTORY_NAMES,
]);

/** Basename patterns excluded from indexing (tests, declaration stubs, etc.). */
export const INDEX_EXCLUDED_BASENAME_PATTERNS: RegExp[] = [
  /\.spec\.[cm]?[jt]sx?$/i,
  /\.test\.[cm]?[jt]sx?$/i,
  /\.d\.ts$/i,
];

/**
 * Relative path segments that must not be indexed.
 * Keep SQL/Markdown eligible; only exclude generated Prisma clients and build artifacts.
 */
export const INDEX_EXCLUDED_PATH_SEGMENTS = [
  'node_modules/',
  '.git/',
  'dist/',
  'build/',
  'coverage/',
  '.next/',
  'src/generated/prisma/',
  'generated/prisma/',
  '.prisma/',
] as const;

export function normalizeIndexRelativePath(relativePath: string): string {
  return relativePath.replace(/\\/g, '/');
}

export function isIgnoredIndexDirectory(name: string): boolean {
  return INDEX_IGNORED_DIRECTORIES.has(name);
}

export function isExcludedIndexPath(relativePath: string): boolean {
  const normalized = normalizeIndexRelativePath(relativePath);
  const basename = path.basename(normalized);

  if (isSensitiveBasename(basename)) {
    return true;
  }

  if (INDEX_EXCLUDED_BASENAME_PATTERNS.some((pattern) => pattern.test(basename))) {
    return true;
  }

  const lower = `${normalized.toLowerCase()}/`;
  if (
    INDEX_EXCLUDED_PATH_SEGMENTS.some(
      (segment) => lower.includes(`/${segment}`) || normalized.toLowerCase().startsWith(segment),
    )
  ) {
    return true;
  }

  const ext = path.extname(basename).toLowerCase();
  if (BINARY_EXTENSIONS.has(ext)) {
    return true;
  }

  return false;
}

/** True when walking into this relative directory should be skipped entirely. */
export function shouldSkipIndexDirectory(relativeDir: string, dirName: string): boolean {
  if (isIgnoredIndexDirectory(dirName)) {
    return true;
  }
  const candidate = relativeDir ? `${relativeDir}/${dirName}` : dirName;
  const normalized = normalizeIndexRelativePath(candidate).toLowerCase();
  return (
    normalized === 'src/generated/prisma' ||
    normalized.endsWith('/src/generated/prisma') ||
    normalized === 'generated/prisma' ||
    normalized.endsWith('/generated/prisma') ||
    normalized.includes('/.prisma/') ||
    normalized.endsWith('/.prisma')
  );
}
