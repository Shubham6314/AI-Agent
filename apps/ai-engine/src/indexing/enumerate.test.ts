import assert from 'node:assert/strict';
import { mkdir, mkdtemp, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { INDEX_LIMITS } from './constants';
import { enumerateIndexableFiles } from './enumerate';
import { chunkWorkspaceFile } from './chunk-file';

async function fixture(name: string): Promise<string> {
  return mkdtemp(path.join(os.tmpdir(), `devpilot-index-${name}-`));
}

describe('enumerateIndexableFiles', () => {
  it('excludes sensitive files, tests, generated prisma, and ignored directories', async () => {
    const root = await fixture('safe');
    await mkdir(path.join(root, 'src', 'generated', 'prisma'), { recursive: true });
    await mkdir(path.join(root, 'node_modules', 'pkg'), { recursive: true });
    await writeFile(path.join(root, 'src', 'app.ts'), 'export const a = 1;\n', 'utf8');
    await writeFile(path.join(root, 'src', 'app.spec.ts'), 'export {};\n', 'utf8');
    await writeFile(path.join(root, 'src', 'app.test.ts'), 'export {};\n', 'utf8');
    await writeFile(path.join(root, 'src', 'generated', 'prisma', 'client.ts'), 'export {};\n', 'utf8');
    await writeFile(path.join(root, 'README.md'), '# demo\n', 'utf8');
    await writeFile(path.join(root, 'notes.sql'), 'SELECT 1;\n', 'utf8');
    await writeFile(path.join(root, '.env'), 'SECRET=1\n', 'utf8');
    await writeFile(path.join(root, 'node_modules', 'pkg', 'index.js'), 'module.exports=1\n', 'utf8');

    const result = await enumerateIndexableFiles(root);
    assert.ok(result.files.some((file) => file.path === 'src/app.ts'));
    assert.ok(result.files.some((file) => file.path === 'README.md'));
    assert.ok(result.files.some((file) => file.path === 'notes.sql'));
    assert.equal(result.files.some((file) => file.path.includes('.env')), false);
    assert.equal(result.files.some((file) => file.path.includes('node_modules')), false);
    assert.equal(result.files.some((file) => file.path.endsWith('.spec.ts')), false);
    assert.equal(result.files.some((file) => file.path.endsWith('.test.ts')), false);
    assert.equal(result.files.some((file) => file.path.includes('generated/prisma')), false);
  });

  it('skips symlink escapes', async () => {
    const outside = await fixture('outside');
    await writeFile(path.join(outside, 'leak.ts'), 'export const leak = true;\n', 'utf8');
    const root = await fixture('symlink');
    await writeFile(path.join(root, 'ok.ts'), 'export const ok = true;\n', 'utf8');
    const link = path.join(root, 'escape');
    try {
      await symlink(outside, link, 'junction');
    } catch {
      try {
        await symlink(outside, link, 'dir');
      } catch {
        return;
      }
    }
    const result = await enumerateIndexableFiles(root);
    assert.equal(result.files.some((file) => file.path.includes('leak.ts')), false);
  });

  it('enforces file count limits', async () => {
    const root = await fixture('limits');
    const original = INDEX_LIMITS.maxFiles;
    (INDEX_LIMITS as { maxFiles: number }).maxFiles = 2;
    try {
      for (let i = 0; i < 5; i += 1) {
        await writeFile(path.join(root, `f${i}.ts`), `export const n = ${i};\n`, 'utf8');
      }
      const result = await enumerateIndexableFiles(root);
      assert.equal(result.truncated, true);
      assert.ok(result.files.length <= 2);
    } finally {
      (INDEX_LIMITS as { maxFiles: number }).maxFiles = original;
    }
  });
});

describe('chunkWorkspaceFile', () => {
  it('refuses sensitive files', async () => {
    const root = await fixture('chunk-sensitive');
    await writeFile(path.join(root, '.env'), 'A=1\n', 'utf8');
    await assert.rejects(() => chunkWorkspaceFile(root, '.env'));
  });
});
