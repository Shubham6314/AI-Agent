import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import { MemorySaver } from '@langchain/langgraph';
import { loadAiEngineEnv } from '../config/env';
import { createTextGenerationProvider } from '../providers/create-provider';
import { OllamaProvider } from '../providers/ollama.provider';
import type { NestFileProposeClient } from './nest-file-propose';
import type { NestSearchClient } from './nest-search';
import { runAgentWorkflow } from './run';

const originalFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = originalFetch;
});

describe('agent workflow provider selection', () => {
  it('runs LangGraph with the configured Ollama text provider', async () => {
    const env = loadAiEngineEnv({
      LLM_PROVIDER: 'ollama',
      EMBEDDING_PROVIDER: 'gemini',
      GEMINI_API_KEY: 'should-not-be-used',
      GROQ_API_KEY: 'should-not-be-used',
      OLLAMA_BASE_URL: 'http://127.0.0.1:11434',
      OLLAMA_CHAT_MODEL: 'qwen2.5-coder:1.5b',
      OLLAMA_TIMEOUT_MS: '1000',
      NEST_API_BASE_URL: 'http://127.0.0.1:3000',
    });

    const configured = createTextGenerationProvider(env);
    assert.ok(configured instanceof OllamaProvider);
    assert.equal(configured.name, 'ollama');

    const responses = [
      JSON.stringify({
        notes: 'Coordinate specialists',
        route: ['analysis', 'planning', 'review', 'breakdown'],
      }),
      JSON.stringify({
        analysis: 'Auth module exists',
        relevantFiles: ['src/auth/auth.service.ts'],
        insufficientContext: false,
      }),
      JSON.stringify({
        summary: 'Add reset endpoint',
        steps: ['Create DTO'],
        filesLikelyToChange: ['src/auth/auth.service.ts'],
        dependencies: [],
        risks: [],
      }),
      JSON.stringify({ approved: true, feedback: 'Looks good', blockingIssues: [] }),
      JSON.stringify({
        tasks: [
          {
            id: 't1',
            title: 'Add DTO',
            description: 'Create reset DTO',
            dependsOn: [],
            validation: 'Unit test',
          },
        ],
      }),
      JSON.stringify({
        shouldPropose: false,
        rationale: 'Planning-only verification; no file change',
      }),
    ];

    let calls = 0;
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      assert.equal(url, 'http://127.0.0.1:11434/api/chat');
      assert.doesNotMatch(url, /googleapis|groq/i);
      const body = JSON.parse(String(init?.body)) as {
        model?: string;
        stream?: boolean;
        messages?: Array<{ role: string }>;
      };
      assert.equal(body.model, 'qwen2.5-coder:1.5b');
      assert.equal(body.stream, false);
      assert.ok(body.messages?.some((message) => message.role === 'system'));
      assert.ok(body.messages?.some((message) => message.role === 'user'));
      const text = responses[Math.min(calls, responses.length - 1)] ?? '{}';
      calls += 1;
      return new Response(
        JSON.stringify({
          model: 'qwen2.5-coder:1.5b',
          message: { role: 'assistant', content: text },
          prompt_eval_count: 4,
          eval_count: 8,
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }) as typeof fetch;

    const search: NestSearchClient = {
      async search() {
        return [
          {
            filePath: 'src/auth/auth.service.ts',
            language: 'TypeScript',
            startLine: 1,
            endLine: 20,
            excerpt: 'class AuthService {}',
            similarity: 0.9,
          },
        ];
      },
    };

    const propose: NestFileProposeClient = {
      async propose() {
        throw new Error('propose must not be called when shouldPropose is false');
      },
    };

    const result = await runAgentWorkflow({
      env,
      request: {
        executionId: 'exec-ollama',
        workspaceId: 'ws-1',
        task: 'Add password reset',
        nestApiBaseUrl: 'http://127.0.0.1:3000',
        maxRevisions: 2,
      },
      search,
      propose,
      checkpointer: new MemorySaver(),
    });

    assert.equal(result.status, 'SUCCEEDED');
    assert.equal(result.proposedFileChange, null);
    assert.deepEqual(result.proposedFileChanges, []);
    assert.equal(result.actionableTasks.length, 1);
    assert.ok(
      result.steps.some((step) => step.type === 'supervisor' && step.status === 'SUCCEEDED'),
    );
    assert.ok(result.steps.some((step) => step.type === 'analysis' && step.status === 'SUCCEEDED'));
    assert.ok(result.steps.some((step) => step.type === 'planning' && step.status === 'SUCCEEDED'));
    assert.ok(result.steps.some((step) => step.type === 'review' && step.status === 'SUCCEEDED'));
    assert.ok(
      result.steps.some((step) => step.type === 'breakdown' && step.status === 'SUCCEEDED'),
    );
    assert.ok(
      result.steps.some((step) => step.type === 'file_propose' && step.status === 'SUCCEEDED'),
    );
    assert.ok(calls >= 6);
  });
});
