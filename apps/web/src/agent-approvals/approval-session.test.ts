import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  AGENT_APPROVAL_SESSION_KEY,
  clearApprovalSession,
  loadApprovalSession,
  saveApprovalSession,
  syncApprovalSessionForLifecycle,
} from './approval-session';
import { makeFileChange, makePair, makePending } from './test-fixtures';

function memoryStorage(): Storage {
  const map = new Map<string, string>();
  return {
    get length() {
      return map.size;
    },
    clear() {
      map.clear();
    },
    getItem(key: string) {
      return map.has(key) ? map.get(key)! : null;
    },
    key(index: number) {
      return [...map.keys()][index] ?? null;
    },
    removeItem(key: string) {
      map.delete(key);
    },
    setItem(key: string, value: string) {
      map.set(key, value);
    },
  };
}

describe('approval-session restore', () => {
  it('persists and restores a WAITING_APPROVAL session after refresh', () => {
    const storage = memoryStorage();
    saveApprovalSession(storage, { workspaceId: 'ws-1', executionId: 'run-9' });
    assert.equal(storage.getItem(AGENT_APPROVAL_SESSION_KEY) != null, true);
    assert.deepEqual(loadApprovalSession(storage), {
      workspaceId: 'ws-1',
      executionId: 'run-9',
    });
  });

  it('clears the session after terminal completion', () => {
    const storage = memoryStorage();
    saveApprovalSession(storage, { workspaceId: 'ws-1', executionId: 'run-9' });
    clearApprovalSession(storage);
    assert.equal(loadApprovalSession(storage), null);
  });

  it('ignores corrupt session payloads', () => {
    const storage = memoryStorage();
    storage.setItem(AGENT_APPROVAL_SESSION_KEY, '{not-json');
    assert.equal(loadApprovalSession(storage), null);
    storage.setItem(AGENT_APPROVAL_SESSION_KEY, JSON.stringify({ workspaceId: '' }));
    assert.equal(loadApprovalSession(storage), null);
  });

  it('does not resurrect an actionable session for non-COMPLETE / recovered lifecycles', () => {
    const storage = memoryStorage();
    const session = { workspaceId: 'ws-1', executionId: 'run-9' };
    saveApprovalSession(storage, session);

    const incomplete = makePending(
      [
        makePair({
          approvalId: 'ap-A',
          status: 'PENDING',
          fileChange: makeFileChange({ id: 'fc-A', path: 'a.ts' }),
        }),
      ],
      {
        proposalPersistence: { status: 'INCOMPLETE', intendedCount: 2, persistedCount: 1 },
      },
    );
    assert.equal(
      syncApprovalSessionForLifecycle(storage, session, 'WAITING_APPROVAL', incomplete),
      'cleared',
    );
    assert.equal(loadApprovalSession(storage), null);

    saveApprovalSession(storage, session);
    const recovered = makePending(
      [
        makePair({
          approvalId: 'ap-A',
          status: 'EXPIRED',
          fileChange: makeFileChange({ id: 'fc-A', path: 'a.ts' }),
          reason: 'Expired by operator recovery: stuck',
        }),
      ],
      {
        proposalPersistence: { status: 'IN_PROGRESS', intendedCount: 2, persistedCount: 1 },
        agentRunStatus: 'CANCELLED',
      },
    );
    assert.equal(
      syncApprovalSessionForLifecycle(storage, session, 'CANCELLED', recovered),
      'cleared',
    );
    assert.equal(loadApprovalSession(storage), null);

    const complete = makePending(
      [
        makePair({
          approvalId: 'ap-A',
          status: 'PENDING',
          fileChange: makeFileChange({ id: 'fc-A', path: 'a.ts' }),
        }),
      ],
      {
        proposalPersistence: { status: 'COMPLETE', intendedCount: 1, persistedCount: 1 },
      },
    );
    assert.equal(
      syncApprovalSessionForLifecycle(storage, session, 'WAITING_APPROVAL', complete),
      'saved',
    );
    assert.deepEqual(loadApprovalSession(storage), session);
  });
});
