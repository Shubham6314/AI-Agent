import { useState, type FormEvent } from 'react';

export interface ProjectRegisterValues {
  name: string;
  description: string;
  rootPath: string;
  workspaceName: string;
}

interface ProjectRegisterFormProps {
  disabled?: boolean;
  onSubmit: (values: ProjectRegisterValues) => Promise<void>;
}

export function ProjectRegisterForm({ disabled, onSubmit }: ProjectRegisterFormProps) {
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [rootPath, setRootPath] = useState('');
  const [workspaceName, setWorkspaceName] = useState('default');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleSubmit(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      await onSubmit({ name, description, rootPath, workspaceName });
      setName('');
      setDescription('');
      setRootPath('');
      setWorkspaceName('default');
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to register project');
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <form className="panel form" onSubmit={(event) => void handleSubmit(event)}>
      <h2>Register local project</h2>
      <p className="hint">
        Provide an absolute folder path on this machine. DevPilot scans metadata only — it never
        modifies files or reads secrets.
      </p>

      <label>
        Project name
        <input
          value={name}
          onChange={(event) => setName(event.target.value)}
          required
          maxLength={200}
          disabled={disabled || submitting}
          placeholder="My app"
        />
      </label>

      <label>
        Description
        <textarea
          value={description}
          onChange={(event) => setDescription(event.target.value)}
          maxLength={2000}
          rows={3}
          disabled={disabled || submitting}
          placeholder="Optional"
        />
      </label>

      <label>
        Absolute folder path
        <input
          value={rootPath}
          onChange={(event) => setRootPath(event.target.value)}
          required
          disabled={disabled || submitting}
          placeholder="D:\projects\my-app"
          spellCheck={false}
        />
      </label>

      <label>
        Workspace name
        <input
          value={workspaceName}
          onChange={(event) => setWorkspaceName(event.target.value)}
          maxLength={200}
          disabled={disabled || submitting}
          placeholder="default"
        />
      </label>

      {error ? <p className="error">{error}</p> : null}

      <button type="submit" disabled={disabled || submitting}>
        {submitting ? 'Registering…' : 'Register project'}
      </button>
    </form>
  );
}
