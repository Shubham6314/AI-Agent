import { config as loadDotenv } from 'dotenv';
import { resolve } from 'node:path';
import { getDurableCheckpointer } from './agents/checkpointer';
import { loadAiEngineEnv } from './config/env';
import { createAiEngineServer } from './server';

loadDotenv({ path: resolve(__dirname, '../.env') });
// Allow sharing DATABASE_URL with the API when LANGGRAPH_CHECKPOINT_DATABASE_URL is unset.
loadDotenv({ path: resolve(__dirname, '../../api/.env') });

async function main(): Promise<void> {
  const env = loadAiEngineEnv();
  if (env.LANGGRAPH_CHECKPOINT_DATABASE_URL) {
    await getDurableCheckpointer(env);
  } else {
    console.warn(
      '[ai-engine] LANGGRAPH_CHECKPOINT_DATABASE_URL/DATABASE_URL unset — durable resume will fail until configured',
    );
  }

  const server = createAiEngineServer();

  server.listen(env.AI_ENGINE_PORT, env.AI_ENGINE_HOST, () => {
    const textModel =
      env.AI_PROVIDER === 'ollama'
        ? env.OLLAMA_CHAT_MODEL
        : env.AI_PROVIDER === 'groq'
          ? env.GROQ_MODEL
          : env.GEMINI_MODEL;
    const embeddingModel =
      env.EMBEDDING_PROVIDER === 'ollama' ? env.OLLAMA_EMBEDDING_MODEL : env.GEMINI_EMBEDDING_MODEL;
    console.log(
      `[ai-engine] listening on http://${env.AI_ENGINE_HOST}:${env.AI_ENGINE_PORT} ` +
        `(llm=${env.AI_PROVIDER}/${textModel}, embeddings=${env.EMBEDDING_PROVIDER}/${embeddingModel})`,
    );
  });

  const shutdown = (): void => {
    server.close(() => {
      process.exit(0);
    });
  };

  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

main().catch((error: unknown) => {
  const detail = error instanceof Error ? error.message : 'unknown error';
  console.error(`[ai-engine] failed to start: ${detail}`);
  process.exit(1);
});
