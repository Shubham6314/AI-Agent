/** Extensions eligible for source indexing (subset of scannable text sources). */
export const INDEXABLE_EXTENSIONS = new Set([
  '.ts',
  '.tsx',
  '.js',
  '.jsx',
  '.mjs',
  '.cjs',
  '.py',
  '.java',
  '.sql',
  '.prisma',
  '.json',
  '.md',
  '.yml',
  '.yaml',
  '.toml',
  '.xml',
  '.html',
  '.css',
  '.scss',
  '.go',
  '.rs',
  '.kt',
  '.cs',
  '.rb',
  '.php',
  '.vue',
  '.svelte',
]);

export const INDEX_LIMITS = {
  maxDepth: 8,
  maxFiles: 400,
  maxFileBytes: 256 * 1024,
  maxChunkChars: 2_400,
  maxChunkLines: 80,
  maxChunksPerFile: 80,
} as const;

/** Prefer splitting before lines that look like declarations. */
export const BOUNDARY_LINE =
  /^\s*(export\s+)?(default\s+)?(async\s+)?(function|class|interface|type|enum|const|let|var|def|public|private|protected|static|fn|impl|mod|package|struct)\b/;
