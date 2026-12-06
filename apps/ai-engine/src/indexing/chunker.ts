import type { CodeChunkDraft } from '@devpilot/shared-types';
import { BOUNDARY_LINE, INDEX_LIMITS } from './constants';
import { hashContent } from './hash';

function flushChunk(
  filePath: string,
  language: string | null,
  chunkIndex: number,
  lines: string[],
  startLine: number,
  endLine: number,
): CodeChunkDraft {
  const content = lines.join('\n');
  return {
    filePath,
    language,
    chunkIndex,
    content,
    contentHash: hashContent(content),
    startLine,
    endLine,
  };
}

/**
 * Split source into chunks preferring declaration boundaries; falls back to size limits.
 * Line numbers are 1-indexed and inclusive.
 */
export function chunkSourceFile(
  filePath: string,
  language: string | null,
  source: string,
): CodeChunkDraft[] {
  const normalized = source.replace(/\r\n/g, '\n');
  const lines = normalized.length === 0 ? [] : normalized.split('\n');
  if (lines.length === 0) {
    return [];
  }

  const chunks: CodeChunkDraft[] = [];
  let buffer: string[] = [];
  let bufferStart = 1;
  let bufferChars = 0;

  const pushBuffer = (endLine: number): void => {
    if (buffer.length === 0) return;
    if (chunks.length >= INDEX_LIMITS.maxChunksPerFile) return;
    chunks.push(
      flushChunk(filePath, language, chunks.length, buffer, bufferStart, endLine),
    );
    buffer = [];
    bufferChars = 0;
  };

  for (let i = 0; i < lines.length; i += 1) {
    if (chunks.length >= INDEX_LIMITS.maxChunksPerFile) {
      break;
    }

    const line = lines[i] ?? '';
    const lineNumber = i + 1;
    const nextChars = bufferChars + line.length + (buffer.length > 0 ? 1 : 0);
    const wouldExceed =
      buffer.length >= INDEX_LIMITS.maxChunkLines || nextChars > INDEX_LIMITS.maxChunkChars;

    const isBoundary = BOUNDARY_LINE.test(line) && buffer.length > 0;

    if ((isBoundary || wouldExceed) && buffer.length > 0) {
      pushBuffer(lineNumber - 1);
      bufferStart = lineNumber;
    }

    if (buffer.length === 0) {
      bufferStart = lineNumber;
    }
    buffer.push(line);
    bufferChars += line.length + (buffer.length > 1 ? 1 : 0);
  }

  if (buffer.length > 0 && chunks.length < INDEX_LIMITS.maxChunksPerFile) {
    pushBuffer(lines.length);
  }

  return chunks;
}
