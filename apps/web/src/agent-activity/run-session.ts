/**
 * Persist the active agent execution so a page refresh can restore the timeline
 * for RUNNING and WAITING_APPROVAL runs (broader than approval-only sessions).
 */

export type AgentRunSession = {
  workspaceId: string;
  executionId: string;
};

export const AGENT_RUN_SESSION_KEY = 'devpilot.agentRunSession';

export function saveAgentRunSession(
  storage: Pick<Storage, 'setItem'>,
  session: AgentRunSession,
): void {
  storage.setItem(AGENT_RUN_SESSION_KEY, JSON.stringify(session));
}

export function clearAgentRunSession(storage: Pick<Storage, 'removeItem'>): void {
  storage.removeItem(AGENT_RUN_SESSION_KEY);
}

export function loadAgentRunSession(
  storage: Pick<Storage, 'getItem'>,
): AgentRunSession | null {
  const raw = storage.getItem(AGENT_RUN_SESSION_KEY);
  if (!raw) return null;
  try {
    const value = JSON.parse(raw) as unknown;
    if (
      typeof value === 'object' &&
      value !== null &&
      !Array.isArray(value) &&
      typeof (value as { workspaceId?: unknown }).workspaceId === 'string' &&
      typeof (value as { executionId?: unknown }).executionId === 'string' &&
      (value as { workspaceId: string }).workspaceId.trim() &&
      (value as { executionId: string }).executionId.trim()
    ) {
      return {
        workspaceId: (value as { workspaceId: string }).workspaceId.trim(),
        executionId: (value as { executionId: string }).executionId.trim(),
      };
    }
  } catch {
    return null;
  }
  return null;
}

export function syncAgentRunSession(
  storage: Pick<Storage, 'setItem' | 'removeItem'>,
  session: AgentRunSession,
  status: string,
): 'saved' | 'cleared' {
  if (
    status === 'PENDING' ||
    status === 'RUNNING' ||
    status === 'WAITING_APPROVAL'
  ) {
    saveAgentRunSession(storage, session);
    return 'saved';
  }
  clearAgentRunSession(storage);
  return 'cleared';
}
