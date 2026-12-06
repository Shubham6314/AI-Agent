/**
 * Deterministic extraction and enforcement of explicit user file constraints.
 * Milestone 7.1.3F — not an LLM-based extractor; regex/rule based only.
 */

import path from 'node:path';

export interface TaskFileConstraints {
  /**
   * Resolved workspace-relative allowlist, or null when unrestricted / unresolved.
   * Enforcement runs only when this is a non-empty array.
   */
  allowedFilePaths: string[] | null;
  /** True when `allowedFilePaths` is a non-empty resolved allowlist. */
  hasExplicitFileAllowlist: boolean;
  /**
   * True when the user stated an explicit file restriction that could not be
   * parsed into a safe allowlist. Callers must not treat the task as unrestricted.
   */
  hasUnresolvedExplicitRestriction: boolean;
  /** Ambiguity / rejection notes when a stated restriction could not be applied. */
  notes: string[];
}

export interface PathAllowlistViolation {
  path: string;
  message: string;
}

export type PathAllowlistValidation =
  | { ok: true }
  | { ok: false; violations: PathAllowlistViolation[]; allowedFilePaths: string[] };

const CASE_INSENSITIVE_PATHS = process.platform === 'win32';

function looksAbsoluteFilePath(filePath: string): boolean {
  if (filePath.startsWith('/') || filePath.startsWith('\\')) return true;
  return /^[A-Za-z]:[\\/]/.test(filePath);
}

/**
 * Strip trailing sentence/list punctuation that often sticks to unquoted paths
 * in task text (e.g. `Modify only src/foo.ts.` → `src/foo.ts`).
 */
export function stripTrailingPathPunctuation(filePath: string): string {
  return filePath.replace(/[.,;:!?)\]]+$/g, '');
}

/**
 * Normalize a workspace-relative path for storage and comparison.
 * Rejects empty, absolute, and traversal paths.
 */
