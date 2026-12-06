import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import type { AgentRunResult } from '@devpilot/shared-types';
import { startAgentRunPoller } from './poll-agent-run';

function makeResult(status: AgentRunResult['status'], steps: AgentRunResult['steps'] = []): AgentRunResult {
  return {
    executionId: 'run-1',
    workspaceId: 'w1',
    status,
    userTask: 'task',
    analysis: null,
    implementationPlan: null,
    reviewFeedback: null,
    reviewApproved: false,
    revisionCount: 0,
    actionableTasks: [],
    relevantCodeChunks: [],
    proposedFileChanges: [],
    proposedFileChange: null,
    steps,
    errors: [],
    startedAt: '2026-01-01T00:00:00.000Z',
    completedAt: null,
    proposalRecoveryAudit: null,
  };
}

describe('startAgentRunPoller', () => {
  const timers: Array<ReturnType<typeof setTimeout>> = [];

  afterEach(() => {
    for (const timer of timers) clearTimeout(timer);
    timers.length = 0;
  });

  it('refreshes while RUNNING and stops once WAITING_APPROVAL is reached', async () => {
    const updates: AgentRunResult['status'][] = [];
    let calls = 0;
    const statuses: AgentRunResult['status'][] = ['RUNNING', 'RUNNING', 'WAITING_APPROVAL'];

    const poller = startAgentRunPoller({
      workspaceId: 'w1',
      executionId: 'run-1',
      intervalMs: 20,
      fetchRun: async () => {
        const status = statuses[Math.min(calls, statuses.length - 1)]!;
        calls += 1;
        return makeResult(status, [
          {
            stepIndex: 0,
            type: 'supervisor',
            name: 'Supervisor',
            status: calls === 1 ? 'RUNNING' : 'SUCCEEDED',
          },
        ]);
      },
      onUpdate: (result) => {
        updates.push(result.status);
      },
    });

    await new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, 120);
      timers.push(timer);
    });
    poller.stop();

    assert.ok(calls >= 2);
    assert.ok(updates.includes('RUNNING'));
    assert.ok(updates.includes('WAITING_APPROVAL'));
    const waitingIndex = updates.indexOf('WAITING_APPROVAL');
    assert.ok(waitingIndex >= 0);
    assert.equal(
      updates.slice(waitingIndex + 1).includes('RUNNING'),
      false,
      'polling should stop after WAITING_APPROVAL',
    );
  });

  it('restores timeline progress from persisted steps across polls', async () => {
    const seenStepCounts: number[] = [];
    let calls = 0;

    const poller = startAgentRunPoller({
      workspaceId: 'w1',
      executionId: 'run-1',
      intervalMs: 15,
      fetchRun: async () => {
        calls += 1;
        if (calls === 1) {
          return makeResult('RUNNING', [
            {
              stepIndex: 0,
              type: 'supervisor',
              name: 'Supervisor',
              status: 'SUCCEEDED',
            },
            {
              stepIndex: 1,
              type: 'analysis',
              name: 'Codebase Analysis',
              status: 'RUNNING',
            },
          ]);
        }
        return makeResult('SUCCEEDED', [
          {
            stepIndex: 0,
            type: 'supervisor',
            name: 'Supervisor',
            status: 'SUCCEEDED',
          },
          {
            stepIndex: 1,
            type: 'analysis',
            name: 'Codebase Analysis',
            status: 'SUCCEEDED',
          },
          {
            stepIndex: 2,
            type: 'final',
            name: 'Final Result',
            status: 'SUCCEEDED',
          },
        ]);
      },
      onUpdate: (result) => {
        seenStepCounts.push(result.steps.length);
      },
    });

    await new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, 80);
      timers.push(timer);
    });
    poller.stop();

    assert.ok(seenStepCounts.includes(2));
    assert.ok(seenStepCounts.includes(3));
  });
});
