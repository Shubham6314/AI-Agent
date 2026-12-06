import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { AiEngineEnv } from '../config/env';
import { ProviderError } from './errors';
import { createEmbeddingProvider, createTextGenerationProvider } from './create-provider';
import { GeminiEmbeddingProvider } from './gemini-embedding.provider';
import { GeminiProvider } from './gemini.provider';
import { GroqProvider } from './groq.provider';
import { OllamaEmbeddingProvider } from './ollama-embedding.provider';
import { OllamaProvider } from './ollama.provider';

function baseEnv(overrides: Partial<AiEngineEnv> = {}): AiEngineEnv {
  return {
    NODE_ENV: 'test',
    AI_ENGINE_PORT: 3001,
    AI_ENGINE_HOST: '127.0.0.1',
    AI_PROVIDER: 'gemini',
    EMBEDDING_PROVIDER: 'gemini',
    EMBEDDING_DIMENSIONS: 768,
    GEMINI_API_KEY: 'gemini-key',
    GEMINI_MODEL: 'gemini-test',
    GEMINI_TIMEOUT_MS: 1000,
    GEMINI_EMBEDDING_MODEL: 'gemini-embedding-001',
    GEMINI_EMBEDDING_DIMENSIONS: 768,
    GEMINI_EMBED_MAX_RETRIES: 1,
    GEMINI_EMBED_BASE_DELAY_MS: 1,
    GEMINI_EMBED_MAX_DELAY_MS: 1,
    GROQ_API_KEY: '',
    GROQ_MODEL: 'llama-3.3-70b-versatile',
    GROQ_TIMEOUT_MS: 1000,
    OLLAMA_BASE_URL: 'http://127.0.0.1:11434',
    OLLAMA_CHAT_MODEL: 'qwen2.5-coder:1.5b',
    OLLAMA_EMBEDDING_MODEL: 'embeddinggemma-2:latest',
    OLLAMA_TIMEOUT_MS: 1000,
    NEST_API_BASE_URL: 'http://127.0.0.1:3000',
    AGENT_MAX_REVIEW_REVISIONS: 2,
    AGENT_MAX_PROPOSED_FILES_PER_RUN: 5,
    LANGGRAPH_CHECKPOINT_DATABASE_URL: '',
    ...overrides,
  };
}

describe('createTextGenerationProvider', () => {
  it('creates Gemini when AI_PROVIDER is gemini', () => {
    const provider = createTextGenerationProvider(baseEnv({ AI_PROVIDER: 'gemini' }));
    assert.ok(provider instanceof GeminiProvider);
    assert.equal(provider.name, 'gemini');
  });

  it('creates Groq when AI_PROVIDER is groq and key is set', () => {
    const provider = createTextGenerationProvider(
      baseEnv({ AI_PROVIDER: 'groq', GROQ_API_KEY: 'groq-key' }),
    );
    assert.ok(provider instanceof GroqProvider);
    assert.equal(provider.name, 'groq');
  });

  it('falls back to Gemini when groq is preferred but GROQ_API_KEY is missing', () => {
    const provider = createTextGenerationProvider(
      baseEnv({ AI_PROVIDER: 'groq', GROQ_API_KEY: '', GEMINI_API_KEY: 'gemini-key' }),
    );
    assert.ok(provider instanceof GeminiProvider);
    assert.equal(provider.name, 'gemini');
  });

  it('creates Ollama when selected even if cloud keys are present', () => {
    const provider = createTextGenerationProvider(
      baseEnv({
        AI_PROVIDER: 'ollama',
        GEMINI_API_KEY: 'gemini-key',
        GROQ_API_KEY: 'groq-key',
      }),
    );
    assert.ok(provider instanceof OllamaProvider);
    assert.equal(provider.name, 'ollama');
  });

  it('does not fall back to Gemini when Ollama is selected but not configured', () => {
    assert.throws(
      () =>
        createTextGenerationProvider(
          baseEnv({
            AI_PROVIDER: 'ollama',
            OLLAMA_BASE_URL: '',
            GEMINI_API_KEY: 'gemini-key',
            GROQ_API_KEY: 'groq-key',
          }),
        ),
      (error: unknown) => {
        assert.ok(error instanceof ProviderError);
        assert.equal(error.code, 'PROVIDER_NOT_CONFIGURED');
        assert.match(error.message, /OLLAMA_BASE_URL/);
        return true;
      },
    );
  });

  it('selects embedding providers independently of the text provider', () => {
    const ollamaEmbeddings = createEmbeddingProvider(
      baseEnv({
        AI_PROVIDER: 'gemini',
        EMBEDDING_PROVIDER: 'ollama',
        GEMINI_API_KEY: '',
      }),
    );
    assert.ok(ollamaEmbeddings instanceof OllamaEmbeddingProvider);
    assert.equal(ollamaEmbeddings.name, 'ollama');

    const geminiEmbeddings = createEmbeddingProvider(
      baseEnv({
        AI_PROVIDER: 'ollama',
        EMBEDDING_PROVIDER: 'gemini',
        GEMINI_API_KEY: 'gemini-key',
      }),
    );
    assert.ok(geminiEmbeddings instanceof GeminiEmbeddingProvider);
    assert.equal(geminiEmbeddings.name, 'gemini');
  });

  it('errors when Gemini is required but not configured', () => {
    assert.throws(
      () => createTextGenerationProvider(baseEnv({ AI_PROVIDER: 'gemini', GEMINI_API_KEY: '' })),
      (error: unknown) => {
        assert.ok(error instanceof ProviderError);
        assert.equal(error.code, 'PROVIDER_NOT_CONFIGURED');
        return true;
      },
    );
  });
});
