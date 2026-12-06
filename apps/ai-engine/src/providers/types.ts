import type { AiChatUsage, AiProviderName } from '@devpilot/shared-types';

export type TextResponseFormat = 'text' | 'json_object';

export interface TextGenerationInput {
  message: string;
  /** Optional system instruction (used by RAG; not treated as user content). */
  systemInstruction?: string;
  /**
   * Hint that the model must return a JSON object.
   * Providers map this to native JSON modes when available; otherwise ignored.
   */
  responseFormat?: TextResponseFormat;
}

export interface TextGenerationResult {
  provider: AiProviderName;
  model: string;
  text: string;
  usage: AiChatUsage;
}

/**
 * Provider-agnostic text generation interface.
 * Gemini, Groq, and Ollama adapters share this contract.
 */
export interface TextGenerationProvider {
  readonly name: AiProviderName;
  generateText(input: TextGenerationInput): Promise<TextGenerationResult>;
}
