import type { AgentRunStepSummary } from '@devpilot/shared-types';

export interface NestActivityClient {
  /**
   * Upsert live workflow steps on Nest while LangGraph is still running.
   * Failures are logged and swallowed so activity tracking never aborts the graph.
   */
  reportSteps(
    nestApiBaseUrl: string,
    workspaceId: string,
    executionId: string,
    steps: AgentRunStepSummary[],
  ): Promise<void>;
}

/**
 * Best-effort activity reporter. Never throws — graph decisioning must not depend on it.
 */
export const defaultNestActivityClient: NestActivityClient = {
  async reportSteps(nestApiBaseUrl, workspaceId, executionId, steps) {
    if (steps.length === 0) return;

    const url =
      `${nestApiBaseUrl.replace(/\/$/, '')}/workspaces/` +
      `${encodeURIComponent(workspaceId)}/agent-runs/` +
      `${encodeURIComponent(executionId)}/activity-steps`;

    try {
      const response = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ steps }),
      });
      if (!response.ok) {
        console.warn(
          JSON.stringify({
            event: 'agent_activity_report_failed',
            executionId,
            workspaceId,
            statusCode: response.status,
          }),
        );
      }
    } catch (error: unknown) {
      console.warn(
        JSON.stringify({
          event: 'agent_activity_report_unavailable',
          executionId,
          workspaceId,
          message: error instanceof Error ? error.message : 'activity report failed',
        }),
      );
    }
  },
};
