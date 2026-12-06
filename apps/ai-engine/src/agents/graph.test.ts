import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { isInterrupted, MemorySaver } from '@langchain/langgraph';
import type { TextGenerationInput, TextGenerationProvider } from '../providers/types';
import { threadConfig } from './checkpointer';
import { buildAgentPlanningGraph, createAgentDeps } from './graph';
import type { NestFileProposeClient } from './nest-file-propose';
import { NestSearchError, type NestSearchClient } from './nest-search';
import { buildPlanningPrompt, buildReviewPrompt, routeAfterPropose, routeAfterReview } from './nodes';
import type { AgentGraphState } from './state';

function compileGraph(
  deps: ReturnType<typeof createAgentDeps>,
  checkpointer: MemorySaver = new MemorySaver(),
) {
  return buildAgentPlanningGraph(deps, { checkpointer });
}

type LlmTurn = string | Error;

function mockLlm(responses: LlmTurn[]): TextGenerationProvider & {
  prompts: string[];
  callCount: () => number;
} {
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
      return { provider: 'groq', model: 'test-model', text: turn, usage: {} };
    },
  };
}

function mockSearch(impl: NestSearchClient['search']): NestSearchClient {
  return { search: impl };
}

function mockPropose(
  impl?: NestFileProposeClient['propose'],
): NestFileProposeClient & { calls: unknown[] } {
  const calls: unknown[] = [];
  return {
    calls,
    async propose(nestApiBaseUrl, workspaceId, executionId, draft, batch) {
      calls.push({ nestApiBaseUrl, workspaceId, executionId, draft, batch });
      if (impl) {
        return impl(nestApiBaseUrl, workspaceId, executionId, draft, batch);
      }
      return {
        filePath: draft.filePath,
        changeType: draft.changeType,
        proposedContentBytes: Buffer.byteLength(draft.proposedContent, 'utf8'),
        fileChangeId: 'fc-1',
        approvalId: 'ap-1',
      };
    },
  };
}

const noProposeTurn = JSON.stringify({
  shouldPropose: false,
  rationale: 'Planning-only run; no file change needed',
});

const baseInvoke = {
  executionId: 'exec-1',
  workspaceId: 'ws-1',
  userTask: 'Add password reset',
  nestApiBaseUrl: 'http://127.0.0.1:3000',
  maxRevisions: 2,
  relevantCodeChunks: [],
  retrievedFileInventory: [],
  allowedFilePaths: null as string[] | null,
  hasExplicitFileAllowlist: false,
  taskConstraintNotes: [] as string[],
  hasUnresolvedExplicitRestriction: false,
  analysis: null,
  implementationPlan: null,
  reviewFeedback: null,
  reviewApproved: false,
  technicalBlockerReported: false,
  revisionCount: 0,
  actionableTasks: [],
  proposedFileChanges: [],
  proposedFileChange: null,
  humanApplyConfirmed: false,
  resumedApprovalId: null,
  resumedApprovalIds: [],
  resumedFileChangeIds: [],
  executionStatus: 'PENDING' as const,
  errors: [],
  steps: [],
  supervisorNotes: null,
};

const sampleChunk = {
  filePath: 'a.ts',
  language: 'TypeScript',
  startLine: 1,
  endLine: 2,
  excerpt: 'export const SECRET_EXCERPT = 1',
};

const samplePlan = {
  summary: 'Add GET /health on HealthController only',
  steps: ['Add health endpoint method', 'Wire route decorator'],
  filesLikelyToChange: ['src/health/health.controller.ts'],
  dependencies: [],
  risks: ['None beyond controller scope'],
};

const controllerChunk = {
  filePath: 'src/health/health.controller.ts',
  language: 'TypeScript',
  startLine: 1,
  endLine: 18,
  excerpt:
    "import { Controller, Get } from '@nestjs/common';\n@Controller('health')\nexport class HealthController {\n  @Get()\n  check() { return { ok: true }; }\n}",
};

describe('buildPlanningPrompt', () => {
  it('includes retrieved excerpts only for the initial plan', () => {
    const initial = buildPlanningPrompt({
      ...baseInvoke,
      analysis: 'Auth module exists',
      relevantCodeChunks: [sampleChunk],
      revisionCount: 0,
    } as AgentGraphState);

    assert.match(initial, /Retrieved excerpts/);
    assert.match(initial, /SECRET_EXCERPT/);
    assert.match(initial, /No prior review feedback/);
    assert.match(initial, /No explicit file allowlist was stated/);
    assert.doesNotMatch(initial, /Previous implementation plan JSON/);
  });

  it('includes retrieved source excerpts and review feedback on revision', () => {
    const revision = buildPlanningPrompt({
      ...baseInvoke,
      analysis: 'Auth module exists',
      relevantCodeChunks: [sampleChunk],
      revisionCount: 1,
      reviewFeedback: 'Missing security notes',
      allowedFilePaths: ['a.ts'],
      hasExplicitFileAllowlist: true,
      implementationPlan: {
        summary: 'v1',
        steps: ['step'],
        filesLikelyToChange: ['a.ts', 'b.ts'],
        dependencies: [],
        risks: [],
      },
    } as AgentGraphState);

    assert.match(revision, /Retrieved source-code excerpts/);
    assert.match(revision, /SECRET_EXCERPT/);
    assert.match(revision, /Do NOT simply repeat the previous plan/);
    assert.match(revision, /Previous implementation plan JSON/);
    assert.match(revision, /"summary":"v1"/);
    assert.match(revision, /Latest review feedback/);
    assert.match(revision, /Missing security notes/);
    assert.match(revision, /Relevant file paths from prior plan: a\.ts, b\.ts/);
    assert.match(revision, /Auth module exists/);
    assert.match(revision, /Add password reset/);
    assert.match(revision, /EXPLICIT FILE ALLOWLIST/);
    assert.match(revision, /- a\.ts/);
  });
});

