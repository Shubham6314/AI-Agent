import { GoogleGenAI } from '@google/genai';
import type { AiChatUsage } from '@devpilot/shared-types';
import { ProviderError, sanitizeProviderLog } from './errors';
import type { TextGenerationInput, TextGenerationProvider, TextGenerationResult } from './types';

/** Narrow client surface used by GeminiProvider (easy to mock in tests). */
export interface GeminiSdkClient {
  models: {
    generateContent: (params: {
      model: string;
      contents: string;
      config?: {
        systemInstruction?: string;
        responseMimeType?: string;
        httpOptions?: { timeout?: number };
      };
    }) => Promise<{
      text?: string | null;
      usageMetadata?: {
        promptTokenCount?: number;
        candidatesTokenCount?: number;
      };
    }>;
  };
}

export interface GeminiProviderOptions {
  apiKey: string;
  model: string;
  timeoutMs: number;
  /** Optional injectable client for tests. */
  client?: GeminiSdkClient;
}

function mapUsage(metadata: {
  promptTokenCount?: number;
  candidatesTokenCount?: number;
} | undefined): AiChatUsage {
  const usage: AiChatUsage = {};
  if (metadata?.promptTokenCount !== undefined) {
    usage.inputTokens = metadata.promptTokenCount;
  }
  if (metadata?.candidatesTokenCount !== undefined) {
    usage.outputTokens = metadata.candidatesTokenCount;
  }
  return usage;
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
      : undefined;

  if (
    status === 401 ||
    status === 403 ||
    lowered.includes('api key') ||
    lowered.includes('unauthorized') ||
    lowered.includes('permission') ||
    lowered.includes('invalid_argument') && lowered.includes('key')
  ) {
    return new ProviderError('AI provider authentication failed', 'PROVIDER_AUTH', 401);
  }

  if (status === 429 || lowered.includes('resource_exhausted') || lowered.includes('rate')) {
    return new ProviderError('AI provider rate limit exceeded', 'PROVIDER_RATE_LIMIT', 429);
  }

  if (
    (error instanceof Error && error.name === 'AbortError') ||
    lowered.includes('timeout') ||
    lowered.includes('timed out') ||
    lowered.includes('deadline')
  ) {
    return new ProviderError('AI provider request timed out', 'PROVIDER_TIMEOUT', 504);
  }

  console.error('[ai-engine] gemini provider error', sanitizeProviderLog(error));
  return new ProviderError('AI provider failed to generate a response', 'PROVIDER_ERROR', 502);
}

export class GeminiProvider implements TextGenerationProvider {
  readonly name = 'gemini' as const;
  private readonly model: string;
  private readonly timeoutMs: number;
  private readonly client: GeminiSdkClient;

  constructor(options: GeminiProviderOptions) {
    if (!options.apiKey.trim()) {
      throw new ProviderError(
        'GEMINI_API_KEY is not configured',
        'PROVIDER_NOT_CONFIGURED',
        503,
      );
    }

    this.model = options.model;
    this.timeoutMs = options.timeoutMs;
    this.client =
      options.client ??
      new GoogleGenAI({
        apiKey: options.apiKey,
        httpOptions: { timeout: options.timeoutMs },
      });
  }

  async generateText(input: TextGenerationInput): Promise<TextGenerationResult> {
    try {
      const response = await this.client.models.generateContent({
        model: this.model,
        contents: input.message,
        config: {
          ...(input.systemInstruction
            ? { systemInstruction: input.systemInstruction }
            : {}),
          ...(input.responseFormat === 'json_object'
            ? { responseMimeType: 'application/json' }
            : {}),
          httpOptions: { timeout: this.timeoutMs },
        },
      });

      const text = typeof response.text === 'string' ? response.text.trim() : '';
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
        usage: mapUsage(response.usageMetadata),
      };
    } catch (error: unknown) {
      throw classifySdkError(error);
    }
  }
}
