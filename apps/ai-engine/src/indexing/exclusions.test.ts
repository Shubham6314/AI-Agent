import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  isExcludedIndexPath,
  shouldSkipIndexDirectory,
} from './exclusions';

describe('indexing exclusions', () => {
  it('excludes test and generated prisma paths', () => {
    assert.equal(isExcludedIndexPath('src/app.spec.ts'), true);
    assert.equal(isExcludedIndexPath('src/app.test.ts'), true);
    assert.equal(isExcludedIndexPath('src/generated/prisma/client.ts'), true);
    assert.equal(isExcludedIndexPath('generated/prisma/index.js'), true);
  });

  it('excludes build artifacts, secrets, and binaries', () => {
    assert.equal(isExcludedIndexPath('dist/main.js'), true);
    assert.equal(isExcludedIndexPath('build/out.js'), true);
    assert.equal(isExcludedIndexPath('coverage/lcov.info'), true);
    assert.equal(isExcludedIndexPath('.next/server.js'), true);
    assert.equal(isExcludedIndexPath('.env'), true);
    assert.equal(isExcludedIndexPath('id_rsa'), true);
    assert.equal(isExcludedIndexPath('assets/logo.png'), true);
  });

  it('keeps application source, sql, markdown, and prisma schema', () => {
    assert.equal(isExcludedIndexPath('src/app.ts'), false);
    assert.equal(isExcludedIndexPath('apps/api/prisma/schema.prisma'), false);
    assert.equal(isExcludedIndexPath('apps/api/prisma/migrations/2026/migration.sql'), false);
    assert.equal(isExcludedIndexPath('README.md'), false);
    assert.equal(isExcludedIndexPath('docs/guide.md'), false);
    assert.equal(isExcludedIndexPath('package.json'), false);
  });

  it('skips prisma generated directories while walking', () => {
    assert.equal(shouldSkipIndexDirectory('src/generated', 'prisma'), true);
    assert.equal(shouldSkipIndexDirectory('', 'node_modules'), true);
    assert.equal(shouldSkipIndexDirectory('src', 'app'), false);
  });
});
