import type { EmbeddingProviderName, EmbeddingTaskType } from '@devpilot/shared-types';

export interface EmbedTextsInput {
  texts: string[];
  /**
   * Application-level retrieval hint.
   * Gemini maps this to its taskType API. Ollama does not accept it.
   */
  taskType: EmbeddingTaskType;
}

export interface EmbedTextsOutput {
  provider: EmbeddingProviderName;
  model: string;
  dimensions: number;
  embeddings: number[][];
}

/**
 * Separate from text generation so chat and embeddings can use different backends.
 */
export interface EmbeddingProvider {
  readonly name: EmbeddingProviderName;
  embedTexts(input: EmbedTextsInput): Promise<EmbedTextsOutput>;
}
