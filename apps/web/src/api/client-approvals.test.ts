import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import {
  OPERATOR_RECOVERY_TOKEN_HEADER,
  approveAgentRunApproval,
  applyAgentRunApproval,
  getAgentRun,
  getPendingApprovals,
  recoverIncompleteProposalBatch,
  rejectAgentRunApproval,
  resumeAgentRunApproval,
  rollbackAgentRunApproval,
  setOperatorRecoveryTokenOverride,
} from './client';
import { ApiRequestError } from './errors';

const originalFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = originalFetch;
  setOperatorRecoveryTokenOverride(null);
});

describe('approval API client helpers', () => {
  it('calls the backend approval endpoints with shared DTO paths', async () => {
    const calls: Array<{ url: string; method: string; body: string | null }> = [];

    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      calls.push({
        url: String(input),
        method: init?.method ?? 'GET',
        body: typeof init?.body === 'string' ? init.body : null,
      });
      return new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }) as typeof fetch;

    await getPendingApprovals('ws-1', 'run-1');
    await approveAgentRunApproval('ws-1', 'run-1', 'ap-1');
    await rejectAgentRunApproval('ws-1', 'run-1', 'ap-1', { reason: 'nope' });
    await applyAgentRunApproval('ws-1', 'run-1', 'ap-1');
    await resumeAgentRunApproval('ws-1', 'run-1', 'ap-1');
    await rollbackAgentRunApproval('ws-1', 'run-1', 'ap-1');
    await getAgentRun('ws-1', 'run-1');

    assert.deepEqual(
      calls.map((call) => `${call.method} ${new URL(call.url).pathname}`),
      [
        'GET /workspaces/ws-1/agent-runs/run-1/approvals/pending',
        'POST /workspaces/ws-1/agent-runs/run-1/approvals/ap-1/approve',
        'POST /workspaces/ws-1/agent-runs/run-1/approvals/ap-1/reject',
        'POST /workspaces/ws-1/agent-runs/run-1/approvals/ap-1/apply',
        'POST /workspaces/ws-1/agent-runs/run-1/approvals/ap-1/resume',
        'POST /workspaces/ws-1/agent-runs/run-1/approvals/ap-1/rollback',
        'GET /workspaces/ws-1/agent-runs/run-1',
      ],
    );

    const rejectCall = calls.find((call) => call.url.endsWith('/reject'));
    assert.equal(rejectCall?.body, JSON.stringify({ reason: 'nope' }));
  });

  it('surfaces API error messages from failed responses', async () => {
    globalThis.fetch = (async () =>
      new Response(JSON.stringify({ message: 'Cannot apply a PENDING approval' }), {
        status: 400,
        headers: { 'Content-Type': 'application/json' },
      })) as typeof fetch;

    await assert.rejects(
      () => applyAgentRunApproval('ws-1', 'run-1', 'ap-1'),
      /Cannot apply a PENDING approval/,
    );
  });
});

describe('recoverIncompleteProposalBatch client', () => {
  it('posts reason + operatorId and does not retry on failure', async () => {
    let calls = 0;
    let headers: HeadersInit | undefined;
    let body: string | null = null;

    globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
      calls += 1;
      headers = init?.headers;
      body = typeof init?.body === 'string' ? init.body : null;
      return new Response(JSON.stringify({ message: 'Invalid or missing operator recovery token' }), {
        status: 401,
        headers: { 'Content-Type': 'application/json' },
      });
    }) as typeof fetch;

    await assert.rejects(
      () =>
        recoverIncompleteProposalBatch('ws-1', 'run-1', {
          reason: 'stuck mid-batch',
          operatorId: 'ops-1',
        }),
      (error: unknown) =>
        error instanceof ApiRequestError &&
        error.status === 401 &&
        /Invalid or missing operator recovery token/.test(error.message),
    );

    assert.equal(calls, 1);
    assert.equal(body, JSON.stringify({ reason: 'stuck mid-batch', operatorId: 'ops-1' }));
    const headerRecord = headers as Record<string, string>;
    assert.equal(headerRecord[OPERATOR_RECOVERY_TOKEN_HEADER], undefined);
  });

  it('attaches the operator token override header when configured out-of-band', async () => {
    setOperatorRecoveryTokenOverride('test-operator-token');
    let headerValue: string | null = null;

    globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
      const record = init?.headers as Record<string, string>;
      headerValue = record[OPERATOR_RECOVERY_TOKEN_HEADER] ?? null;
      return new Response(
        JSON.stringify({
          executionId: 'run-1',
          workspaceId: 'ws-1',
          agentRunStatus: 'CANCELLED',
          proposalPersistence: { status: 'IN_PROGRESS', intendedCount: 2, persistedCount: 1 },
          pendingApprovalsExpired: 1,
          expiredApprovalIds: ['ap-1'],
          hasAppliedChangesRemaining: false,
          recovery: {
            operatorId: 'ops-1',
            reason: 'stuck',
            recoveredAt: '2026-01-01T00:00:00.000Z',
            agentRunId: 'run-1',
            proposalPersistenceStatus: 'IN_PROGRESS',
            expiredApprovalIds: ['ap-1'],
            pendingApprovalsExpired: 1,
            hasAppliedChangesRemaining: false,
          },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }) as typeof fetch;

    const result = await recoverIncompleteProposalBatch('ws-1', 'run-1', {
      reason: 'stuck',
      operatorId: 'ops-1',
    });
    assert.equal(headerValue, 'test-operator-token');
    assert.equal(result.agentRunStatus, 'CANCELLED');
    assert.equal(result.recovery.operatorId, 'ops-1');
  });

  it('surfaces 409 concurrent/already-recovered failures', async () => {
    globalThis.fetch = (async () =>
      new Response(JSON.stringify({ message: 'already recovered' }), {
        status: 409,
        headers: { 'Content-Type': 'application/json' },
      })) as typeof fetch;

    await assert.rejects(
      () =>
        recoverIncompleteProposalBatch('ws-1', 'run-1', {
          reason: 'retry',
          operatorId: 'ops-1',
        }),
      (error: unknown) => error instanceof ApiRequestError && error.status === 409,
    );
  });
});
