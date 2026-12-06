import Groq from 'groq-sdk';
import type { AiChatUsage } from '@devpilot/shared-types';
import { ProviderError, sanitizeProviderLog } from './errors';
import type { TextGenerationInput, TextGenerationProvider, TextGenerationResult } from './types';

export interface GroqChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

/** Narrow client surface used by GroqProvider (easy to mock in tests). */
export interface GroqSdkClient {
  chat: {
    completions: {
      create: (params: {
        model: string;
        messages: GroqChatMessage[];
        temperature?: number;
        response_format?: { type: 'json_object' };
      }) => Promise<{
        choices?: Array<{ message?: { content?: string | null } | null } | null>;
        usage?: {
          prompt_tokens?: number;
          completion_tokens?: number;
        };
      }>;
    };
  };
}

export interface GroqProviderOptions {
  apiKey: string;
  model: string;
  timeoutMs: number;
  /** Optional injectable client for tests. */
  client?: GroqSdkClient;
}

function mapUsage(usage: {
  prompt_tokens?: number;
  completion_tokens?: number;
} | undefined): AiChatUsage {
  const mapped: AiChatUsage = {};
  if (usage?.prompt_tokens !== undefined) {
    mapped.inputTokens = usage.prompt_tokens;
  }
  if (usage?.completion_tokens !== undefined) {
    mapped.outputTokens = usage.completion_tokens;
  }
  return mapped;
}

function classifySdkError(error: unknown): ProviderError {
  if (error instanceof ProviderError) {
    return error;
  }

  const message = error instanceof Error ? error.message : 'Provider request failed';
  const lowered = message.toLowerCase();
  const status =
    error && typeof error === 'object' && 'status' in error
      ? Number((error as { status?: unknown }).status)
      : error && typeof error === 'object' && 'statusCode' in error
        ? Number((error as { statusCode?: unknown }).statusCode)
        : undefined;

  if (
    status === 401 ||
    status === 403 ||
    lowered.includes('api key') ||
    lowered.includes('unauthorized') ||
    lowered.includes('invalid api key') ||
    lowered.includes('authentication')
  ) {
    return new ProviderError('AI provider authentication failed', 'PROVIDER_AUTH', 401);
  }

  if (
    status === 429 ||
    lowered.includes('rate limit') ||
    lowered.includes('too many requests') ||
    lowered.includes('resource_exhausted')
  ) {
    return new ProviderError('AI provider rate limit exceeded', 'PROVIDER_RATE_LIMIT', 429);
  }

  if (
    status === 400 ||
    lowered.includes('model') && (lowered.includes('not found') || lowered.includes('invalid')) ||
    lowered.includes('does not exist')
  ) {
    return new ProviderError('AI provider rejected the request', 'PROVIDER_ERROR', 400);
  }

  if (
    (error instanceof Error && error.name === 'AbortError') ||
    lowered.includes('timeout') ||
    lowered.includes('timed out') ||
    lowered.includes('deadline')
  ) {
    return new ProviderError('AI provider request timed out', 'PROVIDER_TIMEOUT', 504);
  }

  console.error('[ai-engine] groq provider error', sanitizeProviderLog(error));
  return new ProviderError('AI provider failed to generate a response', 'PROVIDER_ERROR', 502);
}

export class GroqProvider implements TextGenerationProvider {
  readonly name = 'groq' as const;
  private readonly model: string;
  private readonly client: GroqSdkClient;

  constructor(options: GroqProviderOptions) {
    if (!options.apiKey.trim()) {
      throw new ProviderError('GROQ_API_KEY is not configured', 'PROVIDER_NOT_CONFIGURED', 503);
    }

    this.model = options.model;
    this.client =
      options.client ??
      new Groq({
        apiKey: options.apiKey,
        timeout: options.timeoutMs,
      });
  }

  async generateText(input: TextGenerationInput): Promise<TextGenerationResult> {
    try {
      const messages: GroqChatMessage[] = [];
      if (input.systemInstruction?.trim()) {
        messages.push({ role: 'system', content: input.systemInstruction.trim() });
      }
      messages.push({ role: 'user', content: input.message });

      const response = await this.client.chat.completions.create({
        model: this.model,
        messages,
        ...(input.responseFormat === 'json_object'
          ? { response_format: { type: 'json_object' as const } }
          : {}),
      });

      const text = response.choices?.[0]?.message?.content?.trim() ?? '';
      if (!text) {
        throw new ProviderError(
          'AI provider returned an empty response',
          'PROVIDER_ERROR',
          502,
        );
      }

      return {
        provider: this.name,
        model: this.model,
        text,
        usage: mapUsage(response.usage),
      };
    } catch (error: unknown) {
      throw classifySdkError(error);
    }
  }
}
