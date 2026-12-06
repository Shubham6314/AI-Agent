import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseAgentFileChangeProposalDraft } from '@devpilot/shared-types';
import type { TextGenerationInput, TextGenerationProvider } from '../providers/types';
import { defaultNestFileProposeClient, NestFileProposeError } from './nest-file-propose';
import { createProposeFileChangeNode } from './propose-file-change';
import type { AgentGraphState } from './state';

const originalFetch = globalThis.fetch;
const here = dirname(fileURLToPath(import.meta.url));

afterEach(() => {
  globalThis.fetch = originalFetch;
});

function mockLlm(text: string | Error): TextGenerationProvider {
  return {
    name: 'groq',
    async generateText(_input: TextGenerationInput) {
      if (text instanceof Error) throw text;
      return { provider: 'groq', model: 'test', text, usage: {} };
    },
  };
}

function mockLlmSequence(
  responses: Array<string | Error>,
): TextGenerationProvider & { prompts: string[]; callCount: () => number } {
  let index = 0;
  const prompts: string[] = [];
  return {
    name: 'groq',
    prompts,
    callCount: () => index,
    async generateText(input: TextGenerationInput) {
      prompts.push(input.message);
      const turn = responses[Math.min(index, responses.length - 1)] ?? '{}';
      index += 1;
      if (turn instanceof Error) throw turn;
      return { provider: 'groq', model: 'test', text: turn, usage: {} };
    },
  };
}

const baseState = {
  executionId: 'exec-1',
  workspaceId: 'ws-1',
  userTask: 'Add GET /products/count',
  nestApiBaseUrl: 'http://127.0.0.1:3000',
  maxRevisions: 2,
  relevantCodeChunks: [
    {
      filePath: 'src/product/product.controller.ts',
      language: 'TypeScript',
      startLine: 1,
      endLine: 8,
      excerpt: '@Controller("products")\nexport class ProductController {}',
    },
  ],
  retrievedFileInventory: ['src/product/product.controller.ts'],
  allowedFilePaths: null as string[] | null,
  hasExplicitFileAllowlist: false,
  taskConstraintNotes: [] as string[],
  hasUnresolvedExplicitRestriction: false,
  analysis: 'Product controller exists',
  implementationPlan: {
    summary: 'Add count endpoint',
    steps: ['Modify controller', 'Modify service'],
    filesLikelyToChange: [
      'src/product/product.controller.ts',
      'src/product/product.service.ts',
    ],
    dependencies: [],
    risks: [],
  },
  reviewFeedback: 'Approved',
  reviewApproved: true,
  technicalBlockerReported: false,
  revisionCount: 0,
  actionableTasks: [
    {
      id: 't1',
      title: 'Add count',
      description: 'Wire count endpoint',
      dependsOn: [],
      validation: 'HTTP test',
    },
  ],
  proposedFileChanges: [],
  proposedFileChange: null,
  humanApplyConfirmed: false,
  resumedApprovalId: null,
  resumedApprovalIds: [],
  resumedFileChangeIds: [],
  executionStatus: 'RUNNING' as const,
  errors: [],
  steps: [],
  supervisorNotes: 'ok',
} as AgentGraphState;

