import { useCallback, useEffect, useState } from 'react';
import type { ProjectSummary, WorkspaceSummary } from '@devpilot/shared-types';
import {
  createProject,
  deleteProject,
  indexWorkspace,
  listProjects,
  scanWorkspace,
} from './api/client';
import { AgentTasksPanel } from './components/AgentTasksPanel';
import { ChatPanel } from './components/ChatPanel';
import { CodebaseAskPanel } from './components/CodebaseAskPanel';
import { ProjectList } from './components/ProjectList';
import { ProjectRegisterForm, type ProjectRegisterValues } from './components/ProjectRegisterForm';

type ListState =
  | { kind: 'loading' }
  | { kind: 'ok'; projects: ProjectSummary[] }
  | { kind: 'error'; message: string };

type View = 'chat' | 'workspaces' | 'codebase' | 'agents';

export function App() {
  const [view, setView] = useState<View>('chat');
  const [listState, setListState] = useState<ListState>({ kind: 'loading' });
  const [scanningWorkspaceId, setScanningWorkspaceId] = useState<string | null>(null);
  const [indexingWorkspaceId, setIndexingWorkspaceId] = useState<string | null>(null);
  const [unregisteringProjectId, setUnregisteringProjectId] = useState<string | null>(null);
  const [scanBanner, setScanBanner] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    setListState({ kind: 'loading' });
    try {
      const projects = await listProjects();
      setListState({ kind: 'ok', projects });
    } catch (error: unknown) {
      setListState({
        kind: 'error',
        message: error instanceof Error ? error.message : 'Failed to load projects',
      });
    }
  }, []);

  useEffect(() => {
    if (view === 'workspaces') {
      void refresh();
    }
  }, [refresh, view]);

  async function handleRegister(values: ProjectRegisterValues): Promise<void> {
    await createProject({
      name: values.name,
      description: values.description || undefined,
      rootPath: values.rootPath,
      workspaceName: values.workspaceName || undefined,
    });
    setScanBanner('Project registered. You can scan or index the workspace when ready.');
    await refresh();
  }

  async function handleScan(workspace: WorkspaceSummary): Promise<void> {
    setScanBanner(null);
    setScanningWorkspaceId(workspace.id);
    try {
      const updated = await scanWorkspace(workspace.id);
      setScanBanner(
        updated.scanStatus === 'SUCCEEDED'
          ? `Scan succeeded for ${updated.name}.`
          : `Scan finished with status ${updated.scanStatus}.`,
      );
      await refresh();
    } catch (error: unknown) {
      setScanBanner(error instanceof Error ? error.message : 'Scan failed');
      await refresh();
    } finally {
      setScanningWorkspaceId(null);
    }
  }

  async function handleIndex(workspace: WorkspaceSummary): Promise<void> {
    setScanBanner(null);
    setIndexingWorkspaceId(workspace.id);
    try {
      const result = await indexWorkspace(workspace.id);
      const stats = result.indexStats;
      setScanBanner(
        result.indexStatus === 'SUCCEEDED'
          ? `Index succeeded for ${workspace.name}: ${stats?.chunksCreated ?? 0} created, ${stats?.chunksUpdated ?? 0} updated, ${stats?.chunksSkipped ?? 0} skipped.`
          : `Index finished with status ${result.indexStatus}.`,
      );
      await refresh();
    } catch (error: unknown) {
      setScanBanner(error instanceof Error ? error.message : 'Indexing failed');
      await refresh();
    } finally {
      setIndexingWorkspaceId(null);
    }
  }

  async function handleUnregister(project: ProjectSummary): Promise<void> {
    const confirmed = window.confirm(
      `Unregister “${project.name}”? This removes the project, its workspaces, and indexed chunks from DevPilot. Files on disk are not deleted.`,
    );
    if (!confirmed) return;

    setScanBanner(null);
    setUnregisteringProjectId(project.id);
    try {
      const result = await deleteProject(project.id);
      setScanBanner(
        `Unregistered “${result.name}” (${result.workspaceCount} workspace${result.workspaceCount === 1 ? '' : 's'} removed).`,
      );
      await refresh();
    } catch (error: unknown) {
      setScanBanner(error instanceof Error ? error.message : 'Unregister failed');
      await refresh();
    } finally {
      setUnregisteringProjectId(null);
    }
  }

  return (
    <main className="app app--wide">
      <header className="hero">
        <p className="eyebrow">DevPilot</p>
        <h1>Autonomous AI coding assistant</h1>
        <p className="lede">
          Ask Gemini for help, or register a local folder to scan and index source code.
        </p>
        <nav className="view-nav" aria-label="Primary">
          <button
            type="button"
            className={view === 'chat' ? 'active' : 'secondary'}
            onClick={() => setView('chat')}
          >
            Chat
          </button>
          <button
            type="button"
            className={view === 'workspaces' ? 'active' : 'secondary'}
            onClick={() => setView('workspaces')}
          >
            Workspaces
          </button>
          <button
            type="button"
            className={view === 'codebase' ? 'active' : 'secondary'}
            onClick={() => setView('codebase')}
          >
            Codebase Q&amp;A
          </button>
          <button
            type="button"
            className={view === 'agents' ? 'active' : 'secondary'}
            onClick={() => setView('agents')}
          >
            Agent Tasks
          </button>
        </nav>
      </header>

      {view === 'chat' ? <ChatPanel /> : null}
      {view === 'codebase' ? <CodebaseAskPanel /> : null}
      {view === 'agents' ? <AgentTasksPanel /> : null}

      {view === 'workspaces' ? (
        <>
          <ProjectRegisterForm onSubmit={handleRegister} />

          {scanBanner ? <p className="banner">{scanBanner}</p> : null}

          {listState.kind === 'loading' ? <p className="hint">Loading projects…</p> : null}
          {listState.kind === 'error' ? (
            <p className="error">
              {listState.message}{' '}
              <button type="button" className="linkish" onClick={() => void refresh()}>
                Retry
              </button>
            </p>
          ) : null}
          {listState.kind === 'ok' ? (
            <ProjectList
              projects={listState.projects}
              scanningWorkspaceId={scanningWorkspaceId}
              indexingWorkspaceId={indexingWorkspaceId}
              unregisteringProjectId={unregisteringProjectId}
              onScan={(workspace) => void handleScan(workspace)}
              onIndex={(workspace) => void handleIndex(workspace)}
              onUnregister={(project) => void handleUnregister(project)}
            />
          ) : null}
        </>
      ) : null}
    </main>
  );
}
