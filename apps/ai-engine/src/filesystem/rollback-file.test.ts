import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { ScanPathError } from '../scanner/path-safety';
import { applyWorkspaceFileChange } from './apply-file';
import { rollbackWorkspaceFileChange } from './rollback-file';

async function fixture(name: string): Promise<string> {
  return mkdtemp(path.join(os.tmpdir(), `devpilot-file-rollback-${name}-`));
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

describe('rollbackWorkspaceFileChange CREATE', () => {
  it('applies CREATE then rolls it back by deleting the unchanged file', async () => {
    const root = await fixture('create-ok');
    await mkdir(path.join(root, 'src'));
    const proposed = 'export const created = true;\n';

    await applyWorkspaceFileChange({
      rootPath: root,
      filePath: 'src/new.ts',
      changeType: 'CREATE',
      proposedContent: proposed,
    });

    const result = await rollbackWorkspaceFileChange({
      rootPath: root,
      filePath: 'src/new.ts',
      changeType: 'CREATE',
      expectedAppliedContent: proposed,
      backupType: 'NON_EXISTENT',
    });

    assert.equal(result.success, true);
    assert.equal(result.action, 'DELETED');
    await assert.rejects(() => readFile(path.join(root, 'src', 'new.ts'), 'utf8'));
  });

  it('rejects CREATE rollback when the created file was modified afterward', async () => {
    const root = await fixture('create-stale');
    await mkdir(path.join(root, 'src'));
    const proposed = 'created\n';

    await applyWorkspaceFileChange({
      rootPath: root,
      filePath: 'src/new.ts',
      changeType: 'CREATE',
      proposedContent: proposed,
    });
    await writeFile(path.join(root, 'src', 'new.ts'), 'user-edited\n', 'utf8');

    await assertScanPathError(
      () =>
        rollbackWorkspaceFileChange({
          rootPath: root,
          filePath: 'src/new.ts',
          changeType: 'CREATE',
          expectedAppliedContent: proposed,
          backupType: 'NON_EXISTENT',
        }),
      'INVALID_PATH',
    );

    assert.equal(await readFile(path.join(root, 'src', 'new.ts'), 'utf8'), 'user-edited\n');
  });

  it('rejects CREATE rollback when the target is missing', async () => {
    const root = await fixture('create-missing');
    await mkdir(path.join(root, 'src'));

    await assertScanPathError(
      () =>
        rollbackWorkspaceFileChange({
          rootPath: root,
          filePath: 'src/missing.ts',
          changeType: 'CREATE',
          expectedAppliedContent: 'x\n',
          backupType: 'NON_EXISTENT',
        }),
      'NOT_FOUND',
    );
  });

  it('rejects unsafe CREATE rollback paths', async () => {
    const root = await fixture('create-unsafe');
    await assertScanPathError(
      () =>
        rollbackWorkspaceFileChange({
          rootPath: root,
          filePath: '../escape.ts',
          changeType: 'CREATE',
          expectedAppliedContent: 'x\n',
          backupType: 'NON_EXISTENT',
        }),
      'INVALID_PATH',
    );
  });
});

describe('rollbackWorkspaceFileChange MODIFY', () => {
  it('applies MODIFY then restores the original content', async () => {
    const root = await fixture('modify-ok');
    const original = 'hello\n';
    const proposed = 'hello world\n';
    await writeFile(path.join(root, 'a.ts'), original, 'utf8');

    await applyWorkspaceFileChange({
      rootPath: root,
      filePath: 'a.ts',
      changeType: 'MODIFY',
      proposedContent: proposed,
      expectedCurrentContent: original,
    });

    const result = await rollbackWorkspaceFileChange({
      rootPath: root,
      filePath: 'a.ts',
      changeType: 'MODIFY',
      expectedAppliedContent: proposed,
      backupType: 'CONTENT',
      restoreContent: original,
    });

    assert.equal(result.success, true);
    assert.equal(result.action, 'RESTORED');
    assert.equal(await readFile(path.join(root, 'a.ts'), 'utf8'), original);
  });

  it('rejects MODIFY rollback when the file changed afterward', async () => {
    const root = await fixture('modify-stale');
    const original = 'hello\n';
    const proposed = 'hello world\n';
    await writeFile(path.join(root, 'a.ts'), original, 'utf8');

    await applyWorkspaceFileChange({
      rootPath: root,
      filePath: 'a.ts',
      changeType: 'MODIFY',
      proposedContent: proposed,
      expectedCurrentContent: original,
    });
    await writeFile(path.join(root, 'a.ts'), 'hello developer\n', 'utf8');

    await assertScanPathError(
      () =>
        rollbackWorkspaceFileChange({
          rootPath: root,
          filePath: 'a.ts',
          changeType: 'MODIFY',
          expectedAppliedContent: proposed,
          backupType: 'CONTENT',
          restoreContent: original,
        }),
      'INVALID_PATH',
    );

    assert.equal(await readFile(path.join(root, 'a.ts'), 'utf8'), 'hello developer\n');
  });

  it('rejects MODIFY rollback when the target is missing', async () => {
    const root = await fixture('modify-missing');

    await assertScanPathError(
      () =>
        rollbackWorkspaceFileChange({
          rootPath: root,
          filePath: 'missing.ts',
          changeType: 'MODIFY',
          expectedAppliedContent: 'x\n',
          backupType: 'CONTENT',
          restoreContent: 'y\n',
        }),
      'NOT_FOUND',
    );
  });

  it('rejects unsafe MODIFY rollback paths', async () => {
    const root = await fixture('modify-unsafe');
    await assertScanPathError(
      () =>
        rollbackWorkspaceFileChange({
          rootPath: root,
          filePath: path.join(root, 'a.ts'),
          changeType: 'MODIFY',
          expectedAppliedContent: 'x\n',
          backupType: 'CONTENT',
          restoreContent: 'y\n',
        }),
      'INVALID_PATH',
    );
  });
});
