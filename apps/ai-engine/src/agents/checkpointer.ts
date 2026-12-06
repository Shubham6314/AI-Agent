import { MemorySaver, type BaseCheckpointSaver } from '@langchain/langgraph';
import { PostgresSaver } from '@langchain/langgraph-checkpoint-postgres';
import type { AiEngineEnv } from '../config/env';

/**
 * AgentRun.executionId ↔ LangGraph checkpoint thread_id.
 *
 * Every plan-run / resume invocation MUST pass:
 *   { configurable: { thread_id: executionId } }
 *
 * Why Postgres (not MemorySaver / not Prisma):
 * - MemorySaver is in-process only and cannot survive HTTP request boundaries.
 * - Nest/Prisma remains the owner of business tables (AgentRun, FileChange, Approval).
 * - LangGraph PostgresSaver uses its own tables in schema `langgraph` via `pg`,
 *   not Prisma models — required so the SAME graph thread can pause for human
 *   approval and resume later from a separate AI-engine invocation.
 */
export const LANGGRAPH_CHECKPOINT_SCHEMA = 'langgraph';

export function executionIdToThreadId(executionId: string): string {
  return executionId;
}

export function threadConfig(executionId: string) {
  return {
    configurable: {
      thread_id: executionIdToThreadId(executionId),
    },
  };
}

/** Strip Prisma-only query params (e.g. schema=public) for node-postgres. */
export function toPgConnectionString(databaseUrl: string): string {
  const url = new URL(databaseUrl);
  url.searchParams.delete('schema');
  return url.toString();
}

let sharedCheckpointer: BaseCheckpointSaver | null = null;
let setupPromise: Promise<void> | null = null;

export function createMemoryCheckpointer(): BaseCheckpointSaver {
  return new MemorySaver();
}

export async function getDurableCheckpointer(env: AiEngineEnv): Promise<BaseCheckpointSaver> {
  if (sharedCheckpointer) {
    return sharedCheckpointer;
  }

  if (!env.LANGGRAPH_CHECKPOINT_DATABASE_URL) {
    throw new Error(
      'LANGGRAPH_CHECKPOINT_DATABASE_URL (or DATABASE_URL) is required for durable LangGraph checkpointing',
    );
  }

  const checkpointer = PostgresSaver.fromConnString(
    toPgConnectionString(env.LANGGRAPH_CHECKPOINT_DATABASE_URL),
    { schema: LANGGRAPH_CHECKPOINT_SCHEMA },
  );

  setupPromise ??= checkpointer.setup().then(() => {
    console.info(
      JSON.stringify({
        event: 'langgraph_checkpoint_ready',
        schema: LANGGRAPH_CHECKPOINT_SCHEMA,
      }),
    );
  });
  await setupPromise;

  sharedCheckpointer = checkpointer;
  return checkpointer;
}

/** Test helper: replace / clear the process-wide durable checkpointer. */
export function setSharedCheckpointerForTests(checkpointer: BaseCheckpointSaver | null): void {
  sharedCheckpointer = checkpointer;
  setupPromise = checkpointer ? Promise.resolve() : null;
}
