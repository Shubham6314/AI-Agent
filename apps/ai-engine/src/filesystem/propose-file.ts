import type {
  FileChangeProposalType,
  WorkspaceFileChangeProposalResult,
} from '@devpilot/shared-types';
import {
  assertWorkspaceDirectory,
  resolveSafeCreatePath,
  ScanPathError,
} from '../scanner/path-safety';
import { FILE_READ_LIMITS, readWorkspaceFile } from './read-file';
import { assertSafeRelativeFilePath } from './relative-path';

export interface ProposeWorkspaceFileChangeInput {
  rootPath: string;
  filePath: string;
  changeType: FileChangeProposalType;
  proposedContent: string;
  workspaceId?: string | null;
}

function buildDiffMetadata(
  changeType: FileChangeProposalType,
  filePath: string,
  proposedContentBytes: number,
  currentContentBytes: number | null,
): string {
  if (changeType === 'CREATE') {
    return `CREATE ${filePath} (${proposedContentBytes} bytes)`;
  }
  return `MODIFY ${filePath} (${currentContentBytes ?? 0} → ${proposedContentBytes} bytes)`;
}

/**
 * Build a structured file-change proposal without mutating the filesystem.
 * Never calls write/rm/rename/mkdir.
 */
export async function proposeWorkspaceFileChange(
  input: ProposeWorkspaceFileChangeInput,
): Promise<WorkspaceFileChangeProposalResult> {
  const changeType = input.changeType;
  if (changeType !== 'CREATE' && changeType !== 'MODIFY') {
    throw new ScanPathError('changeType must be CREATE or MODIFY', 'INVALID_PATH');
  }

  if (typeof input.proposedContent !== 'string') {
    throw new ScanPathError('proposedContent must be a string', 'INVALID_PATH');
  }

  const proposedContentBytes = Buffer.byteLength(input.proposedContent, 'utf8');
  if (proposedContentBytes > FILE_READ_LIMITS.maxFileBytes) {
    throw new ScanPathError('proposedContent exceeds maximum size', 'INVALID_PATH');
  }

  const workspaceId =
    typeof input.workspaceId === 'string' && input.workspaceId.trim() !== ''
      ? input.workspaceId.trim()
      : null;

  const normalizedRel = assertSafeRelativeFilePath(input.filePath);

  if (changeType === 'MODIFY') {
    // Ensures the target exists and is safely readable; does not modify it.
    const current = await readWorkspaceFile(input.rootPath, normalizedRel);
    return {
      valid: true,
      filePath: current.filePath,
      changeType,
      workspaceId,
      proposedContent: input.proposedContent,
      proposedContentBytes,
      currentContent: current.content,
      currentContentBytes: current.sizeBytes,
      diff: buildDiffMetadata(changeType, current.filePath, proposedContentBytes, current.sizeBytes),
    };
  }

  // CREATE: validate workspace + future path without requiring the file to exist.
  const workspaceRealRoot = await assertWorkspaceDirectory(input.rootPath);
  await resolveSafeCreatePath(workspaceRealRoot, normalizedRel);

  return {
    valid: true,
    filePath: normalizedRel,
    changeType,
    workspaceId,
    proposedContent: input.proposedContent,
    proposedContentBytes,
    currentContent: null,
    currentContentBytes: null,
    diff: buildDiffMetadata(changeType, normalizedRel, proposedContentBytes, null),
  };
}
