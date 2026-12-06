import type {
  AgentFileChangeProposalDraft,
  AgentProposedFileChangeSummary,
} from '@devpilot/shared-types';

export class NestFileProposeError extends Error {
  constructor(
    message: string,
    readonly code: 'RATE_LIMIT' | 'UNAVAILABLE' | 'HTTP_ERROR' | 'INVALID_RESPONSE',
    readonly statusCode?: number,
  ) {
    super(message);
    this.name = 'NestFileProposeError';
  }
}

export interface NestFileProposeBatchMeta {
  /** Intended proposal count for this AgentRun batch (single-file = 1). */
  proposalIntendedCount: number;
}

export interface NestFileProposeClient {
  propose(
    nestApiBaseUrl: string,
    workspaceId: string,
    executionId: string,
    draft: AgentFileChangeProposalDraft,
    batch: NestFileProposeBatchMeta,
  ): Promise<AgentProposedFileChangeSummary>;
}

/**
 * Submit a controlled file-change proposal through Nest (never Prisma from the engine).
 * Nest validates via the AI-engine propose endpoint and persists FileChange + Approval.
 */
export const defaultNestFileProposeClient: NestFileProposeClient = {
  async propose(nestApiBaseUrl, workspaceId, executionId, draft, batch) {
    const url =
      `${nestApiBaseUrl.replace(/\/$/, '')}/workspaces/` +
      `${encodeURIComponent(workspaceId)}/agent-runs/` +
      `${encodeURIComponent(executionId)}/file-changes`;

    let response: Response;
    try {
      response = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({
          filePath: draft.filePath,
          changeType: draft.changeType,
          proposedContent: draft.proposedContent,
          proposalIntendedCount: batch.proposalIntendedCount,
        }),
      });
    } catch (error: unknown) {
      throw new NestFileProposeError(
        error instanceof Error ? error.message : 'Nest API is unavailable',
        'UNAVAILABLE',
      );
    }

    const body: unknown = await response.json().catch(() => null);
    if (!response.ok) {
      const message =
        body && typeof body === 'object' && body !== null && 'message' in body
          ? String((body as { message: unknown }).message)
          : `Nest file-change proposal failed with HTTP ${response.status}`;
      const lowered = message.toLowerCase();
      if (response.status === 429 || lowered.includes('rate limit')) {
        throw new NestFileProposeError(message, 'RATE_LIMIT', response.status);
      }
      if (response.status >= 500) {
        throw new NestFileProposeError(message, 'UNAVAILABLE', response.status);
      }
      throw new NestFileProposeError(message, 'HTTP_ERROR', response.status);
    }

    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      throw new NestFileProposeError('Invalid proposal response from Nest API', 'INVALID_RESPONSE');
    }

    const record = body as Record<string, unknown>;
    const fileChange =
      record.fileChange && typeof record.fileChange === 'object'
        ? (record.fileChange as Record<string, unknown>)
        : null;
    const approval =
      record.approval && typeof record.approval === 'object'
        ? (record.approval as Record<string, unknown>)
        : null;

    if (
      !fileChange ||
      typeof fileChange.id !== 'string' ||
      typeof fileChange.path !== 'string' ||
      (fileChange.changeType !== 'CREATE' && fileChange.changeType !== 'MODIFY') ||
      typeof fileChange.proposedContentBytes !== 'number' ||
      !approval ||
      typeof approval.id !== 'string'
    ) {
      throw new NestFileProposeError('Invalid proposal response from Nest API', 'INVALID_RESPONSE');
    }

    return {
      filePath: fileChange.path,
      changeType: fileChange.changeType,
      proposedContentBytes: fileChange.proposedContentBytes,
      fileChangeId: fileChange.id,
      approvalId: approval.id,
    };
  },
};