describe('parseAgentFileChangeProposalDraft', () => {
  it('accepts a valid CREATE proposal with complete content', () => {
    const content = 'export const count = () => 0;\n';
    const draft = parseAgentFileChangeProposalDraft({
      filePath: 'src/product/count.ts',
      changeType: 'CREATE',
      proposedContent: content,
      rationale: 'ignored extra field',
      shellCommand: 'rm -rf /',
    });
    assert.deepEqual(draft, {
      filePath: 'src/product/count.ts',
      changeType: 'CREATE',
      proposedContent: content,
    });
    assert.ok(!('shellCommand' in draft));
  });

  it('accepts a valid MODIFY proposal with complete resulting file content', () => {
    const content = [
      'import { Controller, Get } from "@nestjs/common";',
      '@Controller("products")',
      'export class ProductController {',
      '  @Get("count")',
      '  count() { return this.service.count(); }',
      '}',
      '',
    ].join('\n');
    const draft = parseAgentFileChangeProposalDraft({
      filePath: 'src/product/product.controller.ts',
      changeType: 'MODIFY',
      proposedContent: content,
    });
    assert.equal(draft.changeType, 'MODIFY');
    assert.equal(draft.proposedContent, content);
    assert.match(draft.proposedContent, /@Get\("count"\)/);
  });

  it('rejects invalid structured proposals', () => {
    assert.throws(() => parseAgentFileChangeProposalDraft(null), /object/i);
    assert.throws(
      () =>
        parseAgentFileChangeProposalDraft({
          filePath: '',
          changeType: 'CREATE',
          proposedContent: 'x',
        }),
      /filePath/i,
    );
    assert.throws(
      () =>
        parseAgentFileChangeProposalDraft({
          filePath: '../etc/passwd',
          changeType: 'CREATE',
          proposedContent: 'x',
        }),
      /\.\./,
    );
    assert.throws(
      () =>
        parseAgentFileChangeProposalDraft({
          filePath: '/abs/path.ts',
          changeType: 'MODIFY',
          proposedContent: 'x',
        }),
      /workspace-relative/i,
    );
    assert.throws(
      () =>
        parseAgentFileChangeProposalDraft({
          filePath: 'a.ts',
          changeType: 'MODIFY',
          proposedContent: '',
        }),
      /empty/i,
    );
  });

  it('rejects unsupported DELETE and RENAME', () => {
    assert.throws(
      () =>
        parseAgentFileChangeProposalDraft({
          filePath: 'a.ts',
          changeType: 'DELETE',
          proposedContent: 'x',
        }),
      /Unsupported changeType: DELETE/,
    );
    assert.throws(
      () =>
        parseAgentFileChangeProposalDraft({
          filePath: 'a.ts',
          changeType: 'RENAME',
          proposedContent: 'x',
        }),
      /Unsupported changeType: RENAME/,
    );
  });
});

