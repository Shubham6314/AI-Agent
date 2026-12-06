import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  buildRetrievedFileInventory,
  composeGroundedAnalysis,
  extractTaskFileConstraints,
  isPathWithinAllowlist,
  normalizeConstraintFilePath,
  pathsEqual,
  stripTrailingPathPunctuation,
  tryNormalizeConstraintFilePath,
  validatePathsAgainstAllowlist,
} from './task-constraints';

describe('stripTrailingPathPunctuation / normalizeConstraintFilePath', () => {
  it('strips trailing sentence and list punctuation', () => {
    assert.equal(
      stripTrailingPathPunctuation('src/overview/overview.controller.ts.'),
      'src/overview/overview.controller.ts',
    );
    assert.equal(stripTrailingPathPunctuation('src/a.ts,'), 'src/a.ts');
    assert.equal(stripTrailingPathPunctuation('src/a.ts)'), 'src/a.ts');
    assert.equal(stripTrailingPathPunctuation('src/a.ts).'), 'src/a.ts');
  });

  it('normalizes unquoted paths that include a trailing period', () => {
    assert.equal(
      normalizeConstraintFilePath('src/overview/overview.controller.ts.'),
      'src/overview/overview.controller.ts',
    );
  });
});

describe('extractTaskFileConstraints', () => {
  it('extracts an explicit one-file allowlist', () => {
    const task =
      'Add a GET `/overview/ping` endpoint.\n\n' +
      'Modify only `src/overview/overview.controller.ts`.\n\n' +
      'Do not create new files or modify services, modules, database schema, or unrelated files.';

    const result = extractTaskFileConstraints(task, [
      'src/overview/overview.controller.ts',
      'src/overview/overview.module.ts',
    ]);

    assert.equal(result.hasExplicitFileAllowlist, true);
    assert.equal(result.hasUnresolvedExplicitRestriction, false);
    assert.deepEqual(result.allowedFilePaths, ['src/overview/overview.controller.ts']);
  });

  it('does not keep a trailing sentence period on an unquoted allowlist path', () => {
    const task =
      "Add @Get('ping') returning {\"status\":\"ok\"}. " +
      'Modify only src/overview/overview.controller.ts. ' +
      'Do not change getSummary or any other file.';

    const result = extractTaskFileConstraints(task, [
      'src/overview/overview.controller.ts',
      'src/overview/overview.module.ts',
    ]);

    assert.deepEqual(result.allowedFilePaths, ['src/overview/overview.controller.ts']);
    assert.equal(
      isPathWithinAllowlist('src/overview/overview.controller.ts', result.allowedFilePaths ?? []),
      true,
    );
    assert.equal(
      validatePathsAgainstAllowlist(
        ['src/overview/overview.controller.ts'],
        result.allowedFilePaths,
      ).ok,
      true,
    );
  });

  it('strips trailing comma and closing paren from extracted paths', () => {
    const withComma = extractTaskFileConstraints(
      'Modify only src/overview/overview.controller.ts, and nothing else.',
      [],
    );
    assert.deepEqual(withComma.allowedFilePaths, ['src/overview/overview.controller.ts']);

    const withParen = extractTaskFileConstraints(
      'Modify only src/overview/overview.controller.ts) then stop.',
      [],
    );
    assert.deepEqual(withParen.allowedFilePaths, ['src/overview/overview.controller.ts']);
  });

  it('extracts Modify ONLY this file with a multiline path', () => {
    const task =
      'Add a new GET endpoint `/overview/ping` to the existing OverviewController.\n\n' +
      'Modify ONLY this file:\n' +
      '`src/overview/overview.controller.ts`\n\n' +
      'Do not create any new files.';

    const result = extractTaskFileConstraints(task, [
      'src/overview/overview.controller.ts',
      'src/overview/overview.module.ts',
    ]);

    assert.equal(result.hasExplicitFileAllowlist, true);
    assert.equal(result.hasUnresolvedExplicitRestriction, false);
    assert.deepEqual(result.allowedFilePaths, ['src/overview/overview.controller.ts']);
  });

  it('extracts Modify only the following file', () => {
    const result = extractTaskFileConstraints(
      'Modify only the following file: `src/overview/overview.controller.ts`',
      ['src/overview/overview.controller.ts'],
    );
    assert.deepEqual(result.allowedFilePaths, ['src/overview/overview.controller.ts']);
    assert.equal(result.hasExplicitFileAllowlist, true);
  });

  it('extracts Only modify this file', () => {
    const result = extractTaskFileConstraints(
      'Only modify this file:\n`src/health/health.controller.ts`',
      [],
    );
    assert.deepEqual(result.allowedFilePaths, ['src/health/health.controller.ts']);
  });

  it('extracts Change ONLY this file and Files allowed to change', () => {
    const changeOnly = extractTaskFileConstraints(
      'Change ONLY this file: src/a/a.controller.ts',
      [],
    );
    assert.deepEqual(changeOnly.allowedFilePaths, ['src/a/a.controller.ts']);

    const allowed = extractTaskFileConstraints(
      'Files allowed to change:\n`src/b/b.controller.ts`',
      [],
    );
    assert.deepEqual(allowed.allowedFilePaths, ['src/b/b.controller.ts']);
  });

  it('resolves a unique controller name when the path is not supplied', () => {
    const task =
      'Add a health endpoint to the existing OverviewController. ' +
      'Modify only the existing OverviewController.';

    const result = extractTaskFileConstraints(task, [
      'src/overview/overview.controller.ts',
      'src/overview/overview.service.ts',
    ]);

    assert.equal(result.hasExplicitFileAllowlist, true);
    assert.deepEqual(result.allowedFilePaths, ['src/overview/overview.controller.ts']);
  });

  it('does not invent an allowlist when controller-name resolution is ambiguous', () => {
    const task = 'Only modify the existing OverviewController.';

    const result = extractTaskFileConstraints(task, [
      'src/overview/overview.controller.ts',
      'apps/api/src/overview/overview.controller.ts',
    ]);

    assert.equal(result.hasExplicitFileAllowlist, false);
    assert.equal(result.allowedFilePaths, null);
    assert.equal(result.hasUnresolvedExplicitRestriction, true);
    assert.ok(result.notes.some((note) => /Ambiguous/i.test(note)));
  });

  it('flags invalid or ambiguous explicit restrictions without inventing paths', () => {
    const malformed = extractTaskFileConstraints(
      'Modify ONLY this file:\n(see screenshot)',
      ['src/overview/overview.controller.ts'],
    );
    assert.equal(malformed.allowedFilePaths, null);
    assert.equal(malformed.hasExplicitFileAllowlist, false);
    assert.equal(malformed.hasUnresolvedExplicitRestriction, true);
    assert.ok(malformed.notes.some((note) => /could not be parsed/i.test(note)));
  });

  it('normalizes Windows separators and compares case-insensitively on Windows', () => {
    const normalized = normalizeConstraintFilePath('src\\Overview\\Overview.Controller.ts');
    assert.equal(normalized, 'src/Overview/Overview.Controller.ts');

    if (process.platform === 'win32') {
      assert.equal(
        pathsEqual(
          'src\\overview\\overview.controller.ts',
          'SRC/OVERVIEW/OVERVIEW.CONTROLLER.TS',
        ),
        true,
      );
      assert.equal(
        isPathWithinAllowlist('SRC/overview/overview.controller.ts', [
          'src/overview/overview.controller.ts',
        ]),
        true,
      );
    } else {
      assert.equal(
        pathsEqual('src/overview/a.ts', 'src/overview/a.ts'),
        true,
      );
    }

    const extracted = extractTaskFileConstraints(
      'Modify only `src\\overview\\overview.controller.ts`.',
      [],
    );
    assert.deepEqual(extracted.allowedFilePaths, ['src/overview/overview.controller.ts']);
  });

  it('rejects absolute and traversal paths without inventing an allowlist', () => {
    const absolute = tryNormalizeConstraintFilePath('/etc/passwd');
    assert.equal(absolute.ok, false);

    const driveAbsolute = tryNormalizeConstraintFilePath('C:\\Windows\\system32\\x.ts');
    assert.equal(driveAbsolute.ok, false);

    const traversal = tryNormalizeConstraintFilePath('../secrets/x.ts');
    assert.equal(traversal.ok, false);

    const result = extractTaskFileConstraints(
      'Modify only `/abs/overview.controller.ts` and also `../escape/x.ts`.',
      ['src/overview/overview.controller.ts'],
    );
    assert.equal(result.allowedFilePaths, null);
    assert.equal(result.hasExplicitFileAllowlist, false);
    assert.equal(result.hasUnresolvedExplicitRestriction, true);
    assert.ok(result.notes.length >= 1);
  });
});

