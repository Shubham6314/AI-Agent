import { AGENT_MAX_PROPOSED_FILES_PER_RUN } from '@devpilot/shared-types';

export interface AgentFileChangePlanEntry {
  filePath: string;
  changeType: 'CREATE' | 'MODIFY';
  rationale: string;
}

export interface AgentFileChangePlan {
  shouldPropose: boolean;
  files: AgentFileChangePlanEntry[];
}

export interface ParseAgentFileChangePlanOptions {
  /** Maximum allowed plan entries (env: AGENT_MAX_PROPOSED_FILES_PER_RUN). */
  maxFiles?: number;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function looksAbsoluteFilePath(filePath: string): boolean {
  if (filePath.startsWith('/') || filePath.startsWith('\\')) return true;
  return /^[A-Za-z]:[\\/]/.test(filePath);
}

/**
 * Normalize a workspace-relative file path for comparison and storage.
 * Rejects empty, absolute, and traversal paths.
 */
export function normalizePlanFilePath(filePath: string): string {
  const trimmed = filePath.trim();
  if (!trimmed) {
    throw new Error('filePath is required');
  }
  if (trimmed.includes('..')) {
    throw new Error('filePath must be a relative path without ..');
  }
  if (looksAbsoluteFilePath(trimmed)) {
    throw new Error('filePath must be a workspace-relative path');
  }
  return trimmed.replace(/\\/g, '/');
}

/**
 * Parse and validate a structured multi-file change plan (Stage A).
 * Does not accept or require proposed file contents.
 * Does not silently truncate oversized plans.
 */
export function parseAgentFileChangePlan(
  value: unknown,
  options: ParseAgentFileChangePlanOptions = {},
): AgentFileChangePlan {
  const maxFiles = options.maxFiles ?? AGENT_MAX_PROPOSED_FILES_PER_RUN;
  if (!Number.isInteger(maxFiles) || maxFiles < 1) {
    throw new Error('maxFiles must be a positive integer');
  }

  if (!isRecord(value)) {
    throw new Error('File-change plan must be an object');
  }

  if (typeof value.shouldPropose !== 'boolean') {
    throw new Error('shouldPropose must be a boolean');
  }

  if (value.shouldPropose !== true) {
    return { shouldPropose: false, files: [] };
  }

  if (value.files === undefined) {
    throw new Error('files must be an array when shouldPropose is true');
  }
  if (!Array.isArray(value.files)) {
    throw new Error('files must be an array');
  }

  if (value.files.length === 0) {
    // No changes required — preserve successful no-proposal behavior.
    return { shouldPropose: false, files: [] };
  }

  if (value.files.length > maxFiles) {
    throw new Error(
      `File-change plan exceeds maximum of ${maxFiles} files per run (got ${value.files.length}); refusing to truncate`,
    );
  }

  const files: AgentFileChangePlanEntry[] = [];
  const seenPaths = new Set<string>();

  for (let index = 0; index < value.files.length; index += 1) {
    const entry = value.files[index];
    if (!isRecord(entry)) {
      throw new Error(`files[${index}] must be an object`);
    }

    if (entry.changeType === 'DELETE' || entry.changeType === 'RENAME') {
      throw new Error(`Unsupported changeType: ${entry.changeType}`);
    }
    if (entry.changeType !== 'CREATE' && entry.changeType !== 'MODIFY') {
      throw new Error(`files[${index}].changeType must be CREATE or MODIFY`);
    }

    if (typeof entry.filePath !== 'string') {
      throw new Error(`files[${index}].filePath must be a string`);
    }
    const filePath = normalizePlanFilePath(entry.filePath);

    if (seenPaths.has(filePath)) {
      throw new Error(`Duplicate file path in plan: ${filePath}`);
    }
    seenPaths.add(filePath);

    const rationale =
      typeof entry.rationale === 'string' && entry.rationale.trim()
        ? entry.rationale.trim()
        : `Proposed ${entry.changeType} for ${filePath}`;

    files.push({
      filePath,
      changeType: entry.changeType,
      rationale,
    });
  }

  return { shouldPropose: true, files };
}