export function normalizeConstraintFilePath(filePath: string): string {
  const trimmed = stripTrailingPathPunctuation(filePath.trim().replace(/\\/g, '/'));
  if (!trimmed) {
    throw new Error('filePath is required');
  }
  if (trimmed.includes('..')) {
    throw new Error('filePath must be a relative path without ..');
  }
  if (looksAbsoluteFilePath(trimmed)) {
    throw new Error('filePath must be a workspace-relative path');
  }
  // Drop a single leading ./ for stable relative form.
  return trimmed.replace(/^\.\//, '');
}

export function tryNormalizeConstraintFilePath(
  filePath: string,
): { ok: true; path: string } | { ok: false; reason: string } {
  try {
    return { ok: true, path: normalizeConstraintFilePath(filePath) };
  } catch (error: unknown) {
    return {
      ok: false,
      reason: error instanceof Error ? error.message : 'Invalid file path',
    };
  }
}

/** Path equality — case-insensitive on Windows. */
export function pathsEqual(left: string, right: string): boolean {
  const a = normalizeConstraintFilePath(left);
  const b = normalizeConstraintFilePath(right);
  if (CASE_INSENSITIVE_PATHS) {
    return a.toLowerCase() === b.toLowerCase();
  }
  return a === b;
}

export function pathComparisonKey(filePath: string): string {
  const normalized = normalizeConstraintFilePath(filePath);
  return CASE_INSENSITIVE_PATHS ? normalized.toLowerCase() : normalized;
}

/** Unique normalized inventory from retrieved chunks, stable first-seen order. */
export function buildRetrievedFileInventory(
  chunks: ReadonlyArray<{ filePath: string }>,
): string[] {
  const seen = new Set<string>();
  const inventory: string[] = [];
  for (const chunk of chunks) {
    const normalized = tryNormalizeConstraintFilePath(chunk.filePath);
    if (!normalized.ok) continue;
    const key = pathComparisonKey(normalized.path);
    if (seen.has(key)) continue;
    seen.add(key);
    inventory.push(normalized.path);
  }
  return inventory;
}

function uniquePush(target: string[], filePath: string): void {
  const normalized = tryNormalizeConstraintFilePath(filePath);
  if (!normalized.ok) return;
  const key = pathComparisonKey(normalized.path);
  if (target.some((item) => pathComparisonKey(item) === key)) return;
  target.push(normalized.path);
}

/** Nest-style: OverviewController → overview.controller.ts */
export function controllerNameToFileStem(controllerName: string): string {
  const trimmed = controllerName.trim();
  const withoutSuffix = trimmed.replace(/Controller$/i, '');
  return withoutSuffix.toLowerCase();
}

/**
 * Resolve a *Controller symbol against retrieved paths.
 * Returns matches only; caller decides uniqueness.
 */
export function matchControllerInInventory(
  controllerName: string,
  inventory: readonly string[],
): string[] {
  const stem = controllerNameToFileStem(controllerName);
  if (!stem) return [];

  const expectedFile = `${stem}.controller.ts`;
  const expectedAlt = `${controllerName}.ts`;

  return inventory.filter((filePath) => {
    const base = path.posix.basename(filePath.replace(/\\/g, '/'));
    const baseKey = CASE_INSENSITIVE_PATHS ? base.toLowerCase() : base;
    const expectedKey = CASE_INSENSITIVE_PATHS ? expectedFile.toLowerCase() : expectedFile;
    const altKey = CASE_INSENSITIVE_PATHS ? expectedAlt.toLowerCase() : expectedAlt;
    return baseKey === expectedKey || baseKey === altKey;
  });
}

/**
 * Workspace-relative file path with at least one extension segment.
 * Extension segments are alphanumeric (e.g. `.ts`, `.controller.ts`, `.tar.gz`)
 * so a trailing sentence period is not captured into the path.
 */
const RELATIVE_FILE_PATH =
  '([A-Za-z0-9_./\\\\-]+\\.[A-Za-z0-9]+(?:\\.[A-Za-z0-9]+)*)';

/** Natural-language labels that introduce an explicit file restriction. */
const FILE_RESTRICTION_LABEL =
  '(?:' +
  '(?:modify|change|edit|update|touch)\\s+only\\s+' +
  '(?:this\\s+file|the\\s+following\\s+files?|the\\s+file\\s+below|these\\s+files?)' +
  '|' +
  'only\\s+(?:modify|change|edit|update|touch)\\s+' +
  '(?:this\\s+file|the\\s+following\\s+files?|the\\s+file\\s+below|these\\s+files?)' +
  '|' +
  'files?\\s+allowed\\s+to\\s+(?:change|modify|edit|update|touch)' +
  ')';

const EXPLICIT_PATH_PATTERNS: RegExp[] = [
  // Modify only `src/foo/bar.ts` / modify only src/foo/bar.ts
  new RegExp(
    `(?:modify|change|edit|update|touch)\\s+only\\s+[\`'"]?${RELATIVE_FILE_PATH}[\`'"]?`,
    'gi',
  ),
  // only modify `path`
  new RegExp(
    `only\\s+(?:modify|change|edit|update|touch)\\s+[\`'"]?${RELATIVE_FILE_PATH}[\`'"]?`,
    'gi',
  ),
  // Modify only the file `path`
  /(?:modify|change|edit|update)\s+only\s+(?:the\s+)?(?:file\s+)?[`'"]([^`'"]+)[`'"]/gi,
  // Modify ONLY this file: path  / Only modify this file: path  (same line)
  new RegExp(
    `${FILE_RESTRICTION_LABEL}\\s*[:\\-]?\\s*[\`'"]?${RELATIVE_FILE_PATH}[\`'"]?`,
    'gi',
  ),
];

/**
 * Label on one line, path on the following line (optionally fenced/quoted).
 * Example:
 *   Modify ONLY this file:
 *   `src/overview/overview.controller.ts`
 */
const MULTILINE_LABEL_PATH_PATTERN = new RegExp(
  `${FILE_RESTRICTION_LABEL}\\s*[:\\-]?\\s*(?:\\r?\\n)\\s*[\`'"]?${RELATIVE_FILE_PATH}[\`'"]?`,
  'gi',
);

/** Detects an explicit restriction label even when no safe path was captured. */
const EXPLICIT_RESTRICTION_LABEL_PATTERN = new RegExp(FILE_RESTRICTION_LABEL, 'gi');

const CONTROLLER_RESTRICT_PATTERNS: RegExp[] = [
  // Modify only the existing OverviewController / only OverviewController
  /(?:modify|change|edit|update|use)?\s*only\s+(?:the\s+)?(?:existing\s+)?([A-Z][A-Za-z0-9]*Controller)\b/gi,
  // Only modify [the existing] ProductController
  /only\s+(?:modify|change|edit|update)\s+(?:the\s+)?(?:existing\s+)?([A-Z][A-Za-z0-9]*Controller)\b/gi,
];

function pushUniqueRawPath(target: string[], seenRaw: Set<string>, candidate: string): void {
  const trimmed = stripTrailingPathPunctuation(candidate.trim().replace(/\\/g, '/'));
  if (!trimmed) return;
  const rawKey = CASE_INSENSITIVE_PATHS ? trimmed.toLowerCase() : trimmed;
  if (seenRaw.has(rawKey)) return;
  seenRaw.add(rawKey);
  target.push(trimmed);
}

function extractExplicitPathCandidates(userTask: string): string[] {
  const found: string[] = [];
  const seenRaw = new Set<string>();
  for (const pattern of EXPLICIT_PATH_PATTERNS) {
    pattern.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = pattern.exec(userTask)) !== null) {
      // Patterns may capture path in group 1 (direct) or later groups (label + path).
      const candidate = (match[1] ?? match[2])?.trim();
      if (!candidate) continue;
      pushUniqueRawPath(found, seenRaw, candidate);
    }
  }

  MULTILINE_LABEL_PATH_PATTERN.lastIndex = 0;
  let multi: RegExpExecArray | null;
  while ((multi = MULTILINE_LABEL_PATH_PATTERN.exec(userTask)) !== null) {
    const candidate = (multi[1] ?? multi[2])?.trim();
    if (!candidate) continue;
    pushUniqueRawPath(found, seenRaw, candidate);
  }

  return found;
}

