import type { ProjectSummary, WorkspaceSummary } from '@devpilot/shared-types';

interface ProjectListProps {
  projects: ProjectSummary[];
  scanningWorkspaceId: string | null;
  indexingWorkspaceId: string | null;
  unregisteringProjectId: string | null;
  onScan: (workspace: WorkspaceSummary) => void;
  onIndex: (workspace: WorkspaceSummary) => void;
  onUnregister: (project: ProjectSummary) => void;
}

function scanStatusLabel(status: WorkspaceSummary['scanStatus']): string {
  switch (status) {
    case 'NEVER_SCANNED':
      return 'Never scanned';
    case 'PENDING':
      return 'Pending';
    case 'SCANNING':
      return 'Scanning…';
    case 'SUCCEEDED':
      return 'Succeeded';
    case 'FAILED':
      return 'Failed';
    default:
      return status;
  }
}

function indexStatusLabel(status: WorkspaceSummary['indexStatus']): string {
  switch (status) {
    case 'NEVER_INDEXED':
      return 'Never indexed';
    case 'PENDING':
      return 'Pending';
    case 'INDEXING':
      return 'Indexing…';
    case 'SUCCEEDED':
      return 'Succeeded';
    case 'PARTIAL':
      return 'Partial success';
    case 'FAILED':
      return 'Failed';
    default:
      return status;
  }
}