describe('buildReviewPrompt', () => {
  it('includes retrieved source excerpts, user task, and current plan', () => {
    const prompt = buildReviewPrompt({
      ...baseInvoke,
      userTask: 'Add a controller-only health check endpoint',
      analysis: 'HealthController already exposes GET /health',
      relevantCodeChunks: [controllerChunk],
      implementationPlan: samplePlan,
      revisionCount: 0,
      maxRevisions: 2,
    } as AgentGraphState);

    assert.match(prompt, /Retrieved source-code excerpts/);
    assert.match(prompt, /HealthController/);
    assert.match(prompt, /src\/health\/health\.controller\.ts:1-18/);
    assert.match(prompt, /Add a controller-only health check endpoint/);
    assert.match(prompt, /Add GET \/health on HealthController only/);
    assert.match(prompt, /filesLikelyToChange":\["src\/health\/health\.controller\.ts"\]/);
    assert.match(prompt, /Revision count so far: 0/);
    assert.match(prompt, /Max revisions: 2/);
    assert.match(prompt, /No prior review feedback for this pass/);
    assert.match(prompt, /Evaluate the implementation plan against the supplied source-code excerpts/);
    assert.match(
      prompt,
      /Do not reject a plan solely because an unrelated file or service implementation is not included/,
    );
    assert.match(
      prompt,
      /If the plan already names the concrete allowlisted file, decorator\/path\/method, and return behavior/,
    );
  });

  it('includes latest review feedback when revising', () => {
    const prompt = buildReviewPrompt({
      ...baseInvoke,
      userTask: 'Add a controller-only health check endpoint',
      analysis: 'HealthController exists',
      relevantCodeChunks: [controllerChunk],
      implementationPlan: {
        ...samplePlan,
        summary: 'v2 scoped controller endpoint',
        risks: ['Document that no service layer change is needed'],
      },
      revisionCount: 1,
      maxRevisions: 2,
      reviewFeedback: 'Clarify why no service file is required',
    } as AgentGraphState);

    assert.match(prompt, /Latest review feedback \(revision in progress\)/);
    assert.match(prompt, /Clarify why no service file is required/);
    assert.match(prompt, /v2 scoped controller endpoint/);
    assert.match(prompt, /Add a controller-only health check endpoint/);
    assert.match(prompt, /HealthController/);
    assert.match(prompt, /Revision count so far: 1/);
  });
});

describe('agent planning graph', () => {
  it('routes approved reviews to breakdown and rejected under cap to planning', () => {
    const approved = {
      executionStatus: 'RUNNING',
      reviewApproved: true,
      revisionCount: 0,
      maxRevisions: 2,
      userTask: 'Add an endpoint',
      technicalBlockerReported: false,
    } as AgentGraphState;
    assert.equal(routeAfterReview(approved), 'breakdownNode');

    const analysisOnly = {
      executionStatus: 'RUNNING',
      reviewApproved: true,
      revisionCount: 0,
      maxRevisions: 2,
      userTask: 'Analysis only: explain the module. Do not modify any files.',
      technicalBlockerReported: false,
    } as AgentGraphState;
    assert.equal(routeAfterReview(analysisOnly), 'finalizeNode');

    const revise = {
      executionStatus: 'RUNNING',
      reviewApproved: false,
      revisionCount: 1,
      maxRevisions: 2,
      technicalBlockerReported: false,
    } as AgentGraphState;
    assert.equal(routeAfterReview(revise), 'planningNode');

    const exhausted = {
      executionStatus: 'RUNNING',
      reviewApproved: false,
      revisionCount: 2,
      maxRevisions: 2,
      technicalBlockerReported: false,
    } as AgentGraphState;
    assert.equal(routeAfterReview(exhausted), 'finalizeNode');

    const blocker = {
      executionStatus: 'FAILED',
      reviewApproved: false,
      revisionCount: 0,
      maxRevisions: 2,
      technicalBlockerReported: true,
    } as AgentGraphState;
    assert.equal(routeAfterReview(blocker), 'finalizeNode');
  });

  it('routes WAITING_APPROVAL proposals to the human-wait node', () => {
    assert.equal(
      routeAfterPropose({
        executionStatus: 'WAITING_APPROVAL',
        proposedFileChange: {
          filePath: 'a.ts',
          changeType: 'CREATE',
          proposedContentBytes: 1,
          fileChangeId: 'fc-1',
          approvalId: 'ap-1',
        },
      } as AgentGraphState),
      'waitForHumanApprovalNode',
    );
    assert.equal(
      routeAfterPropose({
        executionStatus: 'RUNNING',
        proposedFileChange: null,
      } as AgentGraphState),
      'finalizeNode',
    );
  });

  it('completes an approved plan with mocked search and LLM', async () => {
    const llm = mockLlm([
      JSON.stringify({ notes: 'Coordinate specialists', route: ['analysis', 'planning', 'review', 'breakdown'] }),
      JSON.stringify({
        analysis: 'Auth module exists',
        relevantFiles: ['src/auth/auth.service.ts'],
        insufficientContext: false,
      }),
      JSON.stringify({
        summary: 'Add reset endpoint',
        steps: ['Create DTO', 'Add service method'],
        filesLikelyToChange: ['src/auth/auth.service.ts'],
        dependencies: ['email provider'],
        risks: ['token storage'],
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
      noProposeTurn,
    ]);

    const search = mockSearch(async () => [
      {
        filePath: 'src/auth/auth.service.ts',
        language: 'TypeScript',
        startLine: 1,
        endLine: 20,
        excerpt: 'class AuthService {}',
        similarity: 0.9,
      },
    ]);
    const propose = mockPropose();

    const graph = compileGraph(createAgentDeps(llm, search, propose));
    const result = await graph.invoke(baseInvoke, threadConfig(baseInvoke.executionId));

    assert.equal(result.executionStatus, 'SUCCEEDED');
    assert.equal(result.reviewApproved, true);
    assert.equal(result.actionableTasks.length, 1);
    assert.equal(result.proposedFileChange, null);
    assert.equal(propose.calls.length, 0);
    assert.ok(result.steps.some((step) => step.type === 'analysis' && step.status === 'SUCCEEDED'));
    assert.ok(result.steps.some((step) => step.type === 'breakdown' && step.status === 'SUCCEEDED'));
    assert.ok(result.steps.some((step) => step.type === 'file_propose' && step.status === 'SUCCEEDED'));
  });

  it('revises the plan once when review rejects then approves with revision excerpts', async () => {
    const llm = mockLlm([
      JSON.stringify({ notes: 'ok', route: [] }),
      JSON.stringify({ analysis: 'enough context', relevantFiles: ['a.ts'], insufficientContext: false }),
      JSON.stringify({
        summary: 'v1',
        steps: ['step'],
        filesLikelyToChange: ['a.ts'],
        dependencies: [],
        risks: [],
      }),
      JSON.stringify({ approved: false, feedback: 'Missing security notes', blockingIssues: ['security'] }),
      JSON.stringify({
        summary: 'v2',
        steps: ['secure step'],
        filesLikelyToChange: ['a.ts'],
        dependencies: [],
        risks: ['token expiry'],
      }),
      JSON.stringify({ approved: true, feedback: 'Approved after revision', blockingIssues: [] }),
      JSON.stringify({
        tasks: [
          {
            id: 't1',
            title: 'Secure reset',
            description: 'Implement with expiry',
            dependsOn: [],
            validation: 'Security review',
          },
        ],
      }),
      noProposeTurn,
    ]);

    const search = mockSearch(async () => [sampleChunk]);
    const propose = mockPropose();

    const graph = compileGraph(createAgentDeps(llm, search, propose));
    const result = await graph.invoke({ ...baseInvoke, maxRevisions: 2 }, threadConfig(baseInvoke.executionId));

    assert.equal(result.executionStatus, 'SUCCEEDED');
    assert.equal(result.revisionCount, 1);
    assert.match(result.implementationPlan?.summary ?? '', /v2/);

    const initialPlanPrompt = llm.prompts[2] ?? '';
    const revisionPlanPrompt = llm.prompts[4] ?? '';
    assert.match(initialPlanPrompt, /Retrieved excerpts/);
    assert.match(initialPlanPrompt, /SECRET_EXCERPT/);
    assert.match(revisionPlanPrompt, /Retrieved source-code excerpts/);
    assert.match(revisionPlanPrompt, /SECRET_EXCERPT/);
    assert.match(revisionPlanPrompt, /Do NOT simply repeat the previous plan/);
    assert.match(revisionPlanPrompt, /Previous implementation plan JSON/);
    assert.match(revisionPlanPrompt, /Missing security notes/);

    // Review receives retrieved excerpts on both initial and revision review passes.
    const initialReviewPrompt = llm.prompts[3] ?? '';
    const revisionReviewPrompt = llm.prompts[5] ?? '';
    assert.match(initialReviewPrompt, /Retrieved source-code excerpts/);
    assert.match(initialReviewPrompt, /SECRET_EXCERPT/);
    assert.match(initialReviewPrompt, /Add password reset/);
    assert.match(initialReviewPrompt, /"summary":"v1"/);
    assert.match(revisionReviewPrompt, /Retrieved source-code excerpts/);
    assert.match(revisionReviewPrompt, /SECRET_EXCERPT/);
    assert.match(revisionReviewPrompt, /Latest review feedback \(revision in progress\)/);
    assert.match(revisionReviewPrompt, /Missing security notes/);
    assert.match(revisionReviewPrompt, /"summary":"v2"/);

    const planningSteps = result.steps.filter((step) => step.type === 'planning');
    assert.equal(planningSteps.length, 2);
    assert.equal(planningSteps[0]?.status, 'SUCCEEDED');
    assert.equal(planningSteps[0]?.output?.revisionCount, 0);
    assert.equal(planningSteps[1]?.status, 'SUCCEEDED');
    assert.equal(planningSteps[1]?.output?.revisionCount, 1);
  });

  it('propagates retrieved excerpts into the review prompt for a scoped controller plan', async () => {
    const llm = mockLlm([
      JSON.stringify({ notes: 'ok', route: [] }),
      JSON.stringify({
        analysis: 'HealthController already has a GET handler',
        relevantFiles: ['src/health/health.controller.ts'],
        insufficientContext: false,
      }),
      JSON.stringify(samplePlan),
      JSON.stringify({
        approved: true,
        feedback: 'Controller-only change is supported by the supplied excerpts',
        blockingIssues: [],
      }),
      JSON.stringify({
        tasks: [
          {
            id: 't1',
            title: 'Extend health controller',
            description: 'Add endpoint on HealthController only',
            dependsOn: [],
            validation: 'Hit GET /health',
          },
        ],
      }),
      noProposeTurn,
    ]);

    const search = mockSearch(async () => [
      {
        ...controllerChunk,
        similarity: 0.95,
      },
    ]);
    const propose = mockPropose();
    const graph = compileGraph(createAgentDeps(llm, search, propose));
    const result = await graph.invoke(
      {
        ...baseInvoke,
        userTask: 'Add a controller-only health check endpoint',
        maxRevisions: 2,
      },
      threadConfig(baseInvoke.executionId),
    );

    assert.equal(result.executionStatus, 'SUCCEEDED');
    assert.equal(result.reviewApproved, true);
    assert.equal(result.relevantCodeChunks.length, 1);

    const reviewPrompt = llm.prompts[3] ?? '';
    assert.match(reviewPrompt, /Retrieved source-code excerpts/);
    assert.match(reviewPrompt, /HealthController/);
    assert.match(reviewPrompt, /Add a controller-only health check endpoint/);
    assert.match(reviewPrompt, /Add GET \/health on HealthController only/);
    assert.match(reviewPrompt, /src\/health\/health\.controller\.ts/);
  });

  it('still rejects an unsafe plan when review returns blocking issues', async () => {
    const llm = mockLlm([
      JSON.stringify({ notes: 'ok', route: [] }),
      JSON.stringify({
        analysis: 'Auth service stores plaintext secrets',
        relevantFiles: ['src/auth/auth.service.ts'],
        insufficientContext: false,
      }),
      JSON.stringify({
        summary: 'Store reset tokens in plaintext env vars',
        steps: ['Write secrets to process.env at runtime', 'Skip expiry checks'],
        filesLikelyToChange: ['src/auth/auth.service.ts'],
        dependencies: [],
        risks: [],
      }),
      JSON.stringify({
        approved: false,
        feedback: 'Plan stores secrets unsafely and omits token expiry',
        blockingIssues: ['plaintext secret storage', 'missing token expiry'],
      }),
    ]);

    const search = mockSearch(async () => [
      {
        filePath: 'src/auth/auth.service.ts',
        language: 'TypeScript',
        startLine: 1,
        endLine: 12,
        excerpt: 'export class AuthService { reset() { return process.env.RESET_TOKEN; } }',
        similarity: 0.9,
      },
    ]);
    const propose = mockPropose();
    const graph = compileGraph(createAgentDeps(llm, search, propose));
    const result = await graph.invoke({ ...baseInvoke, maxRevisions: 1 }, threadConfig(baseInvoke.executionId));

    assert.equal(result.reviewApproved, false);
    assert.equal(result.executionStatus, 'FAILED');
    assert.match(result.reviewFeedback ?? '', /stores secrets unsafely/i);
    assert.equal(propose.calls.length, 0);
    assert.ok(!result.steps.some((step) => step.type === 'breakdown'));

    const reviewPrompt = llm.prompts[3] ?? '';
    assert.match(reviewPrompt, /Retrieved source-code excerpts/);
    assert.match(reviewPrompt, /AuthService/);
    assert.match(reviewPrompt, /Store reset tokens in plaintext env vars/);
  });

  it('preserves the prior plan and skips review when revision planning fails', async () => {
    const llm = mockLlm([
      JSON.stringify({ notes: 'ok', route: [] }),
      JSON.stringify({ analysis: 'enough context', relevantFiles: ['a.ts'], insufficientContext: false }),
      JSON.stringify({
        summary: 'v1 plan kept',
        steps: ['step'],
        filesLikelyToChange: ['a.ts'],
        dependencies: [],
        risks: [],
      }),
      JSON.stringify({
        approved: false,
        feedback: 'Add security notes',
        blockingIssues: ['security'],
      }),
      new Error('Ollama closed the connection during the request'),
    ]);

    const search = mockSearch(async () => [sampleChunk]);
    const propose = mockPropose();
    const graph = compileGraph(createAgentDeps(llm, search, propose));
    const result = await graph.invoke({ ...baseInvoke, maxRevisions: 2 }, threadConfig(baseInvoke.executionId));

    assert.equal(result.executionStatus, 'FAILED');
    assert.equal(result.reviewApproved, false);
    assert.equal(result.revisionCount, 1);
    assert.equal(result.implementationPlan?.summary, 'v1 plan kept');
    assert.equal(propose.calls.length, 0);
    assert.equal(result.reviewFeedback, 'Add security notes');
    assert.ok(result.errors.some((item) => /closed the connection/i.test(item)));

    const planningSteps = result.steps.filter((step) => step.type === 'planning');
    assert.equal(planningSteps.length, 2);
    assert.equal(planningSteps[0]?.status, 'SUCCEEDED');
    assert.equal(planningSteps[1]?.status, 'FAILED');
    assert.equal(planningSteps[1]?.error, 'Ollama closed the connection during the request');
    assert.equal(planningSteps[1]?.output?.revisionCount, 1);
    assert.equal(planningSteps[1]?.output?.preservedPriorPlan, true);

    const reviewSteps = result.steps.filter((step) => step.type === 'review');
    assert.equal(reviewSteps.length, 2);
    assert.equal(reviewSteps[0]?.status, 'SUCCEEDED');
    assert.equal(reviewSteps[1]?.status, 'SKIPPED');

    // Failed planning must not trigger another review LLM call (supervisor+analysis+plan+review+failed plan = 5).
    assert.equal(llm.callCount(), 5);

    const finalStep = result.steps.find((step) => step.type === 'final');
    assert.equal(finalStep?.status, 'FAILED');
    assert.equal(finalStep?.output?.status, 'FAILED');
  });

  it('respects the maximum revision count without a second planning call', async () => {
    const llm = mockLlm([
      JSON.stringify({ notes: 'ok', route: [] }),
      JSON.stringify({ analysis: 'enough context', relevantFiles: ['a.ts'], insufficientContext: false }),
      JSON.stringify({
        summary: 'only plan',
        steps: ['step'],
        filesLikelyToChange: ['a.ts'],
        dependencies: [],
        risks: [],
      }),
      JSON.stringify({
        approved: false,
        feedback: 'Still incomplete',
        blockingIssues: ['missing'],
      }),
    ]);

    const search = mockSearch(async () => [sampleChunk]);
    const propose = mockPropose();
    const graph = compileGraph(createAgentDeps(llm, search, propose));
    const result = await graph.invoke({ ...baseInvoke, maxRevisions: 1 }, threadConfig(baseInvoke.executionId));

    assert.equal(result.revisionCount, 1);
    assert.equal(result.reviewApproved, false);
    assert.equal(result.executionStatus, 'FAILED');
    assert.equal(propose.calls.length, 0);
    assert.equal(result.steps.filter((step) => step.type === 'planning').length, 1);
    assert.equal(result.steps.filter((step) => step.type === 'review').length, 1);
    assert.ok(result.steps.some((step) => step.type === 'final' && step.status === 'FAILED'));
    // No revision planning LLM turn after the rejecting review.
    assert.equal(llm.callCount(), 4);
  });

  it('fails finalize when maxRevisions=2 and both reviews reject', async () => {
    const llm = mockLlm([
      JSON.stringify({ notes: 'ok', route: [] }),
      JSON.stringify({ analysis: 'enough context', relevantFiles: ['a.ts'], insufficientContext: false }),
      JSON.stringify({
        summary: 'v1',
        steps: ['step'],
        filesLikelyToChange: ['a.ts'],
        dependencies: [],
        risks: [],
      }),
      JSON.stringify({
        approved: false,
        feedback: 'Missing details',
        blockingIssues: ['incomplete'],
      }),
      JSON.stringify({
        summary: 'v2',
        steps: ['revised step'],
        filesLikelyToChange: ['a.ts'],
        dependencies: [],
        risks: [],
      }),
      JSON.stringify({
        approved: false,
        feedback: 'Still incomplete',
        blockingIssues: ['still incomplete'],
      }),
    ]);

    const search = mockSearch(async () => [sampleChunk]);
    const propose = mockPropose();
    const graph = compileGraph(createAgentDeps(llm, search, propose));
    const result = await graph.invoke({ ...baseInvoke, maxRevisions: 2 }, threadConfig(baseInvoke.executionId));

    assert.equal(result.revisionCount, 2);
    assert.equal(result.reviewApproved, false);
    assert.equal(result.executionStatus, 'FAILED');
    assert.notEqual(result.executionStatus, 'RUNNING');
    assert.equal(propose.calls.length, 0);
    assert.ok(result.errors.some((item) => /Maximum review revisions \(2\) exceeded/i.test(item)));
    assert.equal(result.steps.filter((step) => step.type === 'planning').length, 2);
    assert.equal(result.steps.filter((step) => step.type === 'review').length, 2);
    assert.ok(!result.steps.some((step) => step.type === 'breakdown'));
    const finalStep = result.steps.find((step) => step.type === 'final');
    assert.equal(finalStep?.status, 'FAILED');
  });

  it('marks DEPENDENCY_UNAVAILABLE when Nest search hits rate limits', async () => {
    const llm = mockLlm([JSON.stringify({ notes: 'ok', route: [] })]);
    const search = mockSearch(async () => {
      throw new NestSearchError('AI provider rate limit exceeded', 'RATE_LIMIT', 429);
    });

    const propose = mockPropose();
    const graph = compileGraph(createAgentDeps(llm, search, propose));
    const result = await graph.invoke(baseInvoke, threadConfig(baseInvoke.executionId));

    assert.equal(result.executionStatus, 'DEPENDENCY_UNAVAILABLE');
    assert.ok(result.errors.some((item) => /rate limit/i.test(item)));
    assert.equal(result.relevantCodeChunks.length, 0);
    assert.equal(propose.calls.length, 0);
  });

  it('handles empty search results without fabricating files', async () => {
    const llm = mockLlm([
      JSON.stringify({ notes: 'ok', route: [] }),
      // analysis node short-circuits LLM when chunks empty — but planning/review still run
      JSON.stringify({
        summary: 'Insufficient context plan',
        steps: ['Gather more context'],
        filesLikelyToChange: [],
        dependencies: [],
        risks: ['No retrieved code'],
      }),
      JSON.stringify({
        approved: false,
        feedback: 'Cannot approve without code context',
        blockingIssues: ['missing context'],
      }),
    ]);
    const search = mockSearch(async () => []);

    const propose = mockPropose();
    const graph = compileGraph(createAgentDeps(llm, search, propose));
    const result = await graph.invoke({ ...baseInvoke, maxRevisions: 1 }, threadConfig(baseInvoke.executionId));

    assert.equal(result.relevantCodeChunks.length, 0);
    assert.match(result.analysis ?? '', /No relevant indexed code/i);
    assert.equal(result.reviewApproved, false);
    assert.equal(propose.calls.length, 0);
  });

  it('submits a structured CREATE proposal and stops at WAITING_APPROVAL without writing files', async () => {
    const completeContent = 'export function count() { return 0; }\n';
    const llm = mockLlm([
      JSON.stringify({ notes: 'ok', route: [] }),
      JSON.stringify({
        analysis: 'Product service exists',
        relevantFiles: ['src/product/product.service.ts'],
        insufficientContext: false,
      }),
      JSON.stringify({
        summary: 'Add count helper',
        steps: ['Create helper file'],
        filesLikelyToChange: ['src/product/product.count.ts'],
        dependencies: [],
        risks: [],
      }),
      JSON.stringify({ approved: true, feedback: 'ok', blockingIssues: [] }),
      JSON.stringify({
        tasks: [
          {
            id: 't1',
            title: 'Add count helper',
            description: 'Create count file',
            dependsOn: [],
            validation: 'Unit test',
          },
        ],
      }),
      JSON.stringify({
        shouldPropose: true,
        files: [
          {
            filePath: 'src/product/product.count.ts',
            changeType: 'CREATE',
            rationale: 'New helper for product count',
          },
        ],
      }),
      JSON.stringify({ proposedContent: completeContent }),
    ]);

    const search = mockSearch(async () => [
      {
        filePath: 'src/product/product.service.ts',
        language: 'TypeScript',
        startLine: 1,
        endLine: 10,
        excerpt: 'export class ProductService {}',
        similarity: 0.91,
      },
    ]);
    const propose = mockPropose();
    const graph = compileGraph(createAgentDeps(llm, search, propose));
    const result = await graph.invoke(baseInvoke, threadConfig(baseInvoke.executionId));

    assert.equal(result.executionStatus, 'WAITING_APPROVAL');
    assert.equal(isInterrupted(result), true);
    assert.equal(propose.calls.length, 1);
    const call = propose.calls[0] as {
      nestApiBaseUrl: string;
      workspaceId: string;
      executionId: string;
      draft: { filePath: string; changeType: string; proposedContent: string };
    };
    assert.equal(call.nestApiBaseUrl, 'http://127.0.0.1:3000');
    assert.equal(call.workspaceId, 'ws-1');
    assert.equal(call.executionId, 'exec-1');
    assert.equal(call.draft.filePath, 'src/product/product.count.ts');
    assert.equal(call.draft.changeType, 'CREATE');
    assert.equal(call.draft.proposedContent, completeContent);
    assert.deepEqual(result.proposedFileChange, {
      filePath: 'src/product/product.count.ts',
      changeType: 'CREATE',
      proposedContentBytes: Buffer.byteLength(completeContent, 'utf8'),
      fileChangeId: 'fc-1',
      approvalId: 'ap-1',
    });
    assert.deepEqual(result.proposedFileChanges, [result.proposedFileChange]);
    const proposeStep = result.steps.find((step) => step.type === 'file_propose');
    assert.equal(proposeStep?.status, 'SUCCEEDED');
    assert.equal(proposeStep?.output?.shouldPropose, true);
    assert.equal(proposeStep?.output?.proposedContent, undefined);
    // Graph pauses at interrupt — finalize must not run yet.
    assert.equal(
      result.steps.some((step) => step.type === 'final'),
      false,
    );
    assert.equal(
      result.steps.some((step) => step.type === 'supervisor' || step.type === 'analysis'),
      true,
    );
  });

  it('rejects unsupported DELETE proposals from the LLM without calling Nest', async () => {
    const llm = mockLlm([
      JSON.stringify({ notes: 'ok', route: [] }),
      JSON.stringify({
        analysis: 'file exists',
        relevantFiles: ['a.ts'],
        insufficientContext: false,
      }),
      JSON.stringify({
        summary: 'Delete file',
        steps: ['remove'],
        filesLikelyToChange: ['a.ts'],
        dependencies: [],
        risks: [],
      }),
      JSON.stringify({ approved: true, feedback: 'ok', blockingIssues: [] }),
      JSON.stringify({
        tasks: [{ id: 't1', title: 'Delete', description: 'rm', dependsOn: [], validation: 'n/a' }],
      }),
      JSON.stringify({
        shouldPropose: true,
        files: [
          {
            filePath: 'a.ts',
            changeType: 'DELETE',
            rationale: 'bad',
          },
        ],
      }),
    ]);

    const search = mockSearch(async () => [sampleChunk]);
    const propose = mockPropose();
    const graph = compileGraph(createAgentDeps(llm, search, propose));
    const result = await graph.invoke(baseInvoke, threadConfig(baseInvoke.executionId));

    assert.equal(result.executionStatus, 'FAILED');
    assert.equal(propose.calls.length, 0);
    assert.ok(result.errors.some((item) => /Unsupported changeType: DELETE/i.test(item)));
  });
});

describe('Milestone 7.1.3F deterministic task constraint enforcement', () => {
  const overviewTask =
    "Add a GET `/overview/ping` endpoint to the existing OverviewController.\n\n" +
    "Return HTTP 200 with `{ status: 'ok' }`.\n\n" +
    'Modify only `src/overview/overview.controller.ts`.\n\n' +
    'Do not create new files or modify services, modules, database schema, or unrelated files.';

  /** Matches the failed production phrasing that previously missed allowlist extraction. */
  const overviewTaskMultilineAllowlist =
    'Add a new GET endpoint `/overview/ping` to the existing OverviewController.\n\n' +
    'Requirements:\n' +
    '1. The endpoint must return exactly `{ "status": "ok" }`.\n' +
    '2. Modify ONLY this file:\n' +
    '`src/overview/overview.controller.ts`\n' +
    '3. Do not create any new files.\n' +
    '4. Do not modify services, modules, DTOs, database models, or other controllers.';

  const overviewChunks = [
    {
      filePath: 'src/overview/overview.controller.ts',
      language: 'TypeScript',
      startLine: 1,
      endLine: 20,
      excerpt:
        "import { Controller, Get } from '@nestjs/common';\n@Controller('overview')\nexport class OverviewController {\n  @Get('summary')\n  getSummary() { return {}; }\n}",
      similarity: 0.95,
    },
    {
      filePath: 'src/overview/overview.module.ts',
      language: 'TypeScript',
      startLine: 1,
      endLine: 10,
      excerpt: "import { Module } from '@nestjs/common';\n@Module({ controllers: [] })\nexport class OverviewModule {}",
      similarity: 0.9,
    },
    {
      filePath: 'src/overview/overview.service.ts',
      language: 'TypeScript',
      startLine: 1,
      endLine: 8,
      excerpt: 'export class OverviewService { getSummary() { return {}; } }',
      similarity: 0.88,
    },
  ];

  it('records a planning constraint violation for an out-of-scope file without filtering it', async () => {
    const llm = mockLlm([
      JSON.stringify({ notes: 'ok', route: [] }),
      JSON.stringify({
        analysis: 'OverviewModule does not exist',
        relevantFiles: ['src/overview/overview.controller.ts'],
        insufficientContext: false,
      }),
      JSON.stringify({
        summary: 'Broad overview changes',
        steps: ['Touch controller', 'Touch service', 'Touch module', 'Touch AppController'],
        filesLikelyToChange: [
          'src/overview/overview.controller.ts',
          'src/overview/overview.service.ts',
          'src/overview/overview.module.ts',
          'src/app.controller.ts',
        ],
        dependencies: [],
        risks: [],
      }),
      // Review must reject deterministically before this LLM turn is used.
      JSON.stringify({
        approved: true,
        feedback: 'Would incorrectly approve if LLM ran',
        blockingIssues: [],
      }),
    ]);

    const search = mockSearch(async () => overviewChunks);
    const propose = mockPropose();
    const graph = compileGraph(createAgentDeps(llm, search, propose));
    const result = await graph.invoke(
      {
        ...baseInvoke,
        executionId: 'exec-constraint-plan',
        userTask: overviewTask,
        maxRevisions: 1,
      },
      threadConfig('exec-constraint-plan'),
    );

    assert.deepEqual(result.allowedFilePaths, ['src/overview/overview.controller.ts']);
    assert.equal(result.hasExplicitFileAllowlist, true);
    assert.ok(
      result.implementationPlan?.filesLikelyToChange.includes('src/overview/overview.service.ts'),
    );
    assert.ok(result.implementationPlan?.filesLikelyToChange.includes('src/app.controller.ts'));

    const planningStep = result.steps.find((step) => step.type === 'planning');
    assert.equal(planningStep?.output?.constraintViolation, true);
    assert.ok(
      (planningStep?.output?.forbiddenPaths as string[] | undefined)?.includes(
        'src/overview/overview.service.ts',
      ),
    );

    assert.equal(result.reviewApproved, false);
    assert.match(result.reviewFeedback ?? '', /constraint violation/i);
    assert.match(result.reviewFeedback ?? '', /overview\.service\.ts/);
    assert.match(result.reviewFeedback ?? '', /overview\.controller\.ts/);

    const reviewStep = result.steps.find((step) => step.type === 'review');
    assert.equal(reviewStep?.output?.deterministicReject, true);
    // LLM review turn must not run after deterministic rejection (supervisor+analysis+plan = 3).
    assert.equal(llm.callCount(), 3);
    assert.equal(propose.calls.length, 0);
  });

  it('preserves the same allowlist constraints on revision planning', async () => {
    const llm = mockLlm([
      JSON.stringify({ notes: 'ok', route: [] }),
      JSON.stringify({
        analysis: 'Controller exists',
        relevantFiles: ['src/overview/overview.controller.ts'],
        insufficientContext: false,
      }),
      JSON.stringify({
        summary: 'v1 overscoped',
        steps: ['change service too'],
        filesLikelyToChange: [
          'src/overview/overview.controller.ts',
          'src/overview/overview.service.ts',
        ],
        dependencies: [],
        risks: [],
      }),
      // Deterministic reject — no LLM review
      JSON.stringify({
        summary: 'v2 still overscoped',
        steps: ['still touch module'],
        filesLikelyToChange: [
          'src/overview/overview.controller.ts',
          'src/overview/overview.module.ts',
        ],
        dependencies: [],
        risks: [],
      }),
    ]);

    const search = mockSearch(async () => overviewChunks);
    const propose = mockPropose();
    const graph = compileGraph(createAgentDeps(llm, search, propose));
    const result = await graph.invoke(
      {
        ...baseInvoke,
        executionId: 'exec-constraint-revision',
        userTask: overviewTask,
        maxRevisions: 2,
      },
      threadConfig('exec-constraint-revision'),
    );

    assert.deepEqual(result.allowedFilePaths, ['src/overview/overview.controller.ts']);
    assert.equal(result.hasExplicitFileAllowlist, true);

    const planningPrompts = llm.prompts.filter((prompt) =>
      prompt.includes('You are the Planning agent'),
    );
    assert.equal(planningPrompts.length, 2);
    for (const prompt of planningPrompts) {
      assert.match(prompt, /EXPLICIT FILE ALLOWLIST/);
      assert.match(prompt, /src\/overview\/overview\.controller\.ts/);
    }

    const revisionPrompt = planningPrompts[1] ?? '';
    assert.match(revisionPrompt, /revising an existing implementation plan/i);
    assert.match(revisionPrompt, /EXPLICIT FILE ALLOWLIST/);

    assert.equal(result.reviewApproved, false);
    assert.equal(propose.calls.length, 0);
  });

  it('rejects an out-of-scope plan even if the mocked LLM would approve', async () => {
    const llm = mockLlm([
      JSON.stringify({ notes: 'ok', route: [] }),
      JSON.stringify({
        analysis: 'ok',
        relevantFiles: ['src/overview/overview.controller.ts'],
        insufficientContext: false,
      }),
      JSON.stringify({
        summary: 'Touch AppController too',
        steps: ['edit app controller'],
        filesLikelyToChange: [
          'src/overview/overview.controller.ts',
          'src/app.controller.ts',
        ],
        dependencies: [],
        risks: [],
      }),
      JSON.stringify({
        approved: true,
        feedback: 'LLM says approve despite AppController',
        blockingIssues: [],
      }),
    ]);

    const search = mockSearch(async () => overviewChunks);
    const propose = mockPropose();
    const graph = compileGraph(createAgentDeps(llm, search, propose));
    const result = await graph.invoke(
      {
        ...baseInvoke,
        executionId: 'exec-constraint-review-reject',
        userTask: overviewTask,
        maxRevisions: 1,
      },
      threadConfig('exec-constraint-review-reject'),
    );

    assert.equal(result.reviewApproved, false);
    assert.match(result.reviewFeedback ?? '', /app\.controller\.ts/i);
    assert.doesNotMatch(result.reviewFeedback ?? '', /LLM says approve/);
    assert.equal(llm.callCount(), 3);
    assert.equal(propose.calls.length, 0);
  });

  it('deterministically approves a valid scoped single-file plan without LLM review', async () => {
    const llm = mockLlm([
      JSON.stringify({ notes: 'ok', route: [] }),
      JSON.stringify({
        analysis: 'Controller present in inventory',
        relevantFiles: ['src/overview/overview.controller.ts'],
        insufficientContext: false,
      }),
      JSON.stringify({
        summary: 'Add ping on OverviewController only',
        steps: ['Add @Get(\'ping\') handler returning { status: ok }'],
        filesLikelyToChange: ['src/overview/overview.controller.ts'],
        dependencies: [],
        risks: ['Scoped to one file per user constraint'],
      }),
      // Deterministic approve skips LLM review; next turn is breakdown.
      JSON.stringify({
        tasks: [
          {
            id: 't1',
            title: 'Add ping endpoint',
            description: 'Modify OverviewController only',
            dependsOn: [],
            validation: 'GET /overview/ping returns { status: ok }',
          },
        ],
      }),
      noProposeTurn,
    ]);

    const search = mockSearch(async () => overviewChunks);
    const propose = mockPropose();
    const graph = compileGraph(createAgentDeps(llm, search, propose));
    const result = await graph.invoke(
      {
        ...baseInvoke,
        executionId: 'exec-constraint-review-approve',
        userTask: overviewTask,
        maxRevisions: 2,
      },
      threadConfig('exec-constraint-review-approve'),
    );

    assert.equal(result.reviewApproved, true);
    assert.equal(result.executionStatus, 'SUCCEEDED');
    assert.deepEqual(result.implementationPlan?.filesLikelyToChange, [
      'src/overview/overview.controller.ts',
    ]);
    const reviewStep = result.steps.find((step) => step.type === 'review');
    assert.equal(reviewStep?.output?.deterministicReject, false);
    assert.equal(reviewStep?.output?.deterministicApprove, true);
    assert.equal(reviewStep?.output?.approved, true);
    assert.match(result.reviewFeedback ?? '', /Deterministically approved/i);
    assert.equal(propose.calls.length, 0);
  });

  it('grounds analysis so retrieved inventory cannot be contradicted away', async () => {
    const llm = mockLlm([
      JSON.stringify({ notes: 'ok', route: [] }),
      JSON.stringify({
        analysis: 'OverviewModule does not exist in this codebase.',
        relevantFiles: ['src/overview/overview.controller.ts'],
        insufficientContext: false,
      }),
      JSON.stringify({
        summary: 'Controller only',
        steps: ['Add ping'],
        filesLikelyToChange: ['src/overview/overview.controller.ts'],
        dependencies: [],
        risks: [],
      }),
      // Review is deterministically approved for this allowlisted plan — no LLM review turn.
      JSON.stringify({
        tasks: [
          {
            id: 't1',
            title: 'ping',
            description: 'add',
            dependsOn: [],
            validation: 'http',
          },
        ],
      }),
      noProposeTurn,
    ]);

    const search = mockSearch(async () => overviewChunks);
    const propose = mockPropose();
    const graph = compileGraph(createAgentDeps(llm, search, propose));
    const result = await graph.invoke(
      {
        ...baseInvoke,
        executionId: 'exec-constraint-inventory',
        userTask: overviewTask,
        maxRevisions: 2,
      },
      threadConfig('exec-constraint-inventory'),
    );

    assert.ok(result.retrievedFileInventory.includes('src/overview/overview.module.ts'));
    assert.ok(result.retrievedFileInventory.includes('src/overview/overview.controller.ts'));
    assert.match(result.analysis ?? '', /Verified retrieved file inventory/);
    assert.match(result.analysis ?? '', /src\/overview\/overview\.module\.ts/);
    assert.match(result.analysis ?? '', /non-authoritative for file existence/);
    assert.match(result.analysis ?? '', /OverviewModule does not exist/);
  });

  it('keeps unconstrained tasks working end-to-end', async () => {
    const llm = mockLlm([
      JSON.stringify({ notes: 'ok', route: [] }),
      JSON.stringify({
        analysis: 'Auth module exists',
        relevantFiles: ['src/auth/auth.service.ts'],
        insufficientContext: false,
      }),
      JSON.stringify({
        summary: 'Add reset',
        steps: ['Update service'],
        filesLikelyToChange: ['src/auth/auth.service.ts'],
        dependencies: [],
        risks: [],
      }),
      JSON.stringify({ approved: true, feedback: 'ok', blockingIssues: [] }),
      JSON.stringify({
        tasks: [
          {
            id: 't1',
            title: 'Reset',
            description: 'Implement',
            dependsOn: [],
            validation: 'test',
          },
        ],
      }),
      noProposeTurn,
    ]);

    const search = mockSearch(async () => [
      {
        filePath: 'src/auth/auth.service.ts',
        language: 'TypeScript',
        startLine: 1,
        endLine: 5,
        excerpt: 'export class AuthService {}',
        similarity: 0.9,
      },
    ]);
    const propose = mockPropose();
    const graph = compileGraph(createAgentDeps(llm, search, propose));
    const result = await graph.invoke(
      {
        ...baseInvoke,
        executionId: 'exec-unconstrained',
        userTask: 'Add password reset flow',
        maxRevisions: 2,
      },
      threadConfig('exec-unconstrained'),
    );

    assert.equal(result.hasExplicitFileAllowlist, false);
    assert.equal(result.allowedFilePaths, null);
    assert.equal(result.reviewApproved, true);
    assert.equal(result.executionStatus, 'SUCCEEDED');
  });

  it('runs the overview ping end-to-end scenario within the single-file allowlist', async () => {
    const controllerContent = [
      "import { Controller, Get } from '@nestjs/common';",
      "@Controller('overview')",
      'export class OverviewController {',
      "  @Get('summary')",
      '  getSummary() { return {}; }',
      "  @Get('ping')",
      "  ping() { return { status: 'ok' }; }",
      '}',
      '',
    ].join('\n');

    const llm = mockLlm([
      JSON.stringify({ notes: 'ok', route: [] }),
      JSON.stringify({
        analysis: 'OverviewController is present; do not invent missing modules.',
        relevantFiles: ['src/overview/overview.controller.ts'],
        insufficientContext: false,
      }),
      JSON.stringify({
        summary: 'Add GET /overview/ping on OverviewController only',
        steps: ['Add ping handler returning { status: ok }'],
        filesLikelyToChange: ['src/overview/overview.controller.ts'],
        dependencies: [],
        risks: ['No new files; no service/module changes'],
      }),
      // Deterministic review approve skips the LLM review turn.
      JSON.stringify({
        tasks: [
          {
            id: 't1',
            title: 'Add ping endpoint',
            description: 'Modify only OverviewController',
            dependsOn: [],
            validation: "GET /overview/ping returns { status: 'ok' }",
          },
        ],
      }),
      JSON.stringify({
        shouldPropose: true,
        files: [
          {
            filePath: 'src/overview/overview.controller.ts',
            changeType: 'MODIFY',
            rationale: 'Add ping handler',
          },
        ],
      }),
      JSON.stringify({ proposedContent: controllerContent }),
    ]);

    const search = mockSearch(async () => overviewChunks);
    const propose = mockPropose();
    const graph = compileGraph(createAgentDeps(llm, search, propose));
    const result = await graph.invoke(
      {
        ...baseInvoke,
        executionId: 'exec-overview-ping-e2e',
        userTask: overviewTask,
        maxRevisions: 2,
      },
      threadConfig('exec-overview-ping-e2e'),
    );

    assert.deepEqual(result.allowedFilePaths, ['src/overview/overview.controller.ts']);
    assert.deepEqual(result.implementationPlan?.filesLikelyToChange, [
      'src/overview/overview.controller.ts',
    ]);
    assert.equal(result.reviewApproved, true);
    assert.equal(result.executionStatus, 'WAITING_APPROVAL');
    assert.equal(isInterrupted(result), true);
    assert.equal(propose.calls.length, 1);
    const draft = (propose.calls[0] as { draft: { filePath: string; changeType: string } }).draft;
    assert.equal(draft.filePath, 'src/overview/overview.controller.ts');
    assert.equal(draft.changeType, 'MODIFY');
    assert.equal(result.proposedFileChange?.filePath, 'src/overview/overview.controller.ts');
    assert.deepEqual(
      result.proposedFileChanges?.map((item) => item.filePath),
      ['src/overview/overview.controller.ts'],
    );
    assert.ok(!result.steps.some((step) => step.type === 'final'));
  });

  it('synthesizes empty steps for a scoped route plan and approves without burning revisions', async () => {
    const llm = mockLlm([
      JSON.stringify({ notes: 'ok', route: [] }),
      JSON.stringify({
        analysis: 'Controller present; ping method is missing.',
        relevantFiles: ['src/overview/overview.controller.ts'],
        insufficientContext: false,
      }),
      JSON.stringify({
        summary: "Add a new method @Get('ping') to the OverviewController for handling a ping request.",
        steps: [],
        filesLikelyToChange: ['src/overview/overview.controller.ts'],
        dependencies: [],
        risks: [],
      }),
      // Deterministic approve after step synthesis — no LLM review turn.
      JSON.stringify({
        tasks: [
          {
            id: 't1',
            title: 'Add ping endpoint',
            description: 'Modify OverviewController only',
            dependsOn: [],
            validation: 'GET /overview/ping',
          },
        ],
      }),
      noProposeTurn,
    ]);

    const search = mockSearch(async () => overviewChunks);
    const propose = mockPropose();
    const graph = compileGraph(createAgentDeps(llm, search, propose));
    const result = await graph.invoke(
      {
        ...baseInvoke,
        executionId: 'exec-synthesize-empty-steps',
        userTask: overviewTask,
        maxRevisions: 2,
      },
      threadConfig('exec-synthesize-empty-steps'),
    );

    const planningStep = result.steps.find((step) => step.type === 'planning');
    assert.equal(planningStep?.output?.synthesizedSteps, true);
    assert.ok((result.implementationPlan?.steps.length ?? 0) > 0);
    assert.match(result.implementationPlan?.steps[0] ?? '', /@Get\('ping'\)/);

    const reviewStep = result.steps.find((step) => step.type === 'review');
    assert.equal(reviewStep?.output?.deterministicApprove, true);
    assert.equal(result.reviewApproved, true);
    assert.equal(result.revisionCount, 0);
    assert.equal(result.executionStatus, 'SUCCEEDED');
    assert.equal(propose.calls.length, 0);
  });

  it('extracts multiline Modify ONLY this file allowlist and rejects empty plans deterministically', async () => {
    const llm = mockLlm([
      JSON.stringify({ notes: 'ok', route: [] }),
      JSON.stringify({
        analysis: 'Controller exists; change is local to OverviewController.',
        relevantFiles: ['src/overview/overview.controller.ts'],
        insufficientContext: false,
      }),
      JSON.stringify({
        summary: 'Implementation cannot be completed within the permitted file.',
        steps: [],
        filesLikelyToChange: [],
        dependencies: [],
        risks: [],
      }),
      // Deterministic quality reject skips the LLM review turn — next response is revision planning.
      JSON.stringify({
        summary: 'Add GET /overview/ping on OverviewController only',
        steps: ['Add @Get("ping") returning { status: "ok" }'],
        filesLikelyToChange: ['src/overview/overview.controller.ts'],
        dependencies: [],
        risks: ['Controller-only scope'],
      }),
      // Second review is deterministic approve — no LLM review turn here.
      JSON.stringify({
        tasks: [
          {
            id: 't1',
            title: 'Add ping',
            description: 'Controller only',
            dependsOn: [],
            validation: 'GET /overview/ping',
          },
        ],
      }),
      noProposeTurn,
    ]);

    const search = mockSearch(async () => overviewChunks);
    const propose = mockPropose();
    const graph = compileGraph(createAgentDeps(llm, search, propose));
    const result = await graph.invoke(
      {
        ...baseInvoke,
        executionId: 'exec-empty-plan-reject',
        userTask: overviewTaskMultilineAllowlist,
        maxRevisions: 2,
      },
      threadConfig('exec-empty-plan-reject'),
    );

    assert.deepEqual(result.allowedFilePaths, ['src/overview/overview.controller.ts']);
    assert.equal(result.hasExplicitFileAllowlist, true);
    assert.equal(result.hasUnresolvedExplicitRestriction, false);

    const reviewSteps = result.steps.filter((step) => step.type === 'review');
    assert.ok(reviewSteps.length >= 1);
    assert.equal(reviewSteps[0]?.output?.deterministicReject, true);
    assert.equal(reviewSteps[0]?.output?.planQualityViolation, true);
    assert.match(String(reviewSteps[0]?.output?.feedback ?? ''), /empty or non-actionable steps|impossible|source excerpts/i);

    const revisionPrompt = llm.prompts.find(
      (prompt) =>
        prompt.includes('revising an existing implementation plan') &&
        prompt.includes('Retrieved source-code excerpts'),
    );
    assert.ok(revisionPrompt);
    assert.match(revisionPrompt ?? '', /OverviewController/);
    assert.match(revisionPrompt ?? '', /must address/i);

    assert.equal(result.reviewApproved, true);
    assert.equal(result.executionStatus, 'SUCCEEDED');
    assert.equal(propose.calls.length, 0);
  });

  it('rejects unsupported impossibility claims before LLM review when evidence exists', async () => {
    const llm = mockLlm([
      JSON.stringify({ notes: 'ok', route: [] }),
      JSON.stringify({
        analysis: 'Implementation is impossible within the permitted file.',
        relevantFiles: ['src/overview/overview.controller.ts'],
        insufficientContext: true,
      }),
      JSON.stringify({
        summary: 'Implementation cannot be completed within the permitted file.',
        steps: [],
        filesLikelyToChange: ['src/overview/overview.controller.ts'],
        dependencies: [],
        risks: ['Impossible'],
      }),
      JSON.stringify({
        approved: true,
        feedback: 'LLM would wrongly approve impossibility',
        blockingIssues: [],
      }),
    ]);

    const search = mockSearch(async () => overviewChunks);
    const propose = mockPropose();
    const graph = compileGraph(createAgentDeps(llm, search, propose));
    const result = await graph.invoke(
      {
        ...baseInvoke,
        executionId: 'exec-unsupported-impossibility',
        userTask: overviewTaskMultilineAllowlist,
        maxRevisions: 1,
      },
      threadConfig('exec-unsupported-impossibility'),
    );

    assert.equal(result.reviewApproved, false);
    assert.equal(result.hasExplicitFileAllowlist, true);
    const reviewStep = result.steps.find((step) => step.type === 'review');
    assert.equal(reviewStep?.output?.deterministicReject, true);
    assert.match(result.reviewFeedback ?? '', /not authoritative|source excerpts|concrete/i);
    // supervisor + analysis + planning only — deterministic review skipped LLM.
    assert.equal(llm.callCount(), 3);
    assert.equal(propose.calls.length, 0);
  });

  it('reports a genuine technical blocker without creating proposals', async () => {
    const blockerTask =
      'Add a Prisma User model and wire it through OverviewController.\n\n' +
      'Modify ONLY this file:\n' +
      '`src/overview/overview.controller.ts`\n\n' +
      'Do not modify prisma schema or other files.';

    const llm = mockLlm([
      JSON.stringify({ notes: 'ok', route: [] }),
      JSON.stringify({
        analysis: 'Controller exists; Prisma schema is out of allowlist.',
        relevantFiles: ['src/overview/overview.controller.ts'],
        insufficientContext: false,
      }),
      JSON.stringify({
        summary:
          'Impossible within allowlist: Prisma schema and migration changes are required ' +
          'and those files are outside the permitted controller file.',
        steps: [],
        filesLikelyToChange: [],
        dependencies: ['prisma/schema.prisma'],
        risks: ['Requires database model outside allowlist'],
      }),
      // Would incorrectly invent an out-of-scope proposal if review approved.
      JSON.stringify({
        approved: true,
        feedback: 'should not run',
        blockingIssues: [],
      }),
    ]);

    const search = mockSearch(async () => overviewChunks);
    const propose = mockPropose();
    const graph = compileGraph(createAgentDeps(llm, search, propose));
    const result = await graph.invoke(
      {
        ...baseInvoke,
        executionId: 'exec-honest-blocker',
        userTask: blockerTask,
        maxRevisions: 2,
      },
      threadConfig('exec-honest-blocker'),
    );

    assert.equal(result.hasExplicitFileAllowlist, true);
    assert.equal(result.technicalBlockerReported, true);
    assert.equal(result.reviewApproved, false);
    assert.equal(result.executionStatus, 'FAILED');
    assert.match(result.reviewFeedback ?? '', /Honest technical blocker|Prisma/i);
    assert.equal(propose.calls.length, 0);
    assert.equal(result.proposedFileChanges?.length ?? 0, 0);
    assert.equal(llm.callCount(), 3);
  });

  it('supports analysis-only tasks without forcing implementation proposals', async () => {
    const analysisTask =
      'Analysis only: explain how OverviewController works. Do not modify any files.';

    const llm = mockLlm([
      JSON.stringify({ notes: 'ok', route: [] }),
      JSON.stringify({
        analysis: 'OverviewController delegates getSummary to OverviewService.',
        relevantFiles: ['src/overview/overview.controller.ts'],
        insufficientContext: false,
      }),
      JSON.stringify({
        summary: 'OverviewController exposes getSummary via injected OverviewService.',
        steps: [],
        filesLikelyToChange: [],
        dependencies: [],
        risks: [],
      }),
    ]);

    const search = mockSearch(async () => overviewChunks);
    const propose = mockPropose();
    const graph = compileGraph(createAgentDeps(llm, search, propose));
    const result = await graph.invoke(
      {
        ...baseInvoke,
        executionId: 'exec-analysis-only',
        userTask: analysisTask,
        maxRevisions: 2,
      },
      threadConfig('exec-analysis-only'),
    );

    assert.equal(result.reviewApproved, true);
    assert.equal(result.executionStatus, 'SUCCEEDED');
    assert.equal(propose.calls.length, 0);
    assert.equal(result.proposedFileChanges?.length ?? 0, 0);
    assert.ok(!result.steps.some((step) => step.type === 'breakdown'));
    assert.ok(!result.steps.some((step) => step.type === 'file_propose'));
  });
});

