import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { buildUnifiedDiff } from '@devpilot/shared-types';

describe('buildUnifiedDiff', () => {
  it('emits added lines for CREATE', () => {
    const diff = buildUnifiedDiff('src/new.ts', null, 'line1\nline2\n');
    assert.match(diff, /--- \/dev\/null/);
    assert.match(diff, /\+\+\+ b\/src\/new\.ts/);
    assert.match(diff, /^\+line1$/m);
    assert.match(diff, /^\+line2$/m);
    assert.equal(/^-/m.test(diff.replace(/^---.*$/m, '')), false);
  });

  it('emits old/new lines for MODIFY', () => {
    const diff = buildUnifiedDiff('a.ts', 'old line\nkeep\n', 'new line\nkeep\n');
    assert.match(diff, /--- a\/a\.ts/);
    assert.match(diff, /\+\+\+ b\/a\.ts/);
    assert.match(diff, /^-old line$/m);
    assert.match(diff, /^\+new line$/m);
    assert.match(diff, /^ keep$/m);
  });
});
