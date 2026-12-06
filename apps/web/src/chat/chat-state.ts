import type { AiChatResponse } from '@devpilot/shared-types';

export interface ChatMessage {
  id: string;
  role: 'user' | 'assistant';
  text: string;
}

export type ChatUiState = {
  messages: ChatMessage[];
  draft: string;
  loading: boolean;
  error: string | null;
};

export function createInitialChatState(): ChatUiState {
  return {
    messages: [],
    draft: '',
    loading: false,
    error: null,
  };
}

export function setDraft(state: ChatUiState, draft: string): ChatUiState {
  return { ...state, draft };
}

export function beginSend(state: ChatUiState, userText: string): ChatUiState {
  const trimmed = userText.trim();
  if (!trimmed || state.loading) {
    return state;
  }

  return {
    messages: [
      ...state.messages,
      { id: `user-${state.messages.length + 1}`, role: 'user', text: trimmed },
    ],
    draft: '',
    loading: true,
    error: null,
  };
}

export function completeSend(state: ChatUiState, response: AiChatResponse): ChatUiState {
  return {
    ...state,
    loading: false,
    error: null,
    messages: [
      ...state.messages,
      {
        id: `assistant-${state.messages.length + 1}`,
        role: 'assistant',
        text: response.text,
      },
    ],
  };
}

export function failSend(state: ChatUiState, errorMessage: string): ChatUiState {
  return {
    ...state,
    loading: false,
    error: errorMessage,
  };
}

export function clearConversation(): ChatUiState {
  return createInitialChatState();
}
