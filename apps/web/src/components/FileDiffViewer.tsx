import type { AgentRunApprovalFileChangePair } from '@devpilot/shared-types';
import { getApprovalItemDisplayStatus } from '../agent-approvals/approval-ui';

type FileDiffViewerProps = {
  pair: AgentRunApprovalFileChangePair | null;
};

export function FileDiffViewer({ pair }: FileDiffViewerProps) {
  if (!pair) {
    return (
      <div className="file-diff-viewer">
        <p className="hint">Select a proposed file to inspect its diff.</p>
      </div>
    );
  }

  const { approval, fileChange } = pair;
  const displayStatus = getApprovalItemDisplayStatus(pair);
  const path = fileChange?.path ?? 'Unknown path';
  const changeType = fileChange?.changeType ?? '—';
  const diffSummary = fileChange?.diffSummary?.trim() || 'No diff summary available.';
  const unifiedDiff = fileChange?.unifiedDiff?.trim() ?? '';

  return (
    <div className="file-diff-viewer">
      <div className="file-diff-viewer__header">
        <h4 className="mono">{path}</h4>
        <p className="muted">
          {changeType} · approval {displayStatus}
          {approval.reason ? ` · ${approval.reason}` : ''}
        </p>
      </div>

      <div>
        <h5>Summary</h5>
        <pre className="agent-block file-diff-viewer__summary">{diffSummary}</pre>
      </div>

      <div>
        <h5>Unified diff</h5>
        {unifiedDiff ? (
          <pre className="agent-block file-diff-viewer__diff">{unifiedDiff}</pre>
        ) : (
          <p className="hint">No unified diff is available for this proposal.</p>
        )}
      </div>
    </div>
  );
}
