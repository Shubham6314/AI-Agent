import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  AGENT_MAX_PROPOSED_FILES_PER_RUN,
  AGENT_MAX_PROPOSED_FILES_PER_RUN_CAP,
} from '@devpilot/shared-types';
import { loadAiEngineEnv, parseEmbeddingProvider, parseTextProvider } from './env';

describe('ai-engine env provider selection', () => {
  it('prefers LLM_PROVIDER over AI_PROVIDER', () => {
    assert.equal(parseTextProvider({ LLM_PROVIDER: 'groq', AI_PROVIDER: 'gemini' }), 'groq');
  });

  it('defaults to gemini', () => {
    assert.equal(parseTextProvider({}), 'gemini');
  });

  it('accepts ollama as a text provider', () => {
    assert.equal(parseTextProvider({ LLM_PROVIDER: 'ollama' }), 'ollama');
  });

  it('defaults embeddings to gemini and allows ollama independently', () => {
    assert.equal(parseEmbeddingProvider({}), 'gemini');
    assert.equal(parseEmbeddingProvider({ EMBEDDING_PROVIDER: 'ollama' }), 'ollama');
  });

  it('loads Ollama without a Gemini key and does not switch providers', () => {
    const env = loadAiEngineEnv({
      LLM_PROVIDER: 'ollama',
      EMBEDDING_PROVIDER: 'ollama',
      GEMINI_API_KEY: '',
      GROQ_API_KEY: 'unused-groq-key',
      OLLAMA_BASE_URL: 'http://localhost:11434/',
      OLLAMA_CHAT_MODEL: 'qwen2.5-coder:1.5b',
      OLLAMA_EMBEDDING_MODEL: 'embeddinggemma-2:latest',
      EMBEDDING_DIMENSIONS: '768',
    });
    assert.equal(env.AI_PROVIDER, 'ollama');
    assert.equal(env.EMBEDDING_PROVIDER, 'ollama');
    assert.equal(env.OLLAMA_BASE_URL, 'http://localhost:11434');
    assert.equal(env.OLLAMA_CHAT_MODEL, 'qwen2.5-coder:1.5b');
    assert.equal(env.OLLAMA_EMBEDDING_MODEL, 'embeddinggemma-2:latest');
    assert.equal(env.EMBEDDING_DIMENSIONS, 768);
    assert.equal(env.GEMINI_API_KEY, '');
  });

  it('rejects an empty Ollama URL instead of falling back', () => {
    assert.throws(
      () =>
        loadAiEngineEnv({
          LLM_PROVIDER: 'ollama',
          OLLAMA_BASE_URL: '  ',
          GEMINI_API_KEY: 'should-not-be-used',
        }),
      (error: unknown) => {
        assert.ok(error instanceof Error);
        assert.match(error.message, /OLLAMA_BASE_URL/);
        assert.doesNotMatch(error.message, /should-not-be-used/);
        return true;
      },
    );
  });

  it('rejects unknown embedding providers', () => {
    assert.throws(
      () => loadAiEngineEnv({ EMBEDDING_PROVIDER: 'openai' }),
      (error: unknown) => {
        assert.ok(error instanceof Error);
        assert.match(error.message, /EMBEDDING_PROVIDER/);
        return true;
      },
    );
  });

  it('loads Groq settings without requiring a key at boot', () => {
    const env = loadAiEngineEnv({
      LLM_PROVIDER: 'groq',
      GROQ_API_KEY: '',
      GROQ_MODEL: 'llama-3.3-70b-versatile',
      GEMINI_API_KEY: '',
      NEST_API_BASE_URL: 'http://127.0.0.1:3000',
    });
    assert.equal(env.AI_PROVIDER, 'groq');
    assert.equal(env.GROQ_MODEL, 'llama-3.3-70b-versatile');
    assert.equal(env.GROQ_API_KEY, '');
    assert.equal(env.NEST_API_BASE_URL, 'http://127.0.0.1:3000');
  });
});

describe('AGENT_MAX_PROPOSED_FILES_PER_RUN', () => {
  it('defaults to 5', () => {
    const env = loadAiEngineEnv({
      GEMINI_API_KEY: '',
      NEST_API_BASE_URL: 'http://127.0.0.1:3000',
    });
    assert.equal(env.AGENT_MAX_PROPOSED_FILES_PER_RUN, AGENT_MAX_PROPOSED_FILES_PER_RUN);
    assert.equal(env.AGENT_MAX_PROPOSED_FILES_PER_RUN, 5);
  });

  it('accepts a configured positive integer within the safe upper bound', () => {
    const env = loadAiEngineEnv({
      GEMINI_API_KEY: '',
      AGENT_MAX_PROPOSED_FILES_PER_RUN: String(AGENT_MAX_PROPOSED_FILES_PER_RUN_CAP),
    });
    assert.equal(env.AGENT_MAX_PROPOSED_FILES_PER_RUN, AGENT_MAX_PROPOSED_FILES_PER_RUN_CAP);
  });

  it('rejects non-positive and oversized values', () => {
    assert.throws(
      () =>
        loadAiEngineEnv({
          GEMINI_API_KEY: '',
          AGENT_MAX_PROPOSED_FILES_PER_RUN: '0',
        }),
      /AGENT_MAX_PROPOSED_FILES_PER_RUN/,
    );
    assert.throws(
      () =>
        loadAiEngineEnv({
          GEMINI_API_KEY: '',
          AGENT_MAX_PROPOSED_FILES_PER_RUN: '-1',
        }),
      /AGENT_MAX_PROPOSED_FILES_PER_RUN/,
    );
    assert.throws(
      () =>
        loadAiEngineEnv({
          GEMINI_API_KEY: '',
          AGENT_MAX_PROPOSED_FILES_PER_RUN: String(AGENT_MAX_PROPOSED_FILES_PER_RUN_CAP + 1),
        }),
      /must be <=/,
    );
  });
});
