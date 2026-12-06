/**
 * Environment configuration for the API.
 *
 * Structure is intentionally Zod-ready:
 * replace `loadApiEnv` with `EnvSchema.parse(process.env)` when Zod is added.
 */

export type NodeEnvironment = 'development' | 'production' | 'test';

export interface ApiEnv {
  NODE_ENV: NodeEnvironment;
  API_PORT: number;
  API_HOST: string;
  CORS_ORIGIN: string;
  AI_ENGINE_URL: string;
  AI_ENGINE_TIMEOUT_MS: number;
  AI_ENGINE_INDEX_TIMEOUT_MS: number;
  /**
   * Active embedding model id. Must match the AI engine model
   * (`GEMINI_EMBEDDING_MODEL` or `OLLAMA_EMBEDDING_MODEL`).
   * Equal dimensions are not enough; a different id re-embeds chunks in place.
   */
  EMBEDDING_MODEL: string;
  EMBEDDING_DIMENSIONS: number;
  /** Max texts per /internal/embeddings call. */
  INDEX_EMBED_BATCH_SIZE: number;
  /** Delay between embedding batches to reduce Gemini rate limits. */
  INDEX_EMBED_BATCH_DELAY_MS: number;
  /**
   * Public base URL of this Nest API, passed to the AI engine so agent workflows
   * can call semantic search without touching PostgreSQL.
   */
  PUBLIC_API_BASE_URL: string;
  DATABASE_URL: string;
  /**
   * Shared secret for operator incomplete-batch recovery (Milestone 7.1.3C4B).
   * Empty/unset disables the endpoint (all recovery calls are unauthorized).
   * There is no role/permission model in this API yet — this is the minimal gate.
   */
  OPERATOR_RECOVERY_TOKEN: string;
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

function parseNonNegativeInt(name: string, value: string | undefined, fallback: number): number {
  const raw = value ?? String(fallback);
  const parsed = Number.parseInt(raw, 10);
  if (Number.isNaN(parsed) || parsed < 0) {
    throw new Error(`Invalid value for ${name}: ${raw}`);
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

export function loadApiEnv(source: NodeJS.ProcessEnv = process.env): ApiEnv {
  return {
    NODE_ENV: parseNodeEnv(source.NODE_ENV),
    API_PORT: parsePort('API_PORT', source.API_PORT, 3000),
    API_HOST: requireString('API_HOST', source.API_HOST, '0.0.0.0'),
    CORS_ORIGIN: requireString('CORS_ORIGIN', source.CORS_ORIGIN, 'http://localhost:5173'),
    AI_ENGINE_URL: requireString('AI_ENGINE_URL', source.AI_ENGINE_URL, 'http://localhost:3001'),
    AI_ENGINE_TIMEOUT_MS: parsePositiveInt(
      'AI_ENGINE_TIMEOUT_MS',
      source.AI_ENGINE_TIMEOUT_MS,
      30_000,
    ),
    AI_ENGINE_INDEX_TIMEOUT_MS: parsePositiveInt(
      'AI_ENGINE_INDEX_TIMEOUT_MS',
      source.AI_ENGINE_INDEX_TIMEOUT_MS,
      120_000,
    ),
    EMBEDDING_MODEL: requireString(
      'EMBEDDING_MODEL',
      source.EMBEDDING_MODEL,
      'gemini-embedding-001',
    ),
    EMBEDDING_DIMENSIONS: parsePositiveInt(
      'EMBEDDING_DIMENSIONS',
      source.EMBEDDING_DIMENSIONS,
      768,
    ),
    INDEX_EMBED_BATCH_SIZE: parsePositiveInt(
      'INDEX_EMBED_BATCH_SIZE',
      source.INDEX_EMBED_BATCH_SIZE,
      8,
    ),
    INDEX_EMBED_BATCH_DELAY_MS: parseNonNegativeInt(
      'INDEX_EMBED_BATCH_DELAY_MS',
      source.INDEX_EMBED_BATCH_DELAY_MS,
      400,
    ),
    PUBLIC_API_BASE_URL: requireString(
      'PUBLIC_API_BASE_URL',
      source.PUBLIC_API_BASE_URL,
      'http://127.0.0.1:3000',
    ).replace(/\/$/, ''),
    DATABASE_URL: requireString('DATABASE_URL', source.DATABASE_URL),
    // Optional: blank means recovery stays locked closed (no open endpoint).
    OPERATOR_RECOVERY_TOKEN: (source.OPERATOR_RECOVERY_TOKEN ?? '').trim(),
  };
}
