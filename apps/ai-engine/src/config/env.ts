/**
 * Environment configuration for the AI engine.
 *
 * Structure is intentionally Zod-ready:
 * replace `loadAiEngineEnv` with `EnvSchema.parse(process.env)` when Zod is added.
 */

import {
  AGENT_MAX_PROPOSED_FILES_PER_RUN,
  AGENT_MAX_PROPOSED_FILES_PER_RUN_CAP,
} from '@devpilot/shared-types';

export type NodeEnvironment = 'development' | 'production' | 'test';

/** Text-generation provider (chat, agents, and RAG). Independent of embeddings. */
export type AiProviderSetting = 'gemini' | 'groq' | 'ollama';

/** Embedding provider. Independent of the text-generation provider. */
export type EmbeddingProviderSetting = 'gemini' | 'ollama';

export interface AiEngineEnv {
  NODE_ENV: NodeEnvironment;
  AI_ENGINE_PORT: number;
  AI_ENGINE_HOST: string;
  /**
   * Preferred text LLM. Resolved from LLM_PROVIDER, then AI_PROVIDER.
   * Groq falls back to Gemini when GROQ_API_KEY is empty.
   * Ollama never falls back to a cloud provider.
   */
  AI_PROVIDER: AiProviderSetting;
  /** Embedding backend. Defaults to Gemini so existing setups keep working. */
  EMBEDDING_PROVIDER: EmbeddingProviderSetting;
  /**
   * Expected vector size for the selected embedding backend.
   * Ollama uses this value. It does not replace GEMINI_EMBEDDING_DIMENSIONS.
   */
  EMBEDDING_DIMENSIONS: number;
  /** Required for Gemini chat or Gemini embeddings when that provider is selected. */
  GEMINI_API_KEY: string;
  GEMINI_MODEL: string;
  GEMINI_TIMEOUT_MS: number;
  GEMINI_EMBEDDING_MODEL: string;
  GEMINI_EMBEDDING_DIMENSIONS: number;
  GEMINI_EMBED_MAX_RETRIES: number;
  GEMINI_EMBED_BASE_DELAY_MS: number;
  GEMINI_EMBED_MAX_DELAY_MS: number;
  GROQ_API_KEY: string;
  GROQ_MODEL: string;
  GROQ_TIMEOUT_MS: number;
  /** Local Ollama daemon. No API key. */
  OLLAMA_BASE_URL: string;
  OLLAMA_CHAT_MODEL: string;
  OLLAMA_EMBEDDING_MODEL: string;
  OLLAMA_TIMEOUT_MS: number;
  /**
   * NestJS API base URL used by agent workflows for semantic search.
   * Business data (AgentRun/FileChange/Approval) stays in Nest/Prisma —
   * do not query those tables from the AI engine.
   */
  NEST_API_BASE_URL: string;
  AGENT_MAX_REVIEW_REVISIONS: number;
  /**
   * Maximum proposed files allowed per agent run.
   * Proposal-generation (later milestone) must reject oversized batches —
   * do not silently truncate.
   */
  AGENT_MAX_PROPOSED_FILES_PER_RUN: number;
  /**
   * Postgres connection used ONLY by LangGraph PostgresSaver
   * (schema `langgraph` checkpoint tables). Not used for Prisma/business data.
   * Falls back to DATABASE_URL when unset.
   */
  LANGGRAPH_CHECKPOINT_DATABASE_URL: string;
}

function requireString(name: string, value: string | undefined, fallback?: string): string {
  const resolved = value ?? fallback;
  if (resolved === undefined || resolved.trim() === '') {
    throw new Error(`Missing required environment variable: ${name}`);
  }
  return resolved;
}

function parsePort(name: string, value: string | undefined, fallback: number): number {
  const raw = value ?? String(fallback);
  const port = Number.parseInt(raw, 10);
  if (Number.isNaN(port) || port < 1 || port > 65535) {
    throw new Error(`Invalid port for ${name}: ${raw}`);
  }
  return port;
}

