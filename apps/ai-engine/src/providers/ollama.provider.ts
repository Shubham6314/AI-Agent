import type { AiChatUsage } from '@devpilot/shared-types';
import { ProviderError } from './errors';
import {
  defaultOllamaFetch,
  normalizeOllamaBaseUrl,
  postOllama,
  type OllamaFetch,
} from './ollama-http';
import type { TextGenerationInput, TextGenerationProvider, TextGenerationResult } from './types';

export interface OllamaProviderOptions {
  baseUrl: string;
  model: string;
  timeoutMs: number;
  /** Optional injectable fetch for tests. */
  fetchImpl?: OllamaFetch;
}

interface OllamaChatPayload {
  message?: { content?: unknown };
  prompt_eval_count?: unknown;
  eval_count?: unknown;
}

function readTokenCount(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

export class OllamaProvider implements TextGenerationProvider {
  readonly name = 'ollama' as const;
  private readonly baseUrl: string;
  private readonly model: string;
  private readonly timeoutMs: number;
  private readonly fetchImpl: OllamaFetch;

  constructor(options: OllamaProviderOptions) {
    if (!options.model.trim()) {
      throw new ProviderError(
        'OLLAMA_CHAT_MODEL is not configured',
        'PROVIDER_NOT_CONFIGURED',
        503,
      );
    }
    this.baseUrl = normalizeOllamaBaseUrl(options.baseUrl);
    this.model = options.model.trim();
    this.timeoutMs = options.timeoutMs;
    this.fetchImpl = options.fetchImpl ?? defaultOllamaFetch;
  }

  async generateText(input: TextGenerationInput): Promise<TextGenerationResult> {
    const messages: Array<{ role: 'system' | 'user'; content: string }> = [];
    if (input.systemInstruction?.trim()) {
      messages.push({ role: 'system', content: input.systemInstruction.trim() });
    }
    messages.push({ role: 'user', content: input.message });

    const payload = (await postOllama({
      fetchImpl: this.fetchImpl,
      baseUrl: this.baseUrl,
      path: '/api/chat',
      body: {
        model: this.model,
        messages,
        stream: false,
        ...(input.responseFormat === 'json_object' ? { format: 'json' } : {}),
      },
      timeoutMs: this.timeoutMs,
      model: this.model,
      failureMessage: 'AI provider failed to generate a response',
    })) as OllamaChatPayload;

    const text = typeof payload.message?.content === 'string' ? payload.message.content.trim() : '';
    if (!text) {
      throw new ProviderError('AI provider returned an empty response', 'PROVIDER_ERROR', 502);
    }

    const usage: AiChatUsage = {};
    const inputTokens = readTokenCount(payload.prompt_eval_count);
    const outputTokens = readTokenCount(payload.eval_count);
    if (inputTokens !== undefined) usage.inputTokens = inputTokens;
    if (outputTokens !== undefined) usage.outputTokens = outputTokens;

    return {
      provider: this.name,
      model: this.model,
      text,
      usage,
    };
  }
}
