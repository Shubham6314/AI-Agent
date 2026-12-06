import { Component, type ErrorInfo, type ReactNode } from 'react';

type AgentPanelErrorBoundaryProps = {
  children: ReactNode;
  title?: string;
  onRetry?: () => void;
};

type AgentPanelErrorBoundaryState = {
  error: Error | null;
};

/**
 * Prevents a render crash in the agent result/approval tree from blanking the
 * whole Agent Tasks page (dark empty body with no recovery UI).
 */
export class AgentPanelErrorBoundary extends Component<
  AgentPanelErrorBoundaryProps,
  AgentPanelErrorBoundaryState
> {
  state: AgentPanelErrorBoundaryState = { error: null };

  static getDerivedStateFromError(error: Error): AgentPanelErrorBoundaryState {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error('[AgentTasks] render failed', error, info.componentStack);
  }

  private handleRetry = (): void => {
    this.setState({ error: null });
    this.props.onRetry?.();
  };

  render(): ReactNode {
    if (!this.state.error) {
      return this.props.children;
    }

    return (
      <div className="agent-recovery" role="alert">
        <h3>{this.props.title ?? 'Agent Tasks display error'}</h3>
        <p className="error">
          The approval panel failed to render. The agent run may still be waiting for approval —
          retry loading this view, or reload pending approvals.
        </p>
        <pre className="agent-block">{this.state.error.message}</pre>
        <button type="button" onClick={this.handleRetry}>
          Retry render
        </button>
      </div>
    );
  }
}