function parsePositiveInt(name: string, value: string | undefined, fallback: number): number {
  const raw = value ?? String(fallback);
  const parsed = Number.parseInt(raw, 10);
  if (Number.isNaN(parsed) || parsed < 1) {
    throw new Error(`Invalid value for ${name}: ${raw}`);
  }
  return parsed;
}

function parseBoundedPositiveInt(
  name: string,
  value: string | undefined,
  fallback: number,
  max: number,
): number {
  const raw = value ?? String(fallback);
  const parsed = parsePositiveInt(name, value, fallback);
  if (parsed > max) {
    throw new Error(`Invalid value for ${name}: ${raw} (must be <= ${max})`);
  }
  return parsed;
}

function parseNodeEnv(value: string | undefined): NodeEnvironment {
  const env = value ?? 'development';
  if (env === 'development' || env === 'production' || env === 'test') {
    return env;
  }
  throw new Error(`Invalid NODE_ENV: ${env}`);
}

/**
 * Prefer LLM_PROVIDER (new), then AI_PROVIDER (legacy), default gemini.
 */
export function parseTextProvider(source: NodeJS.ProcessEnv): AiProviderSetting {
  const raw = (source.LLM_PROVIDER ?? source.AI_PROVIDER ?? 'gemini').trim().toLowerCase();
  if (raw === 'gemini' || raw === 'groq' || raw === 'ollama') {
    return raw;
  }
  throw new Error(`Invalid LLM_PROVIDER/AI_PROVIDER: ${raw}. Supported: gemini, groq, ollama`);
}

/** Embedding backend. Independent of LLM_PROVIDER. Default gemini. */
export function parseEmbeddingProvider(source: NodeJS.ProcessEnv): EmbeddingProviderSetting {
  const raw = (source.EMBEDDING_PROVIDER ?? 'gemini').trim().toLowerCase();
  if (raw === 'gemini' || raw === 'ollama') {
    return raw;
  }
  throw new Error(`Invalid EMBEDDING_PROVIDER: ${raw}. Supported: gemini, ollama`);
}

function readOverride(value: string | undefined, fallback: string): string {
  if (value === undefined) return fallback;
  return value.trim();
}

/**
 * Fail closed when Ollama is selected but its settings are missing or unsafe.
 * Does not contact Ollama and does not switch the selection to Gemini or Groq.
 */
export function assertSelectedProvidersConfigured(env: AiEngineEnv): void {
  const usesOllama = env.AI_PROVIDER === 'ollama' || env.EMBEDDING_PROVIDER === 'ollama';
  if (!usesOllama) return;

  if (!env.OLLAMA_BASE_URL) {
    throw new Error(
      'OLLAMA_BASE_URL is required when LLM_PROVIDER or EMBEDDING_PROVIDER is ollama',
    );
  }

  let url: URL;
  try {
    url = new URL(env.OLLAMA_BASE_URL);
  } catch {
    throw new Error('Invalid OLLAMA_BASE_URL');
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error('OLLAMA_BASE_URL must use http or https');
  }
  if (url.username || url.password) {
    throw new Error('OLLAMA_BASE_URL must not include credentials');
  }

  if (env.AI_PROVIDER === 'ollama' && !env.OLLAMA_CHAT_MODEL) {
    throw new Error('OLLAMA_CHAT_MODEL is required when LLM_PROVIDER=ollama');
  }
  if (env.EMBEDDING_PROVIDER === 'ollama' && !env.OLLAMA_EMBEDDING_MODEL) {
    throw new Error('OLLAMA_EMBEDDING_MODEL is required when EMBEDDING_PROVIDER=ollama');
  }
}

