import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { ScanPathError } from '../scanner/path-safety';
import { applyWorkspaceFileChange } from './apply-file';

async function fixture(name: string): Promise<string> {
  return mkdtemp(path.join(os.tmpdir(), `devpilot-file-apply-${name}-`));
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

describe('applyWorkspaceFileChange', () => {
  it('writes a valid CREATE file', async () => {
    const root = await fixture('create-ok');
    await mkdir(path.join(root, 'src'));
    const proposed = 'export const created = true;\n';

    const result = await applyWorkspaceFileChange({
      rootPath: root,
      filePath: 'src/new.ts',
      changeType: 'CREATE',
      proposedContent: proposed,
    });

    assert.equal(result.success, true);
    assert.equal(result.changeType, 'CREATE');
    assert.equal(result.filePath, 'src/new.ts');
    assert.equal(result.bytesWritten, Buffer.byteLength(proposed, 'utf8'));
    assert.equal(await readFile(path.join(root, 'src', 'new.ts'), 'utf8'), proposed);
  });

  it('applies a valid MODIFY', async () => {
    const root = await fixture('modify-ok');
    const original = 'export const a = 1;\n';
    const proposed = 'export const a = 2;\n';
    await writeFile(path.join(root, 'app.ts'), original, 'utf8');

    const result = await applyWorkspaceFileChange({
      rootPath: root,
      filePath: 'app.ts',
      changeType: 'MODIFY',
      proposedContent: proposed,
      expectedCurrentContent: original,
    });

    assert.equal(result.success, true);
    assert.equal(result.changeType, 'MODIFY');
    assert.equal(result.previousContentBytes, Buffer.byteLength(original, 'utf8'));
    assert.equal(await readFile(path.join(root, 'app.ts'), 'utf8'), proposed);
  });

  it('rejects an absolute path', async () => {
    const root = await fixture('absolute');
    await writeFile(path.join(root, 'a.ts'), 'a\n', 'utf8');

    await assertScanPathError(
      () =>
        applyWorkspaceFileChange({
          rootPath: root,
          filePath: path.join(root, 'a.ts'),
          changeType: 'MODIFY',
          proposedContent: 'b\n',
          expectedCurrentContent: 'a\n',
        }),
      'INVALID_PATH',
    );
  });

  it('rejects ../ traversal', async () => {
    const root = await fixture('traversal');
    await writeFile(path.join(root, 'a.ts'), 'a\n', 'utf8');

    await assertScanPathError(
      () =>
        applyWorkspaceFileChange({
          rootPath: root,
          filePath: '../escape.ts',
          changeType: 'CREATE',
          proposedContent: 'x',
        }),
      'INVALID_PATH',
    );
  });

  it('rejects sensitive files', async () => {
    const root = await fixture('sensitive');
    await writeFile(path.join(root, '.env'), 'SECRET=1\n', 'utf8');

    await assertScanPathError(
      () =>
        applyWorkspaceFileChange({
          rootPath: root,
          filePath: '.env',
          changeType: 'MODIFY',
          proposedContent: 'SECRET=2\n',
          expectedCurrentContent: 'SECRET=1\n',
        }),
      'UNSAFE_PATH',
    );
  });

  it('rejects a symlink escape when supported', async () => {
    const outside = await fixture('symlink-out');
    await writeFile(path.join(outside, 'secret.txt'), 'outside\n', 'utf8');
    const root = await fixture('symlink-ws');
    await writeFile(path.join(root, 'ok.ts'), 'ok\n', 'utf8');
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

    await assertScanPathError(
      () =>
        applyWorkspaceFileChange({
          rootPath: root,
          filePath: 'escape/hacked.txt',
          changeType: 'CREATE',
          proposedContent: 'nope',
        }),
      'UNSAFE_PATH',
    );
  });

  it('rejects CREATE when the file already exists', async () => {
    const root = await fixture('create-exists');
    await writeFile(path.join(root, 'exists.ts'), 'old\n', 'utf8');

    await assertScanPathError(
      () =>
        applyWorkspaceFileChange({
          rootPath: root,
          filePath: 'exists.ts',
          changeType: 'CREATE',
          proposedContent: 'new\n',
        }),
      'INVALID_PATH',
    );

    assert.equal(await readFile(path.join(root, 'exists.ts'), 'utf8'), 'old\n');
  });

  it('rejects MODIFY when the file is missing', async () => {
    const root = await fixture('modify-missing');

    await assertScanPathError(
      () =>
        applyWorkspaceFileChange({
          rootPath: root,
          filePath: 'missing.ts',
          changeType: 'MODIFY',
          proposedContent: 'x\n',
          expectedCurrentContent: 'y\n',
        }),
      'NOT_FOUND',
    );
  });

  it('rejects a stale MODIFY when content changed', async () => {
    const root = await fixture('stale');
    await writeFile(path.join(root, 'app.ts'), 'current\n', 'utf8');

    await assertScanPathError(
      () =>
        applyWorkspaceFileChange({
          rootPath: root,
          filePath: 'app.ts',
          changeType: 'MODIFY',
          proposedContent: 'proposed\n',
          expectedCurrentContent: 'original-at-proposal\n',
        }),
      'INVALID_PATH',
    );

    assert.equal(await readFile(path.join(root, 'app.ts'), 'utf8'), 'current\n');
  });

  it('does not modify the filesystem when validation fails', async () => {
    const root = await fixture('no-mutate');
    const filePath = path.join(root, 'keep.ts');
    await writeFile(filePath, 'keep\n', 'utf8');

    await assertScanPathError(
      () =>
        applyWorkspaceFileChange({
          rootPath: root,
          filePath: '../keep.ts',
          changeType: 'MODIFY',
          proposedContent: 'changed\n',
          expectedCurrentContent: 'keep\n',
        }),
      'INVALID_PATH',
    );

    assert.equal(await readFile(filePath, 'utf8'), 'keep\n');
  });
});
