/**
 * Client-side environment configuration.
 *
 * Structure is intentionally Zod-ready for a future shared schema
 * (e.g. `WebEnvSchema.parse(import.meta.env)`).
 */

export interface WebEnv {
  VITE_API_URL: string;
  VITE_AI_ENGINE_URL: string;
}

function requireString(name: string, value: string | undefined, fallback: string): string {
  const resolved = value && value.trim() !== '' ? value : fallback;
  if (resolved.trim() === '') {
    throw new Error(`Missing required environment variable: ${name}`);
  }
  return resolved;
}

export function loadWebEnv(): WebEnv {
  const metaEnv =
    typeof import.meta !== 'undefined' && import.meta.env && typeof import.meta.env === 'object'
      ? (import.meta.env as Record<string, string | undefined>)
      : {};

  return {
    VITE_API_URL: requireString('VITE_API_URL', metaEnv.VITE_API_URL, 'http://localhost:3000'),
    VITE_AI_ENGINE_URL: requireString(
      'VITE_AI_ENGINE_URL',
      metaEnv.VITE_AI_ENGINE_URL,
      'http://localhost:3001',
    ),
  };
}
