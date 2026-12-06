import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { AgentRunResult, AgentRunStepSummary } from '@devpilot/shared-types';
import {
  buildActivityTimeline,
  resolveTimelineStepStatus,
  shouldPollAgentRun,
} from './activity-timeline';

function step(
  overrides: Partial<AgentRunStepSummary> & Pick<AgentRunStepSummary, 'stepIndex' | 'type'>,
): AgentRunStepSummary {
  const titles: Record<string, string> = {
    supervisor: 'Supervisor',
    analysis: 'Codebase Analysis',
    planning: 'Planning',
    review: 'Review',
    breakdown: 'Task Breakdown',
    file_propose: 'File Change Proposal',
    awaiting_human: 'Waiting for Human Approval',
    post_approval: 'Post Approval Continuation',
    final: 'Final Result',
  };
  return {
    name: titles[overrides.type] ?? overrides.type,
    status: 'SUCCEEDED',
    ...overrides,
  };
}

function run(
  overrides: Partial<Pick<AgentRunResult, 'status' | 'steps' | 'errors'>> = {},
): Pick<AgentRunResult, 'status' | 'steps' | 'errors'> {
  return {
    status: 'RUNNING',
    steps: [],
    errors: [],
    ...overrides,
  };
}

describe('resolveTimelineStepStatus', () => {
  it('keeps awaiting_human as RUNNING while the run waits for approval', () => {
    assert.equal(
      resolveTimelineStepStatus(step({ stepIndex: 6, type: 'awaiting_human' }), 'WAITING_APPROVAL'),
      'RUNNING',
    );
  });

  it('does not leave analysis RUNNING after the run failed', () => {
    assert.equal(
      resolveTimelineStepStatus(
        step({ stepIndex: 1, type: 'analysis', status: 'RUNNING' }),
        'FAILED',
      ),
      'FAILED',
    );
  });

  it('preserves SKIPPED stages', () => {
    assert.equal(
      resolveTimelineStepStatus(
        step({ stepIndex: 2, type: 'planning', status: 'SKIPPED' }),
        'FAILED',
      ),
      'SKIPPED',
    );
  });
});

