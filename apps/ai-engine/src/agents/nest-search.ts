import type { AgentCodeChunkRef } from '@devpilot/shared-types';

export class NestSearchError extends Error {
  constructor(
    message: string,
    readonly code: 'RATE_LIMIT' | 'UNAVAILABLE' | 'HTTP_ERROR' | 'INVALID_RESPONSE',
    readonly statusCode?: number,
  ) {
    super(message);
    this.name = 'NestSearchError';
  }
}

export interface NestSearchClient {
  search(
    nestApiBaseUrl: string,
    workspaceId: string,
    query: string,
    topK?: number,
  ): Promise<AgentCodeChunkRef[]>;
}

function toExcerpt(content: string, maxChars = 400): string {
  const normalized = content.replace(/\s+/g, ' ').trim();
  if (normalized.length <= maxChars) return normalized;
  return `${normalized.slice(0, maxChars)}…`;
}

export const defaultNestSearchClient: NestSearchClient = {
  async search(nestApiBaseUrl, workspaceId, query, topK = 5) {
    const url = `${nestApiBaseUrl.replace(/\/$/, '')}/workspaces/${encodeURIComponent(workspaceId)}/search`;
    let response: Response;
    try {
      response = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ query, topK }),
      });
    } catch (error: unknown) {
      throw new NestSearchError(
        error instanceof Error ? error.message : 'Nest API is unavailable',
        'UNAVAILABLE',
      );
    }

    const body: unknown = await response.json().catch(() => null);
    if (!response.ok) {
      const message =
        body && typeof body === 'object' && body !== null && 'message' in body
          ? String((body as { message: unknown }).message)
          : `Nest search failed with HTTP ${response.status}`;
      const lowered = message.toLowerCase();
      if (response.status === 429 || lowered.includes('rate limit')) {
        throw new NestSearchError(message, 'RATE_LIMIT', response.status);
      }
      if (response.status >= 500) {
        throw new NestSearchError(message, 'UNAVAILABLE', response.status);
      }
      throw new NestSearchError(message, 'HTTP_ERROR', response.status);
    }

    if (!body || typeof body !== 'object' || !Array.isArray((body as { results?: unknown }).results)) {
      throw new NestSearchError('Invalid search response from Nest API', 'INVALID_RESPONSE');
    }

    const results = (body as { results: unknown[] }).results;
    return results
      .filter((item): item is Record<string, unknown> => !!item && typeof item === 'object')
      .map((item) => ({
        filePath: String(item.filePath ?? ''),
        language: item.language === null || item.language === undefined ? null : String(item.language),
        startLine: Number(item.startLine ?? 0),
        endLine: Number(item.endLine ?? 0),
        excerpt: toExcerpt(String(item.content ?? '')),
        similarity: typeof item.similarity === 'number' ? item.similarity : undefined,
      }))
      .filter((item) => item.filePath.trim() !== '');
  },
};
