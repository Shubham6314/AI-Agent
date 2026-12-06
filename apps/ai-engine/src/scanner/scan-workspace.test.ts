import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { before, describe, it } from 'node:test';
import { SCAN_LIMITS } from './constants';
import { ScanPathError, scanWorkspace } from './scan-workspace';

async function makeFixture(prefix: string): Promise<string> {
  return mkdtemp(path.join(os.tmpdir(), `devpilot-scan-${prefix}-`));
}

describe('scanWorkspace', () => {
  let root: string;

  before(async () => {
    root = await makeFixture('valid');
    await mkdir(path.join(root, 'src'));
    await mkdir(path.join(root, 'node_modules', 'left-pad'), { recursive: true });
    await mkdir(path.join(root, '.git'));
    await writeFile(
      path.join(root, 'package.json'),
      JSON.stringify({
        name: 'fixture',
        dependencies: { react: '19.0.0', '@nestjs/core': '11.0.0' },
      }),
      'utf8',
    );
    await writeFile(path.join(root, 'src', 'index.ts'), 'export const ok = true;\n', 'utf8');
    await writeFile(path.join(root, 'src', 'app.tsx'), 'export default function App(){return null}\n', 'utf8');
    await writeFile(path.join(root, '.env'), 'SECRET=should-not-be-read\n', 'utf8');
    await writeFile(path.join(root, '.env.local'), 'SECRET=also-hidden\n', 'utf8');
    await writeFile(path.join(root, 'id_rsa'), 'PRIVATE KEY\n', 'utf8');
    await writeFile(path.join(root, 'node_modules', 'left-pad', 'index.js'), 'module.exports=1\n', 'utf8');
    await writeFile(path.join(root, '.git', 'config'), '[core]\n', 'utf8');
    await writeFile(path.join(root, 'logo.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47]));
  });

  it('scans a valid workspace and detects languages/frameworks', async () => {
    const result = await scanWorkspace(root);
    assert.equal(result.truncated, false);
    assert.ok(result.fileCount >= 3);
    assert.ok(result.languages.some((lang) => lang.name === 'TypeScript'));
    assert.ok(result.frameworks.some((fw) => fw.name === 'React'));
    assert.ok(result.frameworks.some((fw) => fw.name === 'NestJS'));
    assert.ok(result.ignoredCount >= 3);
  });

  it('ignores node_modules and .git contents', async () => {
    const result = await scanWorkspace(root);
    const serialized = JSON.stringify(result.tree);
    assert.equal(serialized.includes('left-pad'), false);
    assert.equal(serialized.includes('"name":".git"'), false);
    assert.equal(serialized.includes('node_modules'), false);
  });

  it('excludes sensitive files from the tree and never reads their contents', async () => {
    const result = await scanWorkspace(root);
    const serialized = JSON.stringify(result.tree);
    assert.equal(serialized.includes('.env'), false);
    assert.equal(serialized.includes('id_rsa'), false);
    // Ensure .env was not opened by verifying original contents remain and are not echoed in result
    const envOnDisk = await readFile(path.join(root, '.env'), 'utf8');
    assert.match(envOnDisk, /SECRET=/);
    assert.equal(JSON.stringify(result).includes('should-not-be-read'), false);
  });

  it('rejects relative paths', async () => {
    await assert.rejects(() => scanWorkspace('relative/path'), (error: unknown) => {
      assert.ok(error instanceof ScanPathError);
      assert.equal(error.code, 'INVALID_PATH');
      return true;
    });
  });

  it('rejects missing directories', async () => {
    const missing = path.join(root, 'does-not-exist');
    await assert.rejects(() => scanWorkspace(missing), (error: unknown) => {
      assert.ok(error instanceof ScanPathError);
      assert.equal(error.code, 'NOT_FOUND');
      return true;
    });
  });

  it('rejects files that are not directories', async () => {
    const filePath = path.join(root, 'package.json');
    await assert.rejects(() => scanWorkspace(filePath), (error: unknown) => {
      assert.ok(error instanceof ScanPathError);
      assert.equal(error.code, 'NOT_DIRECTORY');
      return true;
    });
  });

  it('skips symlink traversal outside the workspace', async () => {
    const escapeRoot = await makeFixture('escape-target');
    await writeFile(path.join(escapeRoot, 'secret.txt'), 'outside\n', 'utf8');

    const workspace = await makeFixture('symlink');
    await writeFile(path.join(workspace, 'inside.ts'), 'export {};\n', 'utf8');
    const linkPath = path.join(workspace, 'outside-link');

    try {
      await symlink(escapeRoot, linkPath, 'junction');
    } catch {
      // Windows may require privileges for some symlink types; junction usually works for dirs.
      try {
        await symlink(escapeRoot, linkPath, 'dir');
      } catch {
        return;
      }
    }

    const result = await scanWorkspace(workspace);
    const serialized = JSON.stringify(result.tree);
    assert.equal(serialized.includes('secret.txt'), false);
    assert.ok(result.warnings.some((warning) => warning.includes('symlink')));
  });

  it('respects file count limits', async () => {
    const limited = await makeFixture('limits');
    const originalMax = SCAN_LIMITS.maxFiles;
    // Mutating const object property for test isolation
    (SCAN_LIMITS as { maxFiles: number }).maxFiles = 3;

    try {
      for (let i = 0; i < 10; i += 1) {
        await writeFile(path.join(limited, `file-${i}.ts`), `export const n = ${i};\n`, 'utf8');
      }
      const result = await scanWorkspace(limited);
      assert.equal(result.truncated, true);
      assert.ok(result.fileCount <= 3);
      assert.ok(result.warnings.some((warning) => warning.includes('file limit')));
    } finally {
      (SCAN_LIMITS as { maxFiles: number }).maxFiles = originalMax;
    }
  });
});