describe('buildActivityTimeline', () => {
  it('maps persisted workflow steps to timeline statuses and highlights the current stage', () => {
    const stages = buildActivityTimeline(
      run({
        status: 'RUNNING',
        steps: [
          step({ stepIndex: 0, type: 'supervisor', status: 'SUCCEEDED' }),
          step({ stepIndex: 1, type: 'analysis', status: 'RUNNING' }),
        ],
      }),
    );

    assert.equal(stages.length, 2);
    assert.equal(stages[0]?.status, 'SUCCEEDED');
    assert.equal(stages[1]?.type, 'analysis');
    assert.equal(stages[1]?.status, 'RUNNING');
    assert.equal(stages[1]?.isCurrent, true);
    assert.match(stages[1]?.description ?? '', /Analyzing project files/);
  });

  it('shows waiting for approval instead of thinking', () => {
    const stages = buildActivityTimeline(
      run({
        status: 'WAITING_APPROVAL',
        steps: [
          step({ stepIndex: 0, type: 'supervisor' }),
          step({ stepIndex: 1, type: 'analysis' }),
          step({ stepIndex: 2, type: 'planning' }),
          step({ stepIndex: 3, type: 'review' }),
          step({ stepIndex: 4, type: 'breakdown' }),
          step({ stepIndex: 5, type: 'file_propose' }),
          step({ stepIndex: 6, type: 'awaiting_human' }),
        ],
      }),
    );

    const waiting = stages.find((stage) => stage.type === 'awaiting_human');
    assert.ok(waiting);
    assert.equal(waiting.status, 'RUNNING');
    assert.equal(waiting.isCurrent, true);
    assert.match(waiting.description, /Waiting for your approval/);
    assert.ok(stages.every((stage) => stage.type === 'awaiting_human' || stage.status !== 'RUNNING'));
  });

  it('marks failed executions and selects the failed stage as current', () => {
    const stages = buildActivityTimeline(
      run({
        status: 'FAILED',
        steps: [
          step({ stepIndex: 0, type: 'supervisor' }),
          step({ stepIndex: 1, type: 'analysis', status: 'FAILED', error: 'search down' }),
          step({ stepIndex: 2, type: 'planning', status: 'SKIPPED' }),
        ],
        errors: ['search down'],
      }),
    );

    assert.equal(stages[1]?.status, 'FAILED');
    assert.equal(stages[1]?.isCurrent, true);
    assert.equal(stages[2]?.status, 'SKIPPED');
  });

  it('marks completed executions and surfaces the final stage', () => {
    const stages = buildActivityTimeline(
      run({
        status: 'SUCCEEDED',
        steps: [
          step({ stepIndex: 0, type: 'supervisor' }),
          step({ stepIndex: 1, type: 'final' }),
        ],
      }),
    );

    const final = stages.find((stage) => stage.type === 'final');
    assert.ok(final);
    assert.equal(final.title, 'Completed');
    assert.equal(final.isCurrent, true);
  });

  it('shows applying changes while an apply action is in progress', () => {
    const stages = buildActivityTimeline(
      run({
        status: 'WAITING_APPROVAL',
        steps: [
          step({ stepIndex: 0, type: 'file_propose' }),
          step({ stepIndex: 1, type: 'awaiting_human' }),
        ],
      }),
      { busyAction: 'apply:ap-1' },
    );

    const applying = stages.find((stage) => stage.type === 'applying_changes');
    assert.ok(applying);
    assert.equal(applying.status, 'RUNNING');
    assert.equal(applying.isCurrent, true);
    assert.match(applying.description, /Applying approved changes/);
  });

  it('shows resuming workflow while resume is in progress', () => {
    const stages = buildActivityTimeline(
      run({
        status: 'WAITING_APPROVAL',
        steps: [
          step({ stepIndex: 0, type: 'awaiting_human' }),
        ],
      }),
      { busyAction: 'resume:ap-1' },
    );

    const resuming = stages.find((stage) => stage.type === 'post_approval');
    assert.ok(resuming);
    assert.equal(resuming.status, 'RUNNING');
    assert.equal(resuming.isCurrent, true);
  });

  it('does not invent stages that have not started', () => {
    const stages = buildActivityTimeline(
      run({
        status: 'RUNNING',
        steps: [step({ stepIndex: 0, type: 'supervisor', status: 'RUNNING' })],
      }),
    );

    assert.deepEqual(
      stages.map((stage) => stage.type),
      ['supervisor'],
    );
  });

  it('builds independent timelines for multiple running executions', () => {
    const first = buildActivityTimeline(
      run({
        status: 'RUNNING',
        steps: [
          step({ stepIndex: 0, type: 'supervisor' }),
          step({ stepIndex: 1, type: 'analysis', status: 'RUNNING' }),
        ],
      }),
    );
    const second = buildActivityTimeline(
      run({
        status: 'RUNNING',
        steps: [
          step({ stepIndex: 0, type: 'supervisor' }),
          step({ stepIndex: 1, type: 'analysis' }),
          step({ stepIndex: 2, type: 'planning', status: 'RUNNING' }),
        ],
      }),
    );

    assert.equal(first.find((stage) => stage.isCurrent)?.type, 'analysis');
    assert.equal(second.find((stage) => stage.isCurrent)?.type, 'planning');
    assert.notEqual(first.length, second.length);
  });

  it('inserts a succeeded Applying Changes stage after wait when resume steps exist', () => {
    const stages = buildActivityTimeline(
      run({
        status: 'SUCCEEDED',
        steps: [
          step({ stepIndex: 0, type: 'awaiting_human' }),
          step({ stepIndex: 1, type: 'post_approval' }),
          step({ stepIndex: 2, type: 'final' }),
        ],
      }),
    );

    const types = stages.map((stage) => stage.type);
    assert.deepEqual(types, ['awaiting_human', 'applying_changes', 'post_approval', 'final']);
    assert.equal(stages[1]?.status, 'SUCCEEDED');
  });
});

describe('shouldPollAgentRun', () => {
  it('polls only while the run is actively executing', () => {
    assert.equal(shouldPollAgentRun('PENDING'), true);
    assert.equal(shouldPollAgentRun('RUNNING'), true);
    assert.equal(shouldPollAgentRun('WAITING_APPROVAL'), false);
    assert.equal(shouldPollAgentRun('SUCCEEDED'), false);
    assert.equal(shouldPollAgentRun('FAILED'), false);
    assert.equal(shouldPollAgentRun('CANCELLED'), false);
  });
});