function taskStatesExplicitFileRestriction(userTask: string): boolean {
  EXPLICIT_RESTRICTION_LABEL_PATTERN.lastIndex = 0;
  if (EXPLICIT_RESTRICTION_LABEL_PATTERN.test(userTask)) return true;

  for (const pattern of EXPLICIT_PATH_PATTERNS) {
    pattern.lastIndex = 0;
    if (pattern.test(userTask)) return true;
  }

  for (const pattern of CONTROLLER_RESTRICT_PATTERNS) {
    pattern.lastIndex = 0;
    if (pattern.test(userTask)) return true;
  }

  return false;
}

function extractControllerRestrictCandidates(userTask: string): string[] {
  const found: string[] = [];
  for (const pattern of CONTROLLER_RESTRICT_PATTERNS) {
    pattern.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = pattern.exec(userTask)) !== null) {
      const name = match[1]?.trim();
      if (!name) continue;
      if (!found.some((item) => item.toLowerCase() === name.toLowerCase())) {
        found.push(name);
      }
    }
  }
  return found;
}

/**
 * Extract explicit file allowlist constraints from the user task.
 * Uses only unambiguous stated restrictions — never an LLM.
 */
export function extractTaskFileConstraints(
  userTask: string,
  retrievedFilePaths: readonly string[] = [],
): TaskFileConstraints {
  const notes: string[] = [];
  const inventory = retrievedFilePaths
    .map((item) => tryNormalizeConstraintFilePath(item))
    .filter((item): item is { ok: true; path: string } => item.ok)
    .map((item) => item.path);

  const allowed: string[] = [];

  const pathCandidates = extractExplicitPathCandidates(userTask);
  for (const candidate of pathCandidates) {
    const normalized = tryNormalizeConstraintFilePath(candidate);
    if (!normalized.ok) {
      notes.push(
        `Ignored unsafe or invalid explicit path restriction "${candidate}": ${normalized.reason}`,
      );
      continue;
    }
    uniquePush(allowed, normalized.path);
  }

  // Controller-name restrictions only when no explicit path allowlist was resolved,
  // or in addition when paths did not cover the stated controller (prefer paths).
  const controllers = extractControllerRestrictCandidates(userTask);
  if (allowed.length === 0 && controllers.length > 0) {
    for (const controllerName of controllers) {
      const matches = matchControllerInInventory(controllerName, inventory);
      if (matches.length === 1) {
        uniquePush(allowed, matches[0]!);
      } else if (matches.length === 0) {
        notes.push(
          `Could not resolve "${controllerName}" to a retrieved file path; ` +
            'no file allowlist was invented. Preserve the original task wording.',
        );
      } else {
        notes.push(
          `Ambiguous "${controllerName}" matches multiple retrieved files ` +
            `(${matches.join(', ')}); no file allowlist was invented.`,
        );
      }
    }
  } else if (allowed.length > 0 && controllers.length > 0) {
    // Paths already establish the allowlist; note controllers were also mentioned.
    notes.push(
      `Using explicit path allowlist; controller mention(s) ${controllers.join(', ')} deferred to paths.`,
    );
  }

  if (allowed.length === 0) {
    const restrictionStated = taskStatesExplicitFileRestriction(userTask);
    const hasUnresolvedExplicitRestriction =
      restrictionStated || notes.some((note) => note.trim().length > 0);
    if (restrictionStated && notes.length === 0) {
      notes.push(
        'An explicit file restriction was stated but could not be parsed into a safe ' +
          'workspace-relative allowlist. Do not treat this task as unrestricted; ' +
          'restate the allowed path(s) unambiguously (quoted, relative, no ..).',
      );
    }
    return {
      allowedFilePaths: null,
      hasExplicitFileAllowlist: false,
      hasUnresolvedExplicitRestriction,
      notes,
    };
  }

  return {
    allowedFilePaths: allowed,
    hasExplicitFileAllowlist: true,
    hasUnresolvedExplicitRestriction: false,
    notes,
  };
}