export function loadAiEngineEnv(source: NodeJS.ProcessEnv = process.env): AiEngineEnv {
  const env: AiEngineEnv = {
    NODE_ENV: parseNodeEnv(source.NODE_ENV),
    AI_ENGINE_PORT: parsePort('AI_ENGINE_PORT', source.AI_ENGINE_PORT, 3001),
    AI_ENGINE_HOST: requireString('AI_ENGINE_HOST', source.AI_ENGINE_HOST, '0.0.0.0'),
    AI_PROVIDER: parseTextProvider(source),
    EMBEDDING_PROVIDER: parseEmbeddingProvider(source),
    EMBEDDING_DIMENSIONS: parsePositiveInt(
      'EMBEDDING_DIMENSIONS',
      source.EMBEDDING_DIMENSIONS ?? source.GEMINI_EMBEDDING_DIMENSIONS,
      768,
    ),
    GEMINI_API_KEY: (source.GEMINI_API_KEY ?? '').trim(),
    GEMINI_MODEL: requireString('GEMINI_MODEL', source.GEMINI_MODEL, 'gemini-3.8-flash'),
    GEMINI_TIMEOUT_MS: parsePositiveInt('GEMINI_TIMEOUT_MS', source.GEMINI_TIMEOUT_MS, 30_000),
    GEMINI_EMBEDDING_MODEL: requireString(
      'GEMINI_EMBEDDING_MODEL',
      source.GEMINI_EMBEDDING_MODEL,
      'gemini-embedding-001',
    ),
    GEMINI_EMBEDDING_DIMENSIONS: parsePositiveInt(
      'GEMINI_EMBEDDING_DIMENSIONS',
      source.GEMINI_EMBEDDING_DIMENSIONS,
      768,
    ),
    GEMINI_EMBED_MAX_RETRIES: parsePositiveInt(
      'GEMINI_EMBED_MAX_RETRIES',
      source.GEMINI_EMBED_MAX_RETRIES,
      4,
    ),
    GEMINI_EMBED_BASE_DELAY_MS: parsePositiveInt(
      'GEMINI_EMBED_BASE_DELAY_MS',
      source.GEMINI_EMBED_BASE_DELAY_MS,
      500,
    ),
    GEMINI_EMBED_MAX_DELAY_MS: parsePositiveInt(
      'GEMINI_EMBED_MAX_DELAY_MS',
      source.GEMINI_EMBED_MAX_DELAY_MS,
      20_000,
    ),
    GROQ_API_KEY: (source.GROQ_API_KEY ?? '').trim(),
    GROQ_MODEL: requireString('GROQ_MODEL', source.GROQ_MODEL, 'llama-3.3-70b-versatile'),
    GROQ_TIMEOUT_MS: parsePositiveInt('GROQ_TIMEOUT_MS', source.GROQ_TIMEOUT_MS, 30_000),
    NEST_API_BASE_URL: requireString(
      'NEST_API_BASE_URL',
      source.NEST_API_BASE_URL,
      'http://127.0.0.1:3000',
    ).replace(/\/$/, ''),
    AGENT_MAX_REVIEW_REVISIONS: parsePositiveInt(
      'AGENT_MAX_REVIEW_REVISIONS',
      source.AGENT_MAX_REVIEW_REVISIONS,
      2,
    ),
    AGENT_MAX_PROPOSED_FILES_PER_RUN: parseBoundedPositiveInt(
      'AGENT_MAX_PROPOSED_FILES_PER_RUN',
      source.AGENT_MAX_PROPOSED_FILES_PER_RUN,
      AGENT_MAX_PROPOSED_FILES_PER_RUN,
      AGENT_MAX_PROPOSED_FILES_PER_RUN_CAP,
    ),
    LANGGRAPH_CHECKPOINT_DATABASE_URL: (
      source.LANGGRAPH_CHECKPOINT_DATABASE_URL ??
      source.DATABASE_URL ??
      ''
    ).trim(),
    OLLAMA_BASE_URL: readOverride(source.OLLAMA_BASE_URL, 'http://localhost:11434').replace(
      /\/$/,
      '',
    ),
    OLLAMA_CHAT_MODEL: readOverride(source.OLLAMA_CHAT_MODEL, 'qwen2.5-coder:1.5b'),
    OLLAMA_EMBEDDING_MODEL: readOverride(source.OLLAMA_EMBEDDING_MODEL, 'embeddinggemma-2:latest'),
    OLLAMA_TIMEOUT_MS: parsePositiveInt('OLLAMA_TIMEOUT_MS', source.OLLAMA_TIMEOUT_MS, 120_000),
  };
  assertSelectedProvidersConfigured(env);
  return env;
}
