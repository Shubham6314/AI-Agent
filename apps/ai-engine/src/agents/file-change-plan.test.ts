import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { AGENT_MAX_PROPOSED_FILES_PER_RUN } from '@devpilot/shared-types';
import { parseAgentFileChangePlan } from './file-change-plan';

describe('parseAgentFileChangePlan', () => {
  it('accepts a valid multi-file plan without contents', () => {
    const plan = parseAgentFileChangePlan({
      shouldPropose: true,
      files: [
        {
          filePath: 'src/a.ts',
          changeType: 'CREATE',
          rationale: 'New helper',
        },
        {
          filePath: 'src\\b.ts',
          changeType: 'MODIFY',
          rationale: 'Wire helper',
        },
      ],
      proposedContent: 'should be ignored',
    });

    assert.deepEqual(plan, {
      shouldPropose: true,
      files: [
        { filePath: 'src/a.ts', changeType: 'CREATE', rationale: 'New helper' },
        { filePath: 'src/b.ts', changeType: 'MODIFY', rationale: 'Wire helper' },
      ],
    });
  });

  it('accepts multiple valid plan entries up to the configured maximum', () => {
    const files = Array.from({ length: AGENT_MAX_PROPOSED_FILES_PER_RUN }, (_, index) => ({
      filePath: `src/file-${index}.ts`,
      changeType: index % 2 === 0 ? 'CREATE' : 'MODIFY',
      rationale: `entry ${index}`,
    }));

    const plan = parseAgentFileChangePlan({ shouldPropose: true, files });
    assert.equal(plan.shouldPropose, true);
    assert.equal(plan.files.length, AGENT_MAX_PROPOSED_FILES_PER_RUN);
  });

  it('rejects invalid plan JSON roots and shapes', () => {
    assert.throws(() => parseAgentFileChangePlan(null), /object/i);
    assert.throws(() => parseAgentFileChangePlan('nope'), /object/i);
    assert.throws(
      () => parseAgentFileChangePlan({ shouldPropose: 'yes', files: [] }),
      /shouldPropose must be a boolean/,
    );
    assert.throws(
      () => parseAgentFileChangePlan({ shouldPropose: true, files: 'x' }),
      /files must be an array/,
    );
    assert.throws(
      () => parseAgentFileChangePlan({ shouldPropose: true }),
      /files must be an array when shouldPropose is true/,
    );
  });

  it('rejects duplicate normalized paths', () => {
    assert.throws(
      () =>
        parseAgentFileChangePlan({
          shouldPropose: true,
          files: [
            { filePath: 'src/a.ts', changeType: 'CREATE', rationale: 'one' },
            { filePath: 'src\\a.ts', changeType: 'MODIFY', rationale: 'two' },
          ],
        }),
      /Duplicate file path in plan: src\/a\.ts/,
    );
  });

  it('rejects unsupported change types', () => {
    assert.throws(
      () =>
        parseAgentFileChangePlan({
          shouldPropose: true,
          files: [{ filePath: 'a.ts', changeType: 'DELETE', rationale: 'bad' }],
        }),
      /Unsupported changeType: DELETE/,
    );
    assert.throws(
      () =>
        parseAgentFileChangePlan({
          shouldPropose: true,
          files: [{ filePath: 'a.ts', changeType: 'RENAME', rationale: 'bad' }],
        }),
      /Unsupported changeType: RENAME/,
    );
    assert.throws(
      () =>
        parseAgentFileChangePlan({
          shouldPropose: true,
          files: [{ filePath: 'a.ts', changeType: 'PATCH', rationale: 'bad' }],
        }),
      /CREATE or MODIFY/,
    );
  });

  it('rejects empty or malformed paths', () => {
    assert.throws(
      () =>
        parseAgentFileChangePlan({
          shouldPropose: true,
          files: [{ filePath: '', changeType: 'CREATE', rationale: 'x' }],
        }),
      /filePath is required/,
    );
    assert.throws(
      () =>
        parseAgentFileChangePlan({
          shouldPropose: true,
          files: [{ filePath: '../etc/passwd', changeType: 'CREATE', rationale: 'x' }],
        }),
      /\.\./,
    );
    assert.throws(
      () =>
        parseAgentFileChangePlan({
          shouldPropose: true,
          files: [{ filePath: '/abs/a.ts', changeType: 'MODIFY', rationale: 'x' }],
        }),
      /workspace-relative/,
    );
  });

  it('enforces maximum file count without truncating', () => {
    const files = Array.from({ length: 3 }, (_, index) => ({
      filePath: `src/f-${index}.ts`,
      changeType: 'CREATE' as const,
      rationale: `f${index}`,
    }));

    assert.throws(
      () => parseAgentFileChangePlan({ shouldPropose: true, files }, { maxFiles: 2 }),
      /exceeds maximum of 2 files per run \(got 3\); refusing to truncate/,
    );
  });

  it('preserves successful no-proposal behavior', () => {
    assert.deepEqual(parseAgentFileChangePlan({ shouldPropose: false, files: [] }), {
      shouldPropose: false,
      files: [],
    });
    assert.deepEqual(
      parseAgentFileChangePlan({
        shouldPropose: false,
        files: [{ filePath: 'a.ts', changeType: 'CREATE', rationale: 'ignored' }],
      }),
      { shouldPropose: false, files: [] },
    );
    assert.deepEqual(parseAgentFileChangePlan({ shouldPropose: true, files: [] }), {
      shouldPropose: false,
      files: [],
    });
  });
});
