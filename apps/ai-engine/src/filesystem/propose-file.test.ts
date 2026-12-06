import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, stat, symlink, utimes, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { ScanPathError } from '../scanner/path-safety';
import { proposeWorkspaceFileChange } from './propose-file';

async function fixture(name: string): Promise<string> {
  return mkdtemp(path.join(os.tmpdir(), `devpilot-file-propose-${name}-`));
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

describe('proposeWorkspaceFileChange', () => {
  it('accepts a valid MODIFY proposal', async () => {
    const root = await fixture('modify-ok');
    await mkdir(path.join(root, 'src'));
    const current = 'export const a = 1;\n';
    await writeFile(path.join(root, 'src', 'app.ts'), current, 'utf8');
    const proposed = 'export const a = 2;\n';

    const result = await proposeWorkspaceFileChange({
      rootPath: root,
      workspaceId: 'ws_test_1',
      filePath: 'src/app.ts',
      changeType: 'MODIFY',
      proposedContent: proposed,
    });

    assert.equal(result.valid, true);
    assert.equal(result.changeType, 'MODIFY');
    assert.equal(result.filePath, 'src/app.ts');
    assert.equal(result.workspaceId, 'ws_test_1');
    assert.equal(result.currentContent, current);
    assert.equal(result.proposedContent, proposed);
    assert.equal(result.currentContentBytes, Buffer.byteLength(current, 'utf8'));
    assert.equal(result.proposedContentBytes, Buffer.byteLength(proposed, 'utf8'));
    assert.match(result.diff, /MODIFY/);
  });

  it('accepts a valid CREATE proposal', async () => {
    const root = await fixture('create-ok');
    await mkdir(path.join(root, 'src'));
    const proposed = 'export const created = true;\n';

    const result = await proposeWorkspaceFileChange({
      rootPath: root,
      filePath: 'src/new-file.ts',
      changeType: 'CREATE',
      proposedContent: proposed,
    });

    assert.equal(result.valid, true);
    assert.equal(result.changeType, 'CREATE');
    assert.equal(result.filePath, 'src/new-file.ts');
    assert.equal(result.workspaceId, null);
    assert.equal(result.currentContent, null);
    assert.equal(result.currentContentBytes, null);
    assert.equal(result.proposedContent, proposed);
    assert.match(result.diff, /CREATE/);

    // File must not have been created on disk.
    await assert.rejects(() => readFile(path.join(root, 'src', 'new-file.ts'), 'utf8'));
  });

  it('rejects MODIFY of a missing file', async () => {
    const root = await fixture('modify-missing');
    await mkdir(path.join(root, 'src'));

    await assertScanPathError(
      () =>
        proposeWorkspaceFileChange({
          rootPath: root,
          filePath: 'src/missing.ts',
          changeType: 'MODIFY',
          proposedContent: 'export {};\n',
        }),
      'NOT_FOUND',
    );
  });

  it('rejects an absolute path', async () => {
    const root = await fixture('absolute');
    await writeFile(path.join(root, 'inside.ts'), 'export {};\n', 'utf8');

    await assertScanPathError(
      () =>
        proposeWorkspaceFileChange({
          rootPath: root,
          filePath: path.join(root, 'inside.ts'),
          changeType: 'MODIFY',
          proposedContent: 'x',
        }),
      'INVALID_PATH',
    );

    await assertScanPathError(
      () =>
        proposeWorkspaceFileChange({
          rootPath: root,
          filePath: path.join(root, 'brand-new.ts'),
          changeType: 'CREATE',
          proposedContent: 'x',
        }),
      'INVALID_PATH',
    );
  });

  it('rejects ../ traversal', async () => {
    const root = await fixture('traversal');
    await writeFile(path.join(root, 'inside.ts'), 'export {};\n', 'utf8');

    await assertScanPathError(
      () =>
        proposeWorkspaceFileChange({
          rootPath: root,
          filePath: '../secret.txt',
          changeType: 'CREATE',
          proposedContent: 'nope',
        }),
      'INVALID_PATH',
    );

    await assertScanPathError(
      () =>
        proposeWorkspaceFileChange({
          rootPath: root,
          filePath: 'src/../../secret.txt',
          changeType: 'MODIFY',
          proposedContent: 'nope',
        }),
      'INVALID_PATH',
    );
  });

  it('rejects an outside-workspace path', async () => {
    const outside = await fixture('outside-target');
    await writeFile(path.join(outside, 'secret.txt'), 'leak\n', 'utf8');
    const root = await fixture('outside-ws');
    await writeFile(path.join(root, 'ok.ts'), 'export {};\n', 'utf8');

    await assertScanPathError(
      () =>
        proposeWorkspaceFileChange({
          rootPath: root,
          filePath: path.join(outside, 'secret.txt'),
          changeType: 'MODIFY',
          proposedContent: 'x',
        }),
      'INVALID_PATH',
    );

    await assertScanPathError(
      () =>
        proposeWorkspaceFileChange({
          rootPath: root,
          filePath: `../${path.basename(outside)}/new.txt`,
          changeType: 'CREATE',
          proposedContent: 'x',
        }),
      'INVALID_PATH',
    );
  });

  it('rejects sensitive files such as .env', async () => {
    const root = await fixture('sensitive');
    await writeFile(path.join(root, '.env'), 'SECRET=1\n', 'utf8');

    await assertScanPathError(
      () =>
        proposeWorkspaceFileChange({
          rootPath: root,
          filePath: '.env',
          changeType: 'MODIFY',
          proposedContent: 'SECRET=2\n',
        }),
      'UNSAFE_PATH',
    );

    await assertScanPathError(
      () =>
        proposeWorkspaceFileChange({
          rootPath: root,
          filePath: '.env.local',
          changeType: 'CREATE',
          proposedContent: 'SECRET=3\n',
        }),
      'UNSAFE_PATH',
    );
  });

  it('rejects CREATE when the parent escapes the workspace', async () => {
    const outside = await fixture('create-parent-outside');
    await writeFile(path.join(outside, 'marker.txt'), 'outside\n', 'utf8');

    const root = await fixture('create-parent-ws');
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
      () =>
        proposeWorkspaceFileChange({
          rootPath: root,
          filePath: 'escape/brand-new.ts',
          changeType: 'CREATE',
          proposedContent: 'export {};\n',
        }),
      'UNSAFE_PATH',
    );
  });

  it('does not change the target file during MODIFY proposal', async () => {
    const root = await fixture('no-mutate');
    const filePath = path.join(root, 'note.txt');
    const original = 'leave me alone\n';
    await writeFile(filePath, original, 'utf8');

    const pinned = new Date('2020-01-01T00:00:00.000Z');
    await utimes(filePath, pinned, pinned);

    const before = await readFile(filePath, 'utf8');
    const result = await proposeWorkspaceFileChange({
      rootPath: root,
      filePath: 'note.txt',
      changeType: 'MODIFY',
      proposedContent: 'totally different\n',
    });
    const after = await readFile(filePath, 'utf8');
    const stats = await stat(filePath);

    assert.equal(result.valid, true);
    assert.equal(result.proposedContent, 'totally different\n');
    assert.equal(before, original);
    assert.equal(after, original);
    assert.equal(stats.mtimeMs, pinned.getTime());
  });
});
