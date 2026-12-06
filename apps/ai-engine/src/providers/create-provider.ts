import type { AiEngineEnv } from '../config/env';
import { ProviderError } from './errors';
import { GeminiEmbeddingProvider } from './gemini-embedding.provider';
import { GeminiProvider } from './gemini.provider';
import { GroqProvider } from './groq.provider';
import { OllamaEmbeddingProvider } from './ollama-embedding.provider';
import { OllamaProvider } from './ollama.provider';
import type { EmbeddingProvider } from './embedding-types';
import type { TextGenerationProvider } from './types';

function createGeminiProvider(env: AiEngineEnv): TextGenerationProvider {
  if (!env.GEMINI_API_KEY) {
    throw new ProviderError('GEMINI_API_KEY is not configured', 'PROVIDER_NOT_CONFIGURED', 503);
  }
  return new GeminiProvider({
    apiKey: env.GEMINI_API_KEY,
    model: env.GEMINI_MODEL,
    timeoutMs: env.GEMINI_TIMEOUT_MS,
  });
}

function createGroqProvider(env: AiEngineEnv): TextGenerationProvider {
  if (!env.GROQ_API_KEY) {
    throw new ProviderError('GROQ_API_KEY is not configured', 'PROVIDER_NOT_CONFIGURED', 503);
  }
  return new GroqProvider({
    apiKey: env.GROQ_API_KEY,
    model: env.GROQ_MODEL,
    timeoutMs: env.GROQ_TIMEOUT_MS,
  });
}

function createOllamaTextProvider(env: AiEngineEnv): TextGenerationProvider {
  return new OllamaProvider({
    baseUrl: env.OLLAMA_BASE_URL,
    model: env.OLLAMA_CHAT_MODEL,
    timeoutMs: env.OLLAMA_TIMEOUT_MS,
  });
}

/**
 * Factory for the configured text-generation provider.
 * Chat, RAG, and LangGraph agents all use this provider. There is no Ollama-specific agent.
 *
 * Selection:
 * - `ollama` always uses Ollama. A missing daemon or model is an error, not a cloud fallback.
 * - `groq` uses Groq when GROQ_API_KEY is set, otherwise Gemini.
 * - `gemini` uses Gemini.
 */
export function createTextGenerationProvider(env: AiEngineEnv): TextGenerationProvider {
  const preferred = env.AI_PROVIDER;

  if (preferred === 'ollama') {
    return createOllamaTextProvider(env);
  }

  if (preferred === 'groq') {
    if (env.GROQ_API_KEY) {
      return createGroqProvider(env);
    }
    return createGeminiProvider(env);
  }

  if (preferred === 'gemini') {
    return createGeminiProvider(env);
  }

  throw new ProviderError(
    `Unsupported AI_PROVIDER "${preferred as string}". Supported: gemini, groq, ollama`,
    'PROVIDER_NOT_CONFIGURED',
    503,
  );
}

/**
 * Factory for the configured embedding provider.
 * Document and query embeddings both go through this provider, so they share one model.
 */
export function createEmbeddingProvider(env: AiEngineEnv): EmbeddingProvider {
  if (env.EMBEDDING_PROVIDER === 'ollama') {
    return new OllamaEmbeddingProvider({
      baseUrl: env.OLLAMA_BASE_URL,
      model: env.OLLAMA_EMBEDDING_MODEL,
      dimensions: env.EMBEDDING_DIMENSIONS,
      timeoutMs: env.OLLAMA_TIMEOUT_MS,
    });
  }

  if (env.EMBEDDING_PROVIDER === 'gemini') {
    if (!env.GEMINI_API_KEY) {
      throw new ProviderError('GEMINI_API_KEY is not configured', 'PROVIDER_NOT_CONFIGURED', 503);
    }
    return new GeminiEmbeddingProvider({
      apiKey: env.GEMINI_API_KEY,
      model: env.GEMINI_EMBEDDING_MODEL,
      dimensions: env.GEMINI_EMBEDDING_DIMENSIONS,
      timeoutMs: env.GEMINI_TIMEOUT_MS,
      maxRetries: env.GEMINI_EMBED_MAX_RETRIES,
      baseDelayMs: env.GEMINI_EMBED_BASE_DELAY_MS,
      maxDelayMs: env.GEMINI_EMBED_MAX_DELAY_MS,
    });
  }

  throw new ProviderError(
    `Unsupported EMBEDDING_PROVIDER "${env.EMBEDDING_PROVIDER as string}". Supported: gemini, ollama`,
    'PROVIDER_NOT_CONFIGURED',
    503,
  );
}