describe('validatePathsAgainstAllowlist', () => {
  it('reports specific forbidden paths without filtering them away', () => {
    const validation = validatePathsAgainstAllowlist(
      [
        'src/overview/overview.controller.ts',
        'src/overview/overview.service.ts',
        'src/app.controller.ts',
      ],
      ['src/overview/overview.controller.ts'],
    );

    assert.equal(validation.ok, false);
    if (validation.ok) return;
    assert.deepEqual(
      validation.violations.map((item) => item.path),
      ['src/overview/overview.service.ts', 'src/app.controller.ts'],
    );
    assert.deepEqual(validation.allowedFilePaths, ['src/overview/overview.controller.ts']);
  });

  it('allows unconstrained tasks', () => {
    assert.equal(
      validatePathsAgainstAllowlist(['src/a.ts', 'src/b.ts'], null).ok,
      true,
    );
  });
});

describe('composeGroundedAnalysis / retrieved inventory', () => {
  it('keeps verified inventory authoritative over contradictory model analysis', () => {
    const inventory = buildRetrievedFileInventory([
      { filePath: 'src/overview/overview.module.ts' },
      { filePath: 'src/overview/overview.controller.ts' },
      { filePath: 'src\\overview\\overview.module.ts' },
    ]);

    assert.deepEqual(inventory, [
      'src/overview/overview.module.ts',
      'src/overview/overview.controller.ts',
    ]);

    const analysis = composeGroundedAnalysis({
      modelAnalysis:
        'OverviewModule does not exist. OverviewService.getSummary implementation is missing.',
      retrievedFileInventory: inventory,
    });

    assert.match(analysis, /Verified retrieved file inventory/);
    assert.match(analysis, /src\/overview\/overview\.module\.ts/);
    assert.match(analysis, /authoritative/);
    assert.match(analysis, /Model analysis \(non-authoritative for file existence\)/);
    assert.match(analysis, /OverviewModule does not exist/);
    // Inventory section remains present and authoritative even when model contradicts it.
    const inventorySection = analysis.slice(
      0,
      analysis.indexOf('Model analysis (non-authoritative for file existence)'),
    );
    assert.match(inventorySection, /src\/overview\/overview\.module\.ts/);
  });
});
