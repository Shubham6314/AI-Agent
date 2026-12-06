import type {
  AgentExecutionStatus,
  AgentRunPendingApprovalResponse,
} from '@devpilot/shared-types';
import { isApprovalSessionActionable } from './operator-recovery';

export type AgentApprovalSession = {
  workspaceId: string;
  executionId: string;
};

export const AGENT_APPROVAL_SESSION_KEY = 'devpilot.agentApprovalSession';

export function saveApprovalSession(
  storage: Pick<Storage, 'setItem'>,
  session: AgentApprovalSession,
): void {
  storage.setItem(AGENT_APPROVAL_SESSION_KEY, JSON.stringify(session));
}

export function clearApprovalSession(storage: Pick<Storage, 'removeItem'>): void {
  storage.removeItem(AGENT_APPROVAL_SESSION_KEY);
}

export function loadApprovalSession(
  storage: Pick<Storage, 'getItem'>,
): AgentApprovalSession | null {
  const raw = storage.getItem(AGENT_APPROVAL_SESSION_KEY);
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

/**
 * Persist only actionable COMPLETE approval sessions. Clear for IN_PROGRESS,
 * INCOMPLETE, legacy NONE, and recovered CANCELLED so refresh cannot resurrect
 * Approve/Apply/Resume. Historical pending payloads may still be loaded for display.
 */
export function syncApprovalSessionForLifecycle(
  storage: Pick<Storage, 'setItem' | 'removeItem'>,
  session: AgentApprovalSession,
  agentRunStatus: AgentExecutionStatus,
  pending: AgentRunPendingApprovalResponse | null,
): 'saved' | 'cleared' {
  if (isApprovalSessionActionable(agentRunStatus, pending)) {
    saveApprovalSession(storage, session);
    return 'saved';
  }
  clearApprovalSession(storage);
  return 'cleared';
}