export function ProjectList({
  projects,
  scanningWorkspaceId,
  indexingWorkspaceId,
  unregisteringProjectId,
  onScan,
  onIndex,
  onUnregister,
}: ProjectListProps) {
  if (projects.length === 0) {
    return (
      <section className="panel">
        <h2>Registered projects</h2>
        <p className="hint">No projects yet. Register a local folder to begin.</p>
      </section>
    );
  }

  return (
    <section className="panel">
      <h2>Registered projects</h2>
      <ul className="project-list">
        {projects.map((project) => {
          const projectBusy =
            unregisteringProjectId === project.id ||
            project.workspaces.some(
              (workspace) =>
                scanningWorkspaceId === workspace.id || indexingWorkspaceId === workspace.id,
            );
          const unregistering = unregisteringProjectId === project.id;

          return (
          <li key={project.id} className="project-card">
            <div className="project-card__header">
              <div>
                <h3>{project.name}</h3>
                {project.description ? <p className="hint">{project.description}</p> : null}
              </div>
              <button
                type="button"
                className="danger-button"
                onClick={() => onUnregister(project)}
                disabled={projectBusy}
              >
                {unregistering ? 'Unregistering…' : 'Unregister'}
              </button>
            </div>
            {project.workspaces.map((workspace) => {
              const scanning = scanningWorkspaceId === workspace.id;
              const indexing = indexingWorkspaceId === workspace.id;
              const busy = scanning || indexing || unregistering;
              return (
                <div key={workspace.id} className="workspace-row">
                  <div>
                    <p className="workspace-name">{workspace.name}</p>
                    <p className="mono muted">{workspace.rootPath ?? 'No path'}</p>
                    <p>
                      Scan: <strong>{scanStatusLabel(workspace.scanStatus)}</strong>
                      {workspace.lastScannedAt
                        ? ` · ${new Date(workspace.lastScannedAt).toLocaleString()}`
                        : null}
                    </p>
                    <p>
                      Index: <strong>{indexStatusLabel(workspace.indexStatus)}</strong>
                      {workspace.lastIndexedAt
                        ? ` · ${new Date(workspace.lastIndexedAt).toLocaleString()}`
                        : null}
                    </p>
                    {workspace.scanError ? <p className="error">{workspace.scanError}</p> : null}
                    {workspace.indexError ? <p className="error">{workspace.indexError}</p> : null}
                  </div>

                  <div className="workspace-actions">
                    <button
                      type="button"
                      onClick={() => onScan(workspace)}
                      disabled={busy || !workspace.rootPath}
                    >
                      {scanning ? 'Scanning…' : 'Scan workspace'}
                    </button>
                    <button
                      type="button"
                      onClick={() => onIndex(workspace)}
                      disabled={busy || !workspace.rootPath}
                    >
                      {indexing ? 'Indexing…' : 'Index workspace'}
                    </button>
                  </div>

                  {workspace.indexStats ? (
                    <div className="scan-results">
                      <h4>Index stats</h4>
                      <dl className="scan-meta">
                        <div>
                          <dt>Files discovered</dt>
                          <dd>{workspace.indexStats.filesDiscovered}</dd>
                        </div>
                        <div>
                          <dt>Files eligible</dt>
                          <dd>{workspace.indexStats.filesEligible}</dd>
                        </div>
                        <div>
                          <dt>Files indexed</dt>
                          <dd>{workspace.indexStats.filesProcessed}</dd>
                        </div>
                        <div>
                          <dt>Files skipped</dt>
                          <dd>{workspace.indexStats.filesSkipped}</dd>
                        </div>
                        <div>
                          <dt>Files failed</dt>
                          <dd>{workspace.indexStats.filesFailed}</dd>
                        </div>
                        <div>
                          <dt>Chunks created</dt>
                          <dd>{workspace.indexStats.chunksCreated}</dd>
                        </div>
                        <div>
                          <dt>Chunks updated</dt>
                          <dd>{workspace.indexStats.chunksUpdated}</dd>
                        </div>
                        <div>
                          <dt>Chunks skipped</dt>
                          <dd>{workspace.indexStats.chunksSkipped}</dd>
                        </div>
                        <div>
                          <dt>Chunks deleted</dt>
                          <dd>{workspace.indexStats.chunksDeleted}</dd>
                        </div>
                        <div>
                          <dt>Status</dt>
                          <dd>{indexStatusLabel(workspace.indexStatus)}</dd>
                        </div>
                      </dl>
                      {workspace.indexStats.errors.length > 0 ? (
                        <details>
                          <summary>Errors ({workspace.indexStats.errors.length})</summary>
                          <ul>
                            {workspace.indexStats.errors.map((error) => (
                              <li key={error}>{error}</li>
                            ))}
                          </ul>
                        </details>
                      ) : null}
                    </div>
                  ) : null}

                  {workspace.scanMetadata ? (
                    <div className="scan-results">
                      <h4>Scan results</h4>
                      <dl className="scan-meta">
                        <div>
                          <dt>Files</dt>
                          <dd>{workspace.scanMetadata.fileCount}</dd>
                        </div>
                        <div>
                          <dt>Directories</dt>
                          <dd>{workspace.scanMetadata.directoryCount}</dd>
                        </div>
                        <div>
                          <dt>Ignored</dt>
                          <dd>{workspace.scanMetadata.ignoredCount}</dd>
                        </div>
                        <div>
                          <dt>Truncated</dt>
                          <dd>{workspace.scanMetadata.truncated ? 'yes' : 'no'}</dd>
                        </div>
                      </dl>
                      <p>
                        <strong>Languages:</strong>{' '}
                        {workspace.scanMetadata.languages.length > 0
                          ? workspace.scanMetadata.languages
                              .map((lang) => `${lang.name} (${lang.fileCount})`)
                              .join(', ')
                          : 'None detected'}
                      </p>
                      <details>
                        <summary>Directory structure</summary>
                        <pre className="tree">
                          {renderTree(workspace.scanMetadata.tree, 0)}
                        </pre>
                      </details>
                    </div>
                  ) : null}
                </div>
              );
            })}
          </li>
          );
        })}
      </ul>
    </section>
  );
}

function renderTree(
  node: NonNullable<WorkspaceSummary['scanMetadata']>['tree'],
  depth: number,
): string {
  const indent = '  '.repeat(depth);
  const suffix = node.type === 'directory' ? '/' : '';
  const line = `${indent}${node.name}${suffix}`;
  const childLines = (node.children ?? []).map((child) => renderTree(child, depth + 1));
  return [line, ...childLines].join('\n');
}
