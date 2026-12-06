import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { chunkSourceFile } from './chunker';
import { hashContent } from './hash';
import { INDEX_LIMITS } from './constants';

describe('chunkSourceFile', () => {
  it('preserves 1-indexed line numbers', () => {
    const source = ['line1', 'line2', 'line3', 'line4'].join('\n');
    const chunks = chunkSourceFile('src/a.ts', 'TypeScript', source);
    assert.ok(chunks.length >= 1);
    assert.equal(chunks[0]?.startLine, 1);
    assert.equal(chunks[chunks.length - 1]?.endLine, 4);
  });

  it('prefers function/class boundaries', () => {
    const source = [
      'export function one() {',
      '  return 1;',
      '}',
      '',
      'export function two() {',
      '  return 2;',
      '}',
    ].join('\n');
    const chunks = chunkSourceFile('src/mod.ts', 'TypeScript', source);
    assert.ok(chunks.length >= 2);
    assert.match(chunks[0]?.content ?? '', /function one/);
    assert.match(chunks[1]?.content ?? '', /function two/);
  });

  it('hashes content stably', () => {
    const chunks = chunkSourceFile('a.ts', 'TypeScript', 'const x = 1;\n');
    assert.equal(chunks[0]?.contentHash, hashContent(chunks[0]?.content ?? ''));
  });

  it('respects chunk limits with fallback splitting', () => {
    const lines = Array.from({ length: INDEX_LIMITS.maxChunkLines * 3 }, (_, i) => `const n${i} = ${i};`);
    const chunks = chunkSourceFile('big.ts', 'TypeScript', lines.join('\n'));
    assert.ok(chunks.length > 1);
    for (const chunk of chunks) {
      assert.ok(chunk.endLine >= chunk.startLine);
      assert.ok(chunk.content.length > 0);
    }
  });
});
