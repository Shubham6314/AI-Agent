import type { IndexErrorCategory, IndexErrorRecord } from '@devpilot/shared-types';
import { AiEngineRequestError, AiEngineUnavailableError } from '../ai-engine/ai-engine.client';

function sanitizeMessage(message: string): string {
  return message
    .replace(/AIza[0-9A-Za-z\-_]{10,}/g, '[redacted]')
    .replace(/(api[_-]?key|token|secret|password)\s*[:=]\s*\S+/gi, '$1=[redacted]')
    .slice(0, 500);
}

export function classifyIndexingFailure(
  target: string,
  error: unknown,
): IndexErrorRecord {
  const raw =
    error instanceof Error
      ? error.message
      : typeof error === 'string'
        ? error
        : 'Indexing failed';
  const message = sanitizeMessage(raw);
  const lowered = message.toLowerCase();

  if (
    lowered.includes('expected') &&
    lowered.includes('embedding') &&
    lowered.includes('received')
  ) {
    return {
      target,
      category: 'EMBEDDING_COUNT_MISMATCH',
      message,
      retryable: false,
    };
  }

  if (
    (error instanceof AiEngineRequestError && error.statusCode === 429) ||
    lowered.includes('rate limit') ||
    lowered.includes('resource_exhausted')
  ) {
    return {
      target,
      category: 'RATE_LIMIT',
      message,
      retryable: true,
    };
  }

  if (
    lowered.includes('unable to read') ||
    lowered.includes('enoent') ||
    lowered.includes('eacces') ||
    lowered.includes('file read')
  ) {
    return {
      target,
      category: 'FILE_READ_ERROR',
      message,
      retryable: false,
    };
  }

  if (
    lowered.includes('not indexable') ||
    lowered.includes('unsupported') ||
    lowered.includes('excluded') ||
    lowered.includes('sensitive')
  ) {
    return {
      target,
      category: 'UNSUPPORTED_FILE',
      message,
      retryable: false,
    };
  }

  if (lowered.includes('chunk') && lowered.includes('parse')) {
    return {
      target,
      category: 'PARSING_ERROR',
      message,
      retryable: false,
    };
  }

  if (
    lowered.includes('prisma') ||
    lowered.includes('database') ||
    lowered.includes('pgvector') ||
    lowered.includes('sql')
  ) {
    return {
      target,
      category: 'DATABASE_ERROR',
      message,
      retryable: true,
    };
  }

  if (error instanceof AiEngineUnavailableError) {
    return {
      target,
      category: 'UNKNOWN',
      message,
      retryable: true,
    };
  }

  const category: IndexErrorCategory = 'UNKNOWN';
  return {
    target,
    category,
    message,
    retryable:
      error instanceof AiEngineRequestError
        ? error.statusCode >= 500 || error.statusCode === 429
        : false,
  };
}
