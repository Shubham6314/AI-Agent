import type { AgentRunResult } from '@devpilot/shared-types';
import { shouldPollAgentRun } from './activity-timeline';

export const AGENT_RUN_POLL_INTERVAL_MS = 1_500;

export type AgentRunPoller = {
  stop: () => void;
};

/**
 * Poll getAgentRun while the execution is PENDING/RUNNING.
 * Stops on terminal / WAITING_APPROVAL statuses or when stop() is called.
 */
export function startAgentRunPoller(options: {
  workspaceId: string;
  executionId: string;
  intervalMs?: number;
  fetchRun: (workspaceId: string, executionId: string) => Promise<AgentRunResult>;
  onUpdate: (result: AgentRunResult) => void;
  onError?: (message: string) => void;
}): AgentRunPoller {
  const intervalMs = options.intervalMs ?? AGENT_RUN_POLL_INTERVAL_MS;
  let stopped = false;
  let inFlight = false;
  let timer: ReturnType<typeof setInterval> | null = null;

  async function tick(): Promise<void> {
    if (stopped || inFlight) return;
    inFlight = true;
    try {
      const next = await options.fetchRun(options.workspaceId, options.executionId);
      if (stopped) return;
      options.onUpdate(next);
      if (!shouldPollAgentRun(next.status)) {
        stop();
      }
    } catch (error: unknown) {
      if (!stopped) {
        options.onError?.(error instanceof Error ? error.message : 'Failed to refresh agent run');
      }
    } finally {
      inFlight = false;
    }
  }

  function stop(): void {
    stopped = true;
    if (timer) {
      clearInterval(timer);
      timer = null;
    }
  }

  void tick();
  timer = setInterval(() => {
    void tick();
  }, intervalMs);

  return { stop };
}
