/**
 * Shared contracts for single-turn AI chat (Milestone 4).
 */

export const AI_CHAT_MAX_MESSAGE_LENGTH = 8_000;

export type AiProviderName = 'gemini' | 'groq' | 'ollama';

export interface AiChatRequest {
  message: string;
}

export interface AiChatUsage {
  /** Present only when the provider reports prompt/input token usage. */
  inputTokens?: number;
  /** Present only when the provider reports completion/output token usage. */
  outputTokens?: number;
}

export interface AiChatResponse {
  provider: AiProviderName;
  model: string;
  text: string;
  usage: AiChatUsage;
}

export interface AiChatErrorBody {
  error: string;
  code:
    | 'VALIDATION_FAILED'
    | 'PROVIDER_NOT_CONFIGURED'
    | 'PROVIDER_AUTH'
    | 'PROVIDER_RATE_LIMIT'
    | 'PROVIDER_TIMEOUT'
    | 'PROVIDER_ERROR'
    | 'UPSTREAM_UNAVAILABLE';
  message: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function parseAiChatRequest(body: unknown): AiChatRequest {
  if (!isRecord(body)) {
    throw new Error('Request body must be an object');
  }

  if (typeof body.message !== 'string') {
    throw new Error('message is required');
  }

  const message = body.message.trim();
  if (!message) {
    throw new Error('message must not be empty');
  }
  if (message.length > AI_CHAT_MAX_MESSAGE_LENGTH) {
    throw new Error(`message must be at most ${AI_CHAT_MAX_MESSAGE_LENGTH} characters`);
  }

  return { message };
}

export function isAiChatResponse(value: unknown): value is AiChatResponse {
  if (!isRecord(value)) return false;
  if (value.provider !== 'gemini' && value.provider !== 'groq' && value.provider !== 'ollama') {
    return false;
  }
  if (typeof value.model !== 'string' || value.model.trim() === '') return false;
  if (typeof value.text !== 'string') return false;
  if (!isRecord(value.usage)) return false;

  if (
    value.usage.inputTokens !== undefined &&
    (typeof value.usage.inputTokens !== 'number' || !Number.isFinite(value.usage.inputTokens))
  ) {
    return false;
  }
  if (
    value.usage.outputTokens !== undefined &&
    (typeof value.usage.outputTokens !== 'number' || !Number.isFinite(value.usage.outputTokens))
  ) {
    return false;
  }

  return true;
}