describe('createProposeFileChangeNode', () => {
  it('generates a valid MODIFY proposal and stops at WAITING_APPROVAL', async () => {
    const complete = 'export class ProductService { count() { return 1; } }\n';
    const proposeCalls: unknown[] = [];
    const node = createProposeFileChangeNode({
      llm: mockLlmSequence([
        JSON.stringify({
          shouldPropose: true,
          files: [
            {
              filePath: 'src/product/product.service.ts',
              changeType: 'MODIFY',
              rationale: 'Add count method',
            },
          ],
        }),
        JSON.stringify({ proposedContent: complete }),
      ]),
      propose: {
        async propose(nestApiBaseUrl, workspaceId, executionId, draft) {
          proposeCalls.push({ nestApiBaseUrl, workspaceId, executionId, draft });
          return {
            filePath: draft.filePath,
            changeType: draft.changeType,
            proposedContentBytes: Buffer.byteLength(draft.proposedContent, 'utf8'),
            fileChangeId: 'fc-modify',
            approvalId: 'ap-modify',
          };
        },
      },
    });

    const update = await node(baseState);
    assert.equal(update.executionStatus, 'WAITING_APPROVAL');
    assert.equal(update.proposedFileChange?.fileChangeId, 'fc-modify');
    assert.equal(update.proposedFileChange?.approvalId, 'ap-modify');
    assert.deepEqual(update.proposedFileChanges, [update.proposedFileChange]);
    assert.equal(proposeCalls.length, 1);
    const call = proposeCalls[0] as { draft: { proposedContent: string; changeType: string } };
    assert.equal(call.draft.changeType, 'MODIFY');
    assert.equal(call.draft.proposedContent, complete);
  });

  it('generates a valid CREATE proposal via Nest client boundary', async () => {
    const complete = 'export const productsCountRoute = "/products/count";\n';
    let sawNest = false;
    const node = createProposeFileChangeNode({
      llm: mockLlmSequence([
        JSON.stringify({
          shouldPropose: true,
          files: [
            {
              filePath: 'src/product/routes.ts',
              changeType: 'CREATE',
              rationale: 'New route constant',
            },
          ],
        }),
        JSON.stringify({ proposedContent: complete }),
      ]),
      propose: {
        async propose() {
          sawNest = true;
          return {
            filePath: 'src/product/routes.ts',
            changeType: 'CREATE',
            proposedContentBytes: Buffer.byteLength(complete, 'utf8'),
            fileChangeId: 'fc-create',
            approvalId: 'ap-create',
          };
        },
      },
    });

    const update = await node(baseState);
    assert.equal(sawNest, true);
    assert.equal(update.executionStatus, 'WAITING_APPROVAL');
    assert.equal(update.proposedFileChange?.changeType, 'CREATE');
  });

  it('generates individual content for multiple files and persists N summaries', async () => {
    const contentA = 'export const a = 1;\n';
    const contentB = 'export const b = 2;\n';
    const proposeCalls: unknown[] = [];
    const llm = mockLlmSequence([
      JSON.stringify({
        shouldPropose: true,
        files: [
          { filePath: 'src/a.ts', changeType: 'CREATE', rationale: 'A' },
          { filePath: 'src/b.ts', changeType: 'MODIFY', rationale: 'B' },
        ],
      }),
      JSON.stringify({ proposedContent: contentA }),
      JSON.stringify({ proposedContent: contentB }),
    ]);

    const node = createProposeFileChangeNode({
      llm,
      propose: {
        async propose(_base, _ws, _exec, draft) {
          proposeCalls.push(draft);
          return {
            filePath: draft.filePath,
            changeType: draft.changeType,
            proposedContentBytes: Buffer.byteLength(draft.proposedContent, 'utf8'),
            fileChangeId: `fc-${draft.filePath}`,
            approvalId: `ap-${draft.filePath}`,
          };
        },
      },
    });

    const update = await node(baseState);
    assert.equal(llm.callCount(), 3);
    assert.equal(proposeCalls.length, 2);
    assert.equal(update.executionStatus, 'WAITING_APPROVAL');
    assert.equal(update.proposedFileChanges?.length, 2);
    assert.equal(update.proposedFileChange?.filePath, 'src/a.ts');
    assert.deepEqual(
      update.proposedFileChanges?.map((item) => item.filePath),
      ['src/a.ts', 'src/b.ts'],
    );
    assert.equal(
      (update.steps?.[0] as { output?: Record<string, unknown> } | undefined)?.output
        ?.proposedContent,
      undefined,
    );
    assert.match(llm.prompts[1] ?? '', /src\/a\.ts/);
    assert.match(llm.prompts[2] ?? '', /src\/b\.ts/);
  });

  it('does not call Nest when the second draft fails validation', async () => {
    let called = false;
    const node = createProposeFileChangeNode({
      llm: mockLlmSequence([
        JSON.stringify({
          shouldPropose: true,
          files: [
            { filePath: 'src/a.ts', changeType: 'CREATE', rationale: 'A' },
            { filePath: 'src/b.ts', changeType: 'MODIFY', rationale: 'B' },
          ],
        }),
        JSON.stringify({ proposedContent: 'export const a = 1;\n' }),
        JSON.stringify({ proposedContent: '' }),
      ]),
      propose: {
        async propose() {
          called = true;
          throw new Error('should not be called');
        },
      },
    });

    const update = await node(baseState);
    assert.equal(called, false);
    assert.equal(update.executionStatus, 'FAILED');
    assert.equal(update.proposedFileChanges, undefined);
    assert.ok((update.errors ?? []).some((item) => /empty/i.test(item)));
  });

  it('calls Nest N times when every draft is valid', async () => {
    const proposeCalls: string[] = [];
    const node = createProposeFileChangeNode({
      llm: mockLlmSequence([
        JSON.stringify({
          shouldPropose: true,
          files: [
            { filePath: 'src/a.ts', changeType: 'CREATE', rationale: 'A' },
            { filePath: 'src/b.ts', changeType: 'CREATE', rationale: 'B' },
            { filePath: 'src/c.ts', changeType: 'MODIFY', rationale: 'C' },
          ],
        }),
        JSON.stringify({ proposedContent: 'a\n' }),
        JSON.stringify({ proposedContent: 'b\n' }),
        JSON.stringify({ proposedContent: 'c\n' }),
      ]),
      propose: {
        async propose(_base, _ws, _exec, draft) {
          proposeCalls.push(draft.filePath);
          return {
            filePath: draft.filePath,
            changeType: draft.changeType,
            proposedContentBytes: 2,
            fileChangeId: `fc-${proposeCalls.length}`,
            approvalId: `ap-${proposeCalls.length}`,
          };
        },
      },
    });

    const update = await node(baseState);
    assert.deepEqual(proposeCalls, ['src/a.ts', 'src/b.ts', 'src/c.ts']);
    assert.equal(update.proposedFileChanges?.length, 3);
    assert.equal(update.executionStatus, 'WAITING_APPROVAL');
  });

  it('marks FAILED without interrupt on partial Nest persistence failure', async () => {
    let calls = 0;
    const node = createProposeFileChangeNode({
      llm: mockLlmSequence([
        JSON.stringify({
          shouldPropose: true,
          files: [
            { filePath: 'src/a.ts', changeType: 'CREATE', rationale: 'A' },
            { filePath: 'src/b.ts', changeType: 'CREATE', rationale: 'B' },
          ],
        }),
        JSON.stringify({ proposedContent: 'a\n' }),
        JSON.stringify({ proposedContent: 'b\n' }),
      ]),
      propose: {
        async propose(_base, _ws, _exec, draft) {
          calls += 1;
          if (calls === 2) {
            throw new NestFileProposeError('Nest unavailable', 'UNAVAILABLE', 503);
          }
          return {
            filePath: draft.filePath,
            changeType: draft.changeType,
            proposedContentBytes: 2,
            fileChangeId: 'fc-1',
            approvalId: 'ap-1',
          };
        },
      },
    });

    const update = await node(baseState);
    assert.equal(calls, 2);
    assert.equal(update.executionStatus, 'FAILED');
    assert.notEqual(update.executionStatus, 'WAITING_APPROVAL');
    assert.equal(update.proposedFileChanges?.length, 1);
    assert.equal(update.proposedFileChange?.approvalId, 'ap-1');
    assert.ok((update.errors ?? []).some((item) => /Partial persistence failure/i.test(item)));
    assert.ok((update.errors ?? []).some((item) => /ap-1/.test(item)));
    assert.ok((update.errors ?? []).some((item) => /NOT rolled back/i.test(item)));
    const stepOutput = (update.steps?.[0] as { output?: Record<string, unknown> } | undefined)
      ?.output;
    assert.equal(stepOutput?.partialPersistence, true);
    assert.equal(stepOutput?.persistedCount, 1);
    assert.equal(stepOutput?.intendedCount, 2);
  });

  it('preserves no-proposal success without Nest calls', async () => {
    let called = false;
    const node = createProposeFileChangeNode({
      llm: mockLlm(
        JSON.stringify({
          shouldPropose: false,
          rationale: 'Planning only',
          files: [],
        }),
      ),
      propose: {
        async propose() {
          called = true;
          throw new Error('should not be called');
        },
      },
    });

    const update = await node(baseState);
    assert.equal(called, false);
    assert.equal(update.executionStatus, undefined);
    assert.equal(update.proposedFileChange, undefined);
    assert.equal((update.steps?.[0] as { status?: string } | undefined)?.status, 'SUCCEEDED');
  });

  it('fails closed on malformed plan without calling Nest', async () => {
    let called = false;
    const node = createProposeFileChangeNode({
      llm: mockLlm(
        JSON.stringify({
          shouldPropose: true,
          files: [{ filePath: 'src/ok.ts', changeType: 'PATCH', rationale: 'bad' }],
        }),
      ),
      propose: {
        async propose() {
          called = true;
          throw new Error('should not be called');
        },
      },
    });

    const update = await node(baseState);
    assert.equal(called, false);
    assert.equal(update.executionStatus, 'FAILED');
    assert.ok((update.errors ?? []).some((item) => /CREATE or MODIFY/i.test(item)));
  });

  it('does not approve or apply — only proposes through Nest', async () => {
    const source = readFileSync(join(here, 'propose-file-change.ts'), 'utf8');
    assert.doesNotMatch(source, /\bfs\b/);
    assert.doesNotMatch(source, /writeFile|rmSync|renameSync|unlinkSync/);
    assert.doesNotMatch(source, /approveApproval|applyWorkspace|prisma/i);
    assert.match(source, /WAITING_APPROVAL/);
  });

  it('Stage A rejects out-of-scope paths with zero Nest persistence calls', async () => {
    let called = false;
    const llm = mockLlmSequence([
      JSON.stringify({
        shouldPropose: true,
        files: [
          {
            filePath: 'src/overview/overview.controller.ts',
            changeType: 'MODIFY',
            rationale: 'Allowed',
          },
          {
            filePath: 'src/overview/overview.service.ts',
            changeType: 'MODIFY',
            rationale: 'Forbidden',
          },
        ],
      }),
      JSON.stringify({ proposedContent: 'should-not-run\n' }),
    ]);
    const node = createProposeFileChangeNode({
      llm,
      propose: {
        async propose() {
          called = true;
          throw new Error('should not be called');
        },
      },
    });

    const update = await node({
      ...baseState,
      userTask: 'Modify only src/overview/overview.controller.ts',
      allowedFilePaths: ['src/overview/overview.controller.ts'],
      hasExplicitFileAllowlist: true,
      implementationPlan: {
        summary: 'Controller only',
        steps: ['ping'],
        filesLikelyToChange: ['src/overview/overview.controller.ts'],
        dependencies: [],
        risks: [],
      },
    });

    assert.equal(called, false);
    assert.equal(update.executionStatus, 'FAILED');
    assert.equal(llm.callCount(), 1);
    assert.ok((update.errors ?? []).some((item) => /Stage A rejected/i.test(item)));
    assert.ok((update.errors ?? []).some((item) => /overview\.service\.ts/i.test(item)));
    const stepOutput = (update.steps?.[0] as { output?: Record<string, unknown> } | undefined)
      ?.output;
    assert.equal(stepOutput?.constraintViolation, true);
    assert.equal(stepOutput?.stage, 'A');
  });

  it('Stage B rejects an out-of-scope draft and makes zero Nest calls', async () => {
    let called = false;
    // Keep allowlist in-scope for Stage A; narrow it after content LLM returns
    // (await boundary before Stage B validation) so only Stage B fails.
    const allowlistTarget = ['src/overview/overview.controller.ts'];
    const llm = mockLlmSequence([
      JSON.stringify({
        shouldPropose: true,
        files: [
          {
            filePath: 'src/overview/overview.controller.ts',
            changeType: 'MODIFY',
            rationale: 'Ping',
          },
        ],
      }),
      JSON.stringify({ proposedContent: 'export class OverviewController {}\n' }),
    ]);

    const wrappedLlm: TextGenerationProvider & { prompts: string[]; callCount: () => number } = {
      name: 'groq',
      prompts: llm.prompts,
      callCount: () => llm.callCount(),
      async generateText(input) {
        const result = await llm.generateText(input);
        if (llm.callCount() >= 2) {
          allowlistTarget.length = 0;
          allowlistTarget.push('src/other/other.controller.ts');
        }
        return result;
      },
    };

    const node = createProposeFileChangeNode({
      llm: wrappedLlm,
      propose: {
        async propose() {
          called = true;
          throw new Error('should not be called');
        },
      },
    });

    const update = await node({
      ...baseState,
      allowedFilePaths: allowlistTarget,
      hasExplicitFileAllowlist: true,
      implementationPlan: {
        summary: 'Controller only',
        steps: ['ping'],
        filesLikelyToChange: ['src/overview/overview.controller.ts'],
        dependencies: [],
        risks: [],
      },
    });

    assert.equal(called, false);
    assert.equal(update.executionStatus, 'FAILED');
    assert.ok((update.errors ?? []).some((item) => /Stage B rejected/i.test(item)));
    const stepOutput = (update.steps?.[0] as { output?: Record<string, unknown> } | undefined)
      ?.output;
    assert.equal(stepOutput?.constraintViolation, true);
    assert.equal(stepOutput?.stage, 'B');
  });
});

