import { useState, type FormEvent } from 'react';
import type { AiChatResponse } from '@devpilot/shared-types';
import { sendChatMessage } from '../api/client';
import {
  beginSend,
  clearConversation,
  completeSend,
  createInitialChatState,
  failSend,
  setDraft,
} from '../chat/chat-state';

export function ChatPanel() {
  const [state, setState] = useState(createInitialChatState);

  async function handleSubmit(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    const message = state.draft.trim();
    if (!message || state.loading) {
      return;
    }

    setState((current) => beginSend(current, message));
    try {
      const response: AiChatResponse = await sendChatMessage(message);
      setState((current) => completeSend(current, response));
    } catch (error: unknown) {
      const errorMessage =
        error instanceof Error ? error.message : 'Failed to generate a response';
      setState((current) => failSend(current, errorMessage));
    }
  }

  return (
    <section className="panel chat-panel">
      <div className="chat-panel__header">
        <h2>Ask DevPilot</h2>
        <button
          type="button"
          className="secondary"
          onClick={() => setState(clearConversation())}
          disabled={state.loading || state.messages.length === 0}
        >
          Clear conversation
        </button>
      </div>
      <p className="hint">
        Single-turn Gemini chat via the API. Conversation history is in-memory only for this
        milestone.
      </p>

      <div className="chat-log" aria-live="polite">
        {state.messages.length === 0 ? (
          <p className="hint">Ask a coding or architecture question to get started.</p>
        ) : (
          state.messages.map((message) => (
            <article
              key={message.id}
              className={`chat-bubble chat-bubble--${message.role}`}
            >
              <p className="chat-bubble__role">{message.role === 'user' ? 'You' : 'DevPilot'}</p>
              <p className="chat-bubble__text">{message.text}</p>
            </article>
          ))
        )}
        {state.loading ? <p className="hint">Generating response…</p> : null}
      </div>

      {state.error ? <p className="error">{state.error}</p> : null}

      <form className="chat-form" onSubmit={(event) => void handleSubmit(event)}>
        <label className="sr-only" htmlFor="chat-message">
          Message
        </label>
        <textarea
          id="chat-message"
          value={state.draft}
          onChange={(event) => setState((current) => setDraft(current, event.target.value))}
          rows={3}
          placeholder="Explain what NestJS is"
          disabled={state.loading}
        />
        <button type="submit" disabled={state.loading || !state.draft.trim()}>
          {state.loading ? 'Sending…' : 'Send'}
        </button>
      </form>
    </section>
  );
}