export function isPathWithinAllowlist(
  filePath: string,
  allowedFilePaths: readonly string[],
): boolean {
  const normalized = tryNormalizeConstraintFilePath(filePath);
  if (!normalized.ok) return false;
  return allowedFilePaths.some((allowed) => pathsEqual(normalized.path, allowed));
}

/**
 * Validate proposed paths against an explicit allowlist.
 * When `allowedFilePaths` is null/empty, there is no hard file restriction.
 */
export function validatePathsAgainstAllowlist(
  proposedPaths: readonly string[],
  allowedFilePaths: string[] | null | undefined,
): PathAllowlistValidation {
  if (!allowedFilePaths || allowedFilePaths.length === 0) {
    return { ok: true };
  }

  const violations: PathAllowlistViolation[] = [];
  for (const proposed of proposedPaths) {
    const normalized = tryNormalizeConstraintFilePath(proposed);
    if (!normalized.ok) {
      violations.push({
        path: proposed,
        message:
          `Path "${proposed}" is invalid (${normalized.reason}) and is outside the ` +
          `explicit allowlist [${allowedFilePaths.join(', ')}]`,
      });
      continue;
    }
    if (!isPathWithinAllowlist(normalized.path, allowedFilePaths)) {
      violations.push({
        path: normalized.path,
        message:
          `Path "${normalized.path}" is outside the explicit allowlist ` +
          `[${allowedFilePaths.join(', ')}]`,
      });
    }
  }

  if (violations.length === 0) {
    return { ok: true };
  }
  return { ok: false, violations, allowedFilePaths: [...allowedFilePaths] };
}

/** Human-readable blocking feedback for constraint violations. */
export function formatAllowlistViolationFeedback(
  validation: Extract<PathAllowlistValidation, { ok: false }>,
): string {
  const forbidden = validation.violations.map((item) => item.path).join(', ');
  const allowed = validation.allowedFilePaths.join(', ');
  return (
    `Task file constraint violation: plan or proposal includes out-of-scope path(s) ` +
    `[${forbidden}]. Permitted scope is only: [${allowed}]. ` +
    `Revise to stay within the explicit allowlist; do not modify or create other files.`
  );
}

/** Prompt block describing structured constraints (or lack thereof). */
export function formatTaskConstraintsForPrompt(constraints: {
  allowedFilePaths: string[] | null;
  hasExplicitFileAllowlist: boolean;
  taskConstraintNotes?: string[] | null;
  hasUnresolvedExplicitRestriction?: boolean;
}): string {
  if (constraints.hasExplicitFileAllowlist && constraints.allowedFilePaths?.length) {
    return [
      'EXPLICIT FILE ALLOWLIST (HARD REQUIREMENT — deterministic):',
      ...constraints.allowedFilePaths.map((item) => `- ${item}`),
      'You MUST only propose changes to these files. Do not invent, require, or include any other paths.',
    ].join('\n');
  }

  const notes = constraints.taskConstraintNotes?.filter((item) => item.trim()) ?? [];
  if (constraints.hasUnresolvedExplicitRestriction || notes.length > 0) {
    return [
      'EXPLICIT FILE RESTRICTION WAS STATED BUT NOT RESOLVED (HARD — not unrestricted):',
      'Do not invent an allowlist and do not treat the task as open-ended.',
      ...(notes.length > 0
        ? ['Constraint notes:', ...notes.map((item) => `- ${item}`)]
        : [
            '- Restate permitted workspace-relative path(s) unambiguously before proposing changes.',
          ]),
    ].join('\n');
  }

  return 'No explicit file allowlist was stated for this task.';
}

/**
 * Compose analysis text that keeps verified inventory authoritative over model prose.
 */
export function composeGroundedAnalysis(options: {
  modelAnalysis: string;
  retrievedFileInventory: readonly string[];
  constraintNotes?: readonly string[];
}): string {
  const { modelAnalysis, retrievedFileInventory, constraintNotes = [] } = options;
  const sections: string[] = [];

  if (retrievedFileInventory.length > 0) {
    sections.push(
      [
        'Verified retrieved file inventory (authoritative; derived from search hits — not model claims):',
        ...retrievedFileInventory.map((item) => `- ${item}`),
        'Model-generated claims that a listed file or its module does not exist must be ignored.',
      ].join('\n'),
    );
  } else {
    sections.push(
      'Verified retrieved file inventory (authoritative): none — no indexed chunks were retrieved.',
    );
  }

  sections.push(`Model analysis (non-authoritative for file existence):\n${modelAnalysis}`);

  if (constraintNotes.length > 0) {
    sections.push(
      ['Task constraint notes:', ...constraintNotes.map((item) => `- ${item}`)].join('\n'),
    );
  }

  return sections.join('\n\n');
}