describe('defaultNestFileProposeClient', () => {
  it('POSTs to the existing Nest proposal endpoint and maps the response', async () => {
    let requestUrl = '';
    let requestBody: unknown = null;
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      requestUrl = String(input);
      requestBody = JSON.parse(String(init?.body));
      assert.equal(init?.method, 'POST');
      return new Response(
        JSON.stringify({
          executionId: 'exec-1',
          workspaceId: 'ws-1',
          agentRunStatus: 'WAITING_APPROVAL',
          fileChange: {
            id: 'fc-nest',
            path: 'src/a.ts',
            changeType: 'MODIFY',
            proposedContentBytes: 12,
            summary: 'MODIFY src/a.ts',
            unifiedDiff: '',
          },
          approval: {
            id: 'ap-nest',
            status: 'PENDING',
            reason: null,
            decidedAt: null,
            createdAt: new Date().toISOString(),
          },
        }),
        { status: 201, headers: { 'Content-Type': 'application/json' } },
      );
    }) as typeof fetch;

    const summary = await defaultNestFileProposeClient.propose(
      'http://127.0.0.1:3000/',
      'ws-1',
      'exec-1',
      {
        filePath: 'src/a.ts',
        changeType: 'MODIFY',
        proposedContent: 'hello world\n',
      },
      { proposalIntendedCount: 1 },
    );

    assert.equal(
      requestUrl,
      'http://127.0.0.1:3000/workspaces/ws-1/agent-runs/exec-1/file-changes',
    );
    assert.deepEqual(requestBody, {
      filePath: 'src/a.ts',
      changeType: 'MODIFY',
      proposedContent: 'hello world\n',
      proposalIntendedCount: 1,
    });
    assert.deepEqual(summary, {
      filePath: 'src/a.ts',
      changeType: 'MODIFY',
      proposedContentBytes: 12,
      fileChangeId: 'fc-nest',
      approvalId: 'ap-nest',
    });
  });

  it('does not talk to Prisma and surfaces Nest HTTP failures', async () => {
    const source = readFileSync(join(here, 'nest-file-propose.ts'), 'utf8');
    assert.doesNotMatch(source, /from ['"]@prisma\/client['"]/);
    assert.doesNotMatch(source, /PrismaClient|prisma\./);
    assert.doesNotMatch(source, /writeFile|rmSync|renameSync/);

    globalThis.fetch = (async () =>
      new Response(JSON.stringify({ message: 'bad path' }), {
        status: 400,
        headers: { 'Content-Type': 'application/json' },
      })) as typeof fetch;

    await assert.rejects(
      () =>
        defaultNestFileProposeClient.propose(
          'http://127.0.0.1:3000',
          'ws-1',
          'exec-1',
          {
            filePath: '../../etc/passwd',
            changeType: 'CREATE',
            proposedContent: 'x',
          },
          { proposalIntendedCount: 1 },
        ),
      (error: unknown) =>
        error instanceof NestFileProposeError &&
        error.code === 'HTTP_ERROR' &&
        error.statusCode === 400,
    );
  });
});
