import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  clearAgentRunSession,
  loadAgentRunSession,
  saveAgentRunSession,
  syncAgentRunSession,
} from './run-session';

function memoryStorage(initial: Record<string, string> = {}) {
  const data = { ...initial };
  return {
    getItem(key: string) {
      return Object.prototype.hasOwnProperty.call(data, key) ? data[key]! : null;
    },
    setItem(key: string, value: string) {
      data[key] = value;
    },
    removeItem(key: string) {
      delete data[key];
    },
    dump() {
      return { ...data };
    },
  };
}

describe('agent run session', () => {
  it('saves and restores an active execution for page refresh', () => {
    const storage = memoryStorage();
    saveAgentRunSession(storage, { workspaceId: 'w1', executionId: 'run-1' });
    assert.deepEqual(loadAgentRunSession(storage), {
      workspaceId: 'w1',
      executionId: 'run-1',
    });
  });

  it('keeps RUNNING and WAITING_APPROVAL sessions and clears terminal ones', () => {
    const storage = memoryStorage();
    assert.equal(
      syncAgentRunSession(storage, { workspaceId: 'w1', executionId: 'run-1' }, 'RUNNING'),
      'saved',
    );
    assert.ok(loadAgentRunSession(storage));

    assert.equal(
      syncAgentRunSession(storage, { workspaceId: 'w1', executionId: 'run-1' }, 'WAITING_APPROVAL'),
      'saved',
    );

    assert.equal(
      syncAgentRunSession(storage, { workspaceId: 'w1', executionId: 'run-1' }, 'SUCCEEDED'),
      'cleared',
    );
    assert.equal(loadAgentRunSession(storage), null);
  });

  it('clearAgentRunSession removes the key', () => {
    const storage = memoryStorage();
    saveAgentRunSession(storage, { workspaceId: 'w1', executionId: 'run-1' });
    clearAgentRunSession(storage);
    assert.equal(loadAgentRunSession(storage), null);
  });
});
