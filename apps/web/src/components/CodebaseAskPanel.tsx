import { useEffect, useMemo, useState, type FormEvent } from 'react';
import type { CodebaseAskResponse, ProjectSummary, WorkspaceSummary } from '@devpilot/shared-types';
import { askCodebase, listProjects } from '../api/client';

function isIndexed(workspace: WorkspaceSummary): boolean {
  return (
    workspace.indexStatus === 'SUCCEEDED' ||
    workspace.indexStatus === 'PARTIAL' ||
    (workspace.indexStats?.chunksCreated ?? 0) + (workspace.indexStats?.chunksUpdated ?? 0) > 0
  );
}

function workspaceLabel(project: ProjectSummary, workspace: WorkspaceSummary): string {
  const path = workspace.rootPath ? ` — ${workspace.rootPath}` : '';
  return `${project.name} / ${workspace.name}${path}`;
}

export function CodebaseAskPanel() {
  const [projects, setProjects] = useState<ProjectSummary[]>([]);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [workspaceId, setWorkspaceId] = useState('');
  const [question, setQuestion] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<CodebaseAskResponse | null>(null);

  const indexedWorkspaces = useMemo(() => {
    const rows: Array<{ id: string; label: string }> = [];
    for (const project of projects) {
      for (const workspace of project.workspaces) {
        if (isIndexed(workspace)) {
          rows.push({ id: workspace.id, label: workspaceLabel(project, workspace) });
        }
      }
    }
    return rows;
  }, [projects]);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const list = await listProjects();
        if (cancelled) return;
        setProjects(list);
        setLoadError(null);
      } catch (err: unknown) {
        if (cancelled) return;
        setLoadError(err instanceof Error ? err.message : 'Failed to load workspaces');
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (
      workspaceId &&
      !indexedWorkspaces.some((workspace) => workspace.id === workspaceId)
    ) {
      setWorkspaceId('');
    }
  }, [indexedWorkspaces, workspaceId]);

  async function handleSubmit(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    const trimmed = question.trim();
    if (!workspaceId || !trimmed || loading) return;

    setLoading(true);
    setError(null);
    setResult(null);
    try {
      const response = await askCodebase(workspaceId, { question: trimmed });
      setResult(response);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to answer codebase question');
    } finally {
      setLoading(false);
    }
  }

  return (
    <section className="panel">
      <h2>Codebase Q&amp;A</h2>
      <p className="hint">
        Ask questions about an indexed workspace. Answers are grounded in retrieved source
        chunks (RAG), separate from general chat.
      </p>

      {loadError ? <p className="error">{loadError}</p> : null}

      {indexedWorkspaces.length === 0 && !loadError ? (
        <p className="hint">
          No indexed workspaces yet. Register a project, run Index workspace, then return here.
        </p>
      ) : (
        <form className="form" onSubmit={(event) => void handleSubmit(event)}>
          <label>
            Workspace
            <select
              value={workspaceId}
              onChange={(event) => setWorkspaceId(event.target.value)}
              disabled={loading}
              required
            >
              <option value="">Select an indexed workspace…</option>
              {indexedWorkspaces.map((workspace) => (
                <option key={workspace.id} value={workspace.id}>
                  {workspace.label}
                </option>
              ))}
            </select>
          </label>

          <label>
            Question
            <textarea
              rows={4}
              value={question}
              onChange={(event) => setQuestion(event.target.value)}
              placeholder="Where is authentication implemented?"
              disabled={loading}
              required
            />
          </label>

          <button type="submit" disabled={loading || !workspaceId || !question.trim()}>
            {loading ? 'Searching…' : 'Ask codebase'}
          </button>
        </form>
      )}

      {error ? <p className="error">{error}</p> : null}

      {result ? (
        <div className="codebase-answer">
          {result.insufficientContext ? (
            <p className="hint">{result.answer}</p>
          ) : (
            <>
              <h3>Answer</h3>
              <div className="codebase-answer__text">{result.answer}</div>
              {result.sources.length > 0 ? (
                <>
                  <h4>Sources</h4>
                  <ul className="codebase-sources">
                    {result.sources.map((source) => (
                      <li key={`${source.filePath}:${source.startLine}-${source.endLine}`}>
                        <span className="mono">{source.filePath}</span>
                        <span className="muted">
                          {' '}
                          lines {source.startLine}–{source.endLine}
                        </span>
                      </li>
                    ))}
                  </ul>
                </>
              ) : null}
            </>
          )}
        </div>
      ) : null}
    </section>
  );
}
