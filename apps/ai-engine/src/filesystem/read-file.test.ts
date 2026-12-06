import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, stat, symlink, utimes, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { ScanPathError } from '../scanner/path-safety';
import { readWorkspaceFile } from './read-file';

async function fixture(name: string): Promise<string> {
  return mkdtemp(path.join(os.tmpdir(), `devpilot-file-read-${name}-`));
}

async function assertScanPathError(
  fn: () => Promise<unknown>,
  code: ScanPathError['code'],
): Promise<void> {
  await assert.rejects(fn, (error: unknown) => {
    assert.ok(error instanceof ScanPathError);
    assert.equal(error.code, code);
    return true;
  });
}

describe('readWorkspaceFile', () => {
  it('reads a valid file inside the workspace', async () => {
    const root = await fixture('valid');
    await mkdir(path.join(root, 'src'));
    const expected = 'export const ok = true;\n';
    await writeFile(path.join(root, 'src', 'index.ts'), expected, 'utf8');

    const result = await readWorkspaceFile(root, 'src/index.ts');
    assert.equal(result.filePath, 'src/index.ts');
    assert.equal(result.content, expected);
    assert.equal(result.sizeBytes, Buffer.byteLength(expected, 'utf8'));
  });

  it('rejects ../ traversal', async () => {
    const root = await fixture('traversal');
    await writeFile(path.join(root, 'inside.ts'), 'export {};\n', 'utf8');
    await assertScanPathError(
      () => readWorkspaceFile(root, '../secret.txt'),
      'INVALID_PATH',
    );
    await assertScanPathError(
      () => readWorkspaceFile(root, 'src/../../secret.txt'),
      'INVALID_PATH',
    );
  });

  it('rejects an absolute path', async () => {
    const root = await fixture('absolute');
    await writeFile(path.join(root, 'inside.ts'), 'export {};\n', 'utf8');
    const absoluteInside = path.join(root, 'inside.ts');

    await assertScanPathError(
      () => readWorkspaceFile(root, absoluteInside),
      'INVALID_PATH',
    );

    if (path.sep === '/') {
      await assertScanPathError(
        () => readWorkspaceFile(root, '/etc/passwd'),
        'INVALID_PATH',
      );
    }
  });

  it('rejects a path outside the workspace', async () => {
    const outside = await fixture('outside-target');
    await writeFile(path.join(outside, 'secret.txt'), 'leak\n', 'utf8');
    const root = await fixture('outside-ws');
    await writeFile(path.join(root, 'ok.ts'), 'export {};\n', 'utf8');

    // Absolute path to a file outside the workspace must be rejected.
    await assertScanPathError(
      () => readWorkspaceFile(root, path.join(outside, 'secret.txt')),
      'INVALID_PATH',
    );

    // Relative escape attempts are also rejected before join/realpath.
    await assertScanPathError(
      () => readWorkspaceFile(root, `../${path.basename(outside)}/secret.txt`),
      'INVALID_PATH',
    );
  });

  it('rejects a symlink escape when supported', async () => {
    const outside = await fixture('symlink-outside');
    await writeFile(path.join(outside, 'secret.txt'), 'outside-secret\n', 'utf8');

    const root = await fixture('symlink-ws');
    await writeFile(path.join(root, 'ok.ts'), 'export {};\n', 'utf8');
    const linkPath = path.join(root, 'escape');

    try {
      await symlink(outside, linkPath, 'junction');
    } catch {
      try {
        await symlink(outside, linkPath, 'dir');
      } catch {
        // Symlinks may be unavailable without elevation on Windows.
        return;
      }
    }

    await assertScanPathError(
      () => readWorkspaceFile(root, 'escape/secret.txt'),
      'UNSAFE_PATH',
    );
  });

  it('rejects sensitive files such as .env', async () => {
    const root = await fixture('sensitive');
    await writeFile(path.join(root, '.env'), 'SECRET=should-not-read\n', 'utf8');
    await writeFile(path.join(root, 'id_rsa'), 'PRIVATE\n', 'utf8');
    await writeFile(path.join(root, 'ok.ts'), 'export {};\n', 'utf8');

    await assertScanPathError(() => readWorkspaceFile(root, '.env'), 'UNSAFE_PATH');
    await assertScanPathError(() => readWorkspaceFile(root, 'id_rsa'), 'UNSAFE_PATH');

    const ok = await readWorkspaceFile(root, 'ok.ts');
    assert.equal(ok.content.includes('SECRET='), false);
  });

  it('does not modify the file', async () => {
    const root = await fixture('readonly');
    const filePath = path.join(root, 'note.txt');
    const original = 'unchanged payload\n';
    await writeFile(filePath, original, 'utf8');

    // Pin mtime so a no-op write would still be detectable if it refreshed timestamps.
    const pinned = new Date('2020-01-01T00:00:00.000Z');
    await utimes(filePath, pinned, pinned);

    const before = await readFile(filePath, 'utf8');
    const result = await readWorkspaceFile(root, 'note.txt');
    const after = await readFile(filePath, 'utf8');

    assert.equal(result.content, original);
    assert.equal(before, after);
    assert.equal(after, original);

    const stats = await stat(filePath);
    assert.equal(stats.mtimeMs, pinned.getTime());
  });
});
