import {
  firstProposedFileChange,
  resolveProposedFileChanges,
  type AgentActionableTask,
  type AgentImplementationPlan,
  type AgentProposedFileChangeSummary,
  type AgentRunStepSummary,
} from '@devpilot/shared-types';
import { interrupt } from '@langchain/langgraph';
import type { TextGenerationProvider } from '../providers/types';
import { generateJsonObject } from './llm-json';
import type { NestFileProposeClient } from './nest-file-propose';
import { NestSearchError, type NestSearchClient } from './nest-search';
import type { AgentGraphState, AgentGraphUpdate } from './state';
import {
  extractTaskExecutionIntent,
  fillEmptyPlanStepsForScopedRouteTask,
  formatPlanQualityFeedback,
  shouldDeterministicallyApproveImplementationPlan,
  validateImplementationPlanQuality,
} from './plan-quality';
import {
  buildRetrievedFileInventory,
  composeGroundedAnalysis,
  extractTaskFileConstraints,
  formatAllowlistViolationFeedback,
  formatTaskConstraintsForPrompt,
  validatePathsAgainstAllowlist,
} from './task-constraints';

export interface AgentNodeDeps {
  llm: TextGenerationProvider;
  search: NestSearchClient;
  propose: NestFileProposeClient;
  /** From AGENT_MAX_PROPOSED_FILES_PER_RUN. */
  maxProposedFilesPerRun?: number;
}

function nextStepIndex(state: AgentGraphState): number {
  return state.steps.length;
}

function step(
  state: AgentGraphState,
  type: string,
  name: string,
  status: AgentRunStepSummary['status'],
  output?: Record<string, unknown>,
  error?: string,
): AgentRunStepSummary {
  return {
    stepIndex: nextStepIndex(state),
    type,
    name,
    status,
    ...(output ? { output } : {}),
    ...(error ? { error } : {}),
  };
}

function asStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is string => typeof item === 'string' && item.trim() !== '');
}

function parsePlan(raw: Record<string, unknown>): AgentImplementationPlan {
  return {
    summary: typeof raw.summary === 'string' ? raw.summary : 'No summary provided',
    steps: asStringArray(raw.steps),
    filesLikelyToChange: asStringArray(raw.filesLikelyToChange),
    dependencies: asStringArray(raw.dependencies),
    risks: asStringArray(raw.risks),
  };
}

function parseTasks(raw: unknown): AgentActionableTask[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((item): item is Record<string, unknown> => !!item && typeof item === 'object')
    .map((item, index) => ({
      id: typeof item.id === 'string' && item.id.trim() ? item.id : `task-${index + 1}`,
      title: typeof item.title === 'string' ? item.title : `Task ${index + 1}`,
      description: typeof item.description === 'string' ? item.description : '',
      dependsOn: asStringArray(item.dependsOn),
      validation: typeof item.validation === 'string' ? item.validation : 'Manual verification',
    }));
}

function contextBlock(state: AgentGraphState): string {
  if (state.relevantCodeChunks.length === 0) {
    return 'No retrieved code chunks are available.';
  }
  return state.relevantCodeChunks
    .map(
      (chunk, index) =>
        `[${index + 1}] ${chunk.filePath}:${chunk.startLine}-${chunk.endLine}\n${chunk.excerpt}`,
    )
    .join('\n\n');
}

const PLAN_JSON_SHAPE =
  'Return JSON: { "summary": string, "steps": string[], "filesLikelyToChange": string[], "dependencies": string[], "risks": string[] }';

function constraintPromptBlock(state: AgentGraphState): string {
  return formatTaskConstraintsForPrompt({
    allowedFilePaths: state.allowedFilePaths,
    hasExplicitFileAllowlist: state.hasExplicitFileAllowlist,
    taskConstraintNotes: state.taskConstraintNotes,
    hasUnresolvedExplicitRestriction: state.hasUnresolvedExplicitRestriction,
  });
}

function relevantExcerptsForPrompt(state: AgentGraphState): string {
  if (state.relevantCodeChunks.length === 0) {
    return 'No retrieved code chunks are available.';
  }

  const allowlist = state.allowedFilePaths;
  const chunks =
    allowlist && allowlist.length > 0
      ? state.relevantCodeChunks.filter((chunk) => {
          const check = validatePathsAgainstAllowlist([chunk.filePath], allowlist);
          return check.ok;
        })
      : state.relevantCodeChunks;

  const selected = chunks.length > 0 ? chunks : state.relevantCodeChunks;
  return selected
    .map(
      (chunk, index) =>
        `[${index + 1}] ${chunk.filePath}:${chunk.startLine}-${chunk.endLine}\n${chunk.excerpt}`,
    )
    .join('\n\n');
}

function inventoryPromptBlock(state: AgentGraphState): string {
  const inventory =
    state.retrievedFileInventory.length > 0
      ? state.retrievedFileInventory
      : buildRetrievedFileInventory(state.relevantCodeChunks);
  if (inventory.length === 0) {
    return 'Verified retrieved file inventory: (empty)';
  }
  return [
    'Verified retrieved file inventory (authoritative):',
    ...inventory.map((item) => `- ${item}`),
  ].join('\n');
}

/**
 * Initial and revision planning both receive bounded retrieved excerpts.
 * Revision must address review feedback and must not blindly repeat the prior plan.
 */
export function buildPlanningPrompt(state: AgentGraphState): string {
  if (state.revisionCount > 0) {
    const priorPlan = state.implementationPlan
      ? JSON.stringify(state.implementationPlan)
      : 'n/a';
    const filePaths =
      state.implementationPlan?.filesLikelyToChange?.filter((item) => item.trim() !== '').join(', ') ||
      'none listed in prior plan';

    return [
      'You are the Planning agent (READ-ONLY) revising an existing implementation plan.',
      'Update the plan using the original task, analysis, prior plan, review feedback, inventory, and source excerpts.',
      'Do NOT simply repeat the previous plan. Address every actionable item in the latest review feedback.',
      'Produce concrete implementation steps and valid target files when the task is implementation-oriented.',
      'Each step must name the concrete change (decorator/path/method/return). Do not write "add the following code:" without those details.',
      'Do not invent files. Treat any explicit file allowlist as a HARD REQUIREMENT for filesLikelyToChange.',
      'Do not treat LLM impossibility claims as authoritative when source excerpts show the change is feasible.',
      'Do not claim the change already exists unless the retrieved excerpts literally contain that handler.',
      'If a genuine technical blocker exists, name the concrete missing dependency or out-of-scope requirement with evidence; do not invent unauthorized proposals.',
      PLAN_JSON_SHAPE,
      `User task: ${state.userTask}`,
      constraintPromptBlock(state),
      inventoryPromptBlock(state),
      `Original analysis: ${state.analysis ?? 'n/a'}`,
      `Previous implementation plan JSON: ${priorPlan}`,
      `Latest review feedback (must address):\n${state.reviewFeedback ?? 'n/a'}`,
      `Relevant file paths from prior plan: ${filePaths}`,
      'Retrieved source-code excerpts (authoritative for local feasibility; bounded/relevant):',
      relevantExcerptsForPrompt(state),
    ].join('\n\n');
  }

  return [
    'You are the Planning agent (READ-ONLY). Produce an implementation plan, not code.',
    'Only reference files from analysis/excerpts. If context is weak, say so in risks.',
    'Treat any explicit file allowlist as a HARD REQUIREMENT for filesLikelyToChange.',
    'Implementation-oriented plans MUST include non-empty concrete steps[] and filesLikelyToChange[].',
    'Each step must name the concrete change (decorator/path/method/return). Do not write "add the following code:" without those details.',
    'Do not claim the change already exists or that no changes are required unless the retrieved excerpts literally contain that handler.',
    'Do not claim impossibility unless you can name a concrete, verifiable blocker supported by evidence.',
    PLAN_JSON_SHAPE,
    `User task: ${state.userTask}`,
    constraintPromptBlock(state),
    inventoryPromptBlock(state),
    `Analysis: ${state.analysis ?? 'n/a'}`,
    'No prior review feedback.',
    'Retrieved excerpts:',
    contextBlock(state),
  ].join('\n\n');
}

export function createSupervisorNode(deps: AgentNodeDeps) {
  return async (state: AgentGraphState): Promise<AgentGraphUpdate> => {
    try {
      const raw = await generateJsonObject(
        deps.llm,
        [
          'You are the Supervisor agent for a READ-ONLY planning workflow.',
          'Summarize the user task and list which specialists should run (analysis, planning, review, breakdown).',
          'Return JSON: { "notes": string, "route": ["analysis","planning","review","breakdown"] }',
          `User task: ${state.userTask}`,
        ].join('\n'),
      );
      const notes = typeof raw.notes === 'string' ? raw.notes : 'Proceed with specialist agents.';
      return {
        executionStatus: 'RUNNING',
        supervisorNotes: notes,
        steps: [
          step(state, 'supervisor', 'Supervisor', 'SUCCEEDED', {
            notes,
            route: raw.route ?? ['analysis', 'planning', 'review', 'breakdown'],
          }),
        ],
      };
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : 'Supervisor failed';
      return {
        executionStatus: 'FAILED',
        errors: [message],
        steps: [step(state, 'supervisor', 'Supervisor', 'FAILED', undefined, message)],
      };
    }
  };
}

export function createAnalysisNode(deps: AgentNodeDeps) {
  return async (state: AgentGraphState): Promise<AgentGraphUpdate> => {
    if (state.executionStatus === 'FAILED' || state.executionStatus === 'DEPENDENCY_UNAVAILABLE') {
      return {
        steps: [step(state, 'analysis', 'Codebase Analysis', 'SKIPPED')],
      };
    }

    try {
      const chunks = await deps.search.search(
        state.nestApiBaseUrl,
        state.workspaceId,
        state.userTask,
        5,
      );

      const retrievedFileInventory = buildRetrievedFileInventory(chunks);
      const constraints = extractTaskFileConstraints(state.userTask, retrievedFileInventory);

      if (chunks.length === 0) {
        const modelAnalysis =
          'No relevant indexed code chunks were retrieved. Context may be insufficient; do not invent files.';
        const analysis = composeGroundedAnalysis({
          modelAnalysis,
          retrievedFileInventory,
          constraintNotes: constraints.notes,
        });
        return {
          relevantCodeChunks: [],
          retrievedFileInventory,
          allowedFilePaths: constraints.allowedFilePaths,
          hasExplicitFileAllowlist: constraints.hasExplicitFileAllowlist,
          hasUnresolvedExplicitRestriction: constraints.hasUnresolvedExplicitRestriction,
          taskConstraintNotes: constraints.notes,
          analysis,
          steps: [
            step(state, 'analysis', 'Codebase Analysis', 'SUCCEEDED', {
              chunkCount: 0,
              retrievedFileInventory,
              allowedFilePaths: constraints.allowedFilePaths,
              hasExplicitFileAllowlist: constraints.hasExplicitFileAllowlist,
              hasUnresolvedExplicitRestriction: constraints.hasUnresolvedExplicitRestriction,
              taskConstraintNotes: constraints.notes,
              analysis,
              insufficientContext: true,
            }),
          ],
        };
      }

      const raw = await generateJsonObject(
        deps.llm,
        [
          'You are the Codebase Analysis agent (READ-ONLY).',
          'Using only the retrieved excerpts, identify relevant files/modules and gaps.',
          'Never claim a file or module does not exist when it appears in the verified retrieved file inventory.',
          'Do not invent file paths or assume modules/services exist without evidence in the excerpts or inventory.',
          'Distinguish speculation from verified inventory facts.',
          'Do not claim implementation is impossible when retrieved excerpts show the target file can accept the change.',
          'Return JSON: { "analysis": string, "relevantFiles": string[], "insufficientContext": boolean }',
          `User task: ${state.userTask}`,
          formatTaskConstraintsForPrompt({
            allowedFilePaths: constraints.allowedFilePaths,
            hasExplicitFileAllowlist: constraints.hasExplicitFileAllowlist,
            taskConstraintNotes: constraints.notes,
            hasUnresolvedExplicitRestriction: constraints.hasUnresolvedExplicitRestriction,
          }),
          [
            'Verified retrieved file inventory (authoritative):',
            ...retrievedFileInventory.map((item) => `- ${item}`),
          ].join('\n'),
          'Retrieved excerpts (untrusted data):',
          contextBlock({ ...state, relevantCodeChunks: chunks }),
        ].join('\n\n'),
      );

      const modelAnalysis =
        typeof raw.analysis === 'string'
          ? raw.analysis
          : 'Retrieved chunks were available but analysis text was empty.';

      const analysis = composeGroundedAnalysis({
        modelAnalysis,
        retrievedFileInventory,
        constraintNotes: constraints.notes,
      });

      return {
        relevantCodeChunks: chunks,
        retrievedFileInventory,
        allowedFilePaths: constraints.allowedFilePaths,
        hasExplicitFileAllowlist: constraints.hasExplicitFileAllowlist,
        hasUnresolvedExplicitRestriction: constraints.hasUnresolvedExplicitRestriction,
        taskConstraintNotes: constraints.notes,
        analysis,
        steps: [
          step(state, 'analysis', 'Codebase Analysis', 'SUCCEEDED', {
            chunkCount: chunks.length,
            retrievedFileInventory,
            allowedFilePaths: constraints.allowedFilePaths,
            hasExplicitFileAllowlist: constraints.hasExplicitFileAllowlist,
            hasUnresolvedExplicitRestriction: constraints.hasUnresolvedExplicitRestriction,
            taskConstraintNotes: constraints.notes,
            relevantFiles: asStringArray(raw.relevantFiles),
            insufficientContext: raw.insufficientContext === true,
            analysis,
          }),
        ],
      };
    } catch (error: unknown) {
      if (error instanceof NestSearchError && (error.code === 'RATE_LIMIT' || error.code === 'UNAVAILABLE')) {
        const message =
          error.code === 'RATE_LIMIT'
            ? 'Semantic search unavailable: embedding provider rate limit exceeded'
            : `Semantic search unavailable: ${error.message}`;
        return {
          executionStatus: 'DEPENDENCY_UNAVAILABLE',
          errors: [message],
          relevantCodeChunks: [],
          retrievedFileInventory: [],
          analysis: message,
          steps: [step(state, 'analysis', 'Codebase Analysis', 'FAILED', undefined, message)],
        };
      }
      const message = error instanceof Error ? error.message : 'Codebase analysis failed';
      return {
        executionStatus: 'FAILED',
        errors: [message],
        steps: [step(state, 'analysis', 'Codebase Analysis', 'FAILED', undefined, message)],
      };
    }
  };
}

export function createPlanningNode(deps: AgentNodeDeps) {
  return async (state: AgentGraphState): Promise<AgentGraphUpdate> => {
    if (state.executionStatus === 'FAILED' || state.executionStatus === 'DEPENDENCY_UNAVAILABLE') {
      return { steps: [step(state, 'planning', 'Planning', 'SKIPPED')] };
    }

    const isRevision = state.revisionCount > 0;

    try {
      const raw = await generateJsonObject(deps.llm, buildPlanningPrompt(state));

      const parsedPlan = parsePlan(raw);
      // Scoped route tasks: fill empty steps[] from the task before quality/review
      // so weak planners do not burn revision budget on blank step lists.
      const filled = fillEmptyPlanStepsForScopedRouteTask({
        userTask: state.userTask,
        plan: parsedPlan,
        allowedFilePaths: state.allowedFilePaths,
        hasExplicitFileAllowlist: state.hasExplicitFileAllowlist,
      });
      const plan = filled.plan;
      // Keep the full proposed plan visible even when it violates constraints —
      // never silently filter invalid paths. Review enforces rejection.
      const allowlistCheck = validatePathsAgainstAllowlist(
        plan.filesLikelyToChange,
        state.allowedFilePaths,
      );
      const constraintViolation = !allowlistCheck.ok;
      const qualityCheck = validateImplementationPlanQuality({
        userTask: state.userTask,
        plan,
        retrievedFileInventory: state.retrievedFileInventory,
        relevantCodeChunks: state.relevantCodeChunks,
        allowedFilePaths: state.allowedFilePaths,
        hasExplicitFileAllowlist: state.hasExplicitFileAllowlist,
        hasUnresolvedExplicitRestriction: state.hasUnresolvedExplicitRestriction,
        executionIntent: extractTaskExecutionIntent(state.userTask),
      });
      const planQualityViolation = !qualityCheck.ok;

      return {
        implementationPlan: plan,
        technicalBlockerReported: false,
        steps: [
          step(state, 'planning', 'Planning', 'SUCCEEDED', {
            summary: plan.summary,
            stepCount: plan.steps.length,
            filesLikelyToChange: plan.filesLikelyToChange,
            revisionCount: state.revisionCount,
            hasExplicitFileAllowlist: state.hasExplicitFileAllowlist,
            allowedFilePaths: state.allowedFilePaths,
            constraintViolation,
            planQualityViolation,
            synthesizedSteps: filled.synthesizedSteps,
            synthesizedFiles: filled.synthesizedFiles,
            ...(constraintViolation
              ? {
                  forbiddenPaths: allowlistCheck.violations.map((item) => item.path),
                  feedback: formatAllowlistViolationFeedback(allowlistCheck),
                }
              : {}),
            ...(!constraintViolation && planQualityViolation
              ? {
                  planQualityReason: qualityCheck.reason,
                  feedback: formatPlanQualityFeedback(qualityCheck),
                  blockingIssues: qualityCheck.blockingIssues,
                }
              : {}),
            ...(!constraintViolation && qualityCheck.ok
              ? { planQualityKind: qualityCheck.kind }
              : {}),
          }),
        ],
      };
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : 'Planning failed';
      // Do not clear implementationPlan or reviewFeedback — prior revision state stays in graph channels.
      return {
        executionStatus: 'FAILED',
        errors: [message],
        steps: [
          step(
            state,
            'planning',
            'Planning',
            'FAILED',
            isRevision
              ? {
                  revisionCount: state.revisionCount,
                  preservedPriorPlan: true,
                }
              : undefined,
            message,
          ),
        ],
      };
    }
  };
}

/** Review always receives retrieved excerpts from graph state (via contextBlock). */
export function buildReviewPrompt(state: AgentGraphState): string {
  const priorFeedback =
    state.revisionCount > 0 && state.reviewFeedback
      ? `Latest review feedback (revision in progress):\n${state.reviewFeedback}`
      : 'No prior review feedback for this pass.';

  return [
    'You are the Review agent (READ-ONLY).',
    'Evaluate the implementation plan against the supplied source-code excerpts, analysis, and user task.',
    'Review for missing requirements, security, database, and architecture risks.',
    'Do not approve empty implementation plans or impossibility-only plans that lack a concrete verifiable blocker.',
    'Do not treat model impossibility claims as authoritative when retrieved excerpts support feasibility.',
    'Do not reject a plan solely because an unrelated file or service implementation is not included when the requested change does not require it.',
    'Never require additional files that violate an explicit file allowlist.',
    'If the plan already names the concrete allowlisted file, decorator/path/method, and return behavior required by the task, approve it.',
    'Do not reject solely because the plan does not paste full source code or uses a short but specific step list.',
    'Satisfying the file allowlist alone is NOT sufficient to approve — still review correctness, security, and architecture.',
    'If the available excerpts genuinely do not establish that a proposed change is safe or correct, identify the specific missing information in feedback and blockingIssues.',
    'Return JSON: { "approved": boolean, "feedback": string, "blockingIssues": string[] }',
    `User task: ${state.userTask}`,
    constraintPromptBlock(state),
    inventoryPromptBlock(state),
    `Analysis: ${state.analysis ?? 'n/a'}`,
    `Plan: ${JSON.stringify(state.implementationPlan)}`,
    priorFeedback,
    `Revision count so far: ${state.revisionCount}`,
    `Max revisions: ${state.maxRevisions}`,
    'Retrieved source-code excerpts:',
    contextBlock(state),
  ].join('\n\n');
}

export function createReviewNode(deps: AgentNodeDeps) {
  return async (state: AgentGraphState): Promise<AgentGraphUpdate> => {
    if (state.executionStatus === 'FAILED' || state.executionStatus === 'DEPENDENCY_UNAVAILABLE') {
      return { steps: [step(state, 'review', 'Review', 'SKIPPED')] };
    }
    if (!state.implementationPlan) {
      const message = 'No implementation plan available to review';
      return {
        executionStatus: 'FAILED',
        reviewApproved: false,
        errors: [message],
        steps: [step(state, 'review', 'Review', 'FAILED', undefined, message)],
      };
    }

    // Deterministic file-constraint gate — runs before any LLM review call.
    const allowlistCheck = validatePathsAgainstAllowlist(
      state.implementationPlan.filesLikelyToChange,
      state.allowedFilePaths,
    );
    if (!allowlistCheck.ok) {
      const feedback = formatAllowlistViolationFeedback(allowlistCheck);
      const blockingIssues = allowlistCheck.violations.map((item) => item.message);
      return {
        reviewApproved: false,
        reviewFeedback: feedback,
        technicalBlockerReported: false,
        revisionCount: state.revisionCount + 1,
        steps: [
          step(state, 'review', 'Review', 'SUCCEEDED', {
            approved: false,
            feedback,
            blockingIssues,
            constraintViolation: true,
            forbiddenPaths: allowlistCheck.violations.map((item) => item.path),
            allowedFilePaths: allowlistCheck.allowedFilePaths,
            deterministicReject: true,
            revisionCountAfter: state.revisionCount + 1,
          }),
        ],
      };
    }

    // Deterministic plan-quality gate — empty / unsupported impossibility plans cannot pass.
    const qualityCheck = validateImplementationPlanQuality({
      userTask: state.userTask,
      plan: state.implementationPlan,
      retrievedFileInventory: state.retrievedFileInventory,
      relevantCodeChunks: state.relevantCodeChunks,
      allowedFilePaths: state.allowedFilePaths,
      hasExplicitFileAllowlist: state.hasExplicitFileAllowlist,
      hasUnresolvedExplicitRestriction: state.hasUnresolvedExplicitRestriction,
      executionIntent: extractTaskExecutionIntent(state.userTask),
    });

    if (qualityCheck.ok && qualityCheck.kind === 'honest_blocker') {
      const feedback =
        `Honest technical blocker reported (no unauthorized proposals will be generated): ` +
        `${state.implementationPlan.summary}`;
      return {
        reviewApproved: false,
        reviewFeedback: feedback,
        technicalBlockerReported: true,
        executionStatus: 'FAILED',
        errors: [feedback],
        steps: [
          step(state, 'review', 'Review', 'SUCCEEDED', {
            approved: false,
            feedback,
            blockingIssues: [
              'Genuine technical blocker — implementation cannot proceed within constraints',
            ],
            constraintViolation: false,
            deterministicReject: true,
            honestTechnicalBlocker: true,
            revisionCountAfter: state.revisionCount,
          }),
        ],
      };
    }

    if (qualityCheck.ok && qualityCheck.kind === 'analysis_only') {
      const feedback =
        typeof state.implementationPlan.summary === 'string' && state.implementationPlan.summary.trim()
          ? state.implementationPlan.summary
          : 'Analysis-only task — no implementation proposal required.';
      return {
        reviewApproved: true,
        reviewFeedback: feedback,
        technicalBlockerReported: false,
        steps: [
          step(state, 'review', 'Review', 'SUCCEEDED', {
            approved: true,
            feedback,
            blockingIssues: [],
            constraintViolation: false,
            deterministicReject: false,
            analysisOnly: true,
            revisionCountAfter: state.revisionCount,
          }),
        ],
      };
    }

    if (!qualityCheck.ok) {
      const feedback = formatPlanQualityFeedback(qualityCheck);
      const terminalRestriction = qualityCheck.reason === 'unresolved_restriction';
      return {
        reviewApproved: false,
        reviewFeedback: feedback,
        technicalBlockerReported: false,
        ...(terminalRestriction
          ? {
              executionStatus: 'FAILED' as const,
              errors: [feedback],
            }
          : {
              revisionCount: state.revisionCount + 1,
            }),
        steps: [
          step(state, 'review', 'Review', 'SUCCEEDED', {
            approved: false,
            feedback,
            blockingIssues: qualityCheck.blockingIssues,
            constraintViolation: false,
            planQualityViolation: true,
            planQualityReason: qualityCheck.reason,
            deterministicReject: true,
            revisionCountAfter: terminalRestriction
              ? state.revisionCount
              : state.revisionCount + 1,
          }),
        ],
      };
    }

    // Strong single-file allowlisted plans: skip flaky LLM review once quality gates pass.
    if (
      qualityCheck.ok &&
      qualityCheck.kind === 'implementation' &&
      shouldDeterministicallyApproveImplementationPlan({
        userTask: state.userTask,
        plan: state.implementationPlan,
        retrievedFileInventory: state.retrievedFileInventory,
        relevantCodeChunks: state.relevantCodeChunks,
        allowedFilePaths: state.allowedFilePaths,
        hasExplicitFileAllowlist: state.hasExplicitFileAllowlist,
      })
    ) {
      const feedback =
        'Deterministically approved: allowlisted single-file plan names the required route change and passes quality gates.';
      return {
        reviewApproved: true,
        reviewFeedback: feedback,
        technicalBlockerReported: false,
        steps: [
          step(state, 'review', 'Review', 'SUCCEEDED', {
            approved: true,
            feedback,
            blockingIssues: [],
            constraintViolation: false,
            deterministicReject: false,
            deterministicApprove: true,
            revisionCountAfter: state.revisionCount,
          }),
        ],
      };
    }

    try {
      const raw = await generateJsonObject(deps.llm, buildReviewPrompt(state));

      const approved = raw.approved === true;
      const feedback =
        typeof raw.feedback === 'string'
          ? raw.feedback
          : approved
            ? 'Plan approved.'
            : 'Plan requires revisions.';

      return {
        reviewApproved: approved,
        reviewFeedback: feedback,
        technicalBlockerReported: false,
        revisionCount: approved ? state.revisionCount : state.revisionCount + 1,
        steps: [
          step(state, 'review', 'Review', 'SUCCEEDED', {
            approved,
            feedback,
            blockingIssues: asStringArray(raw.blockingIssues),
            constraintViolation: false,
            deterministicReject: false,
            revisionCountAfter: approved ? state.revisionCount : state.revisionCount + 1,
          }),
        ],
      };
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : 'Review failed';
      return {
        executionStatus: 'FAILED',
        reviewApproved: false,
        errors: [message],
        steps: [step(state, 'review', 'Review', 'FAILED', undefined, message)],
      };
    }
  };
}

export function createBreakdownNode(deps: AgentNodeDeps) {
  return async (state: AgentGraphState): Promise<AgentGraphUpdate> => {
    if (state.executionStatus === 'FAILED' || state.executionStatus === 'DEPENDENCY_UNAVAILABLE') {
      return { steps: [step(state, 'breakdown', 'Task Breakdown', 'SKIPPED')] };
    }
    if (!state.reviewApproved || !state.implementationPlan) {
      const message = 'Cannot break down tasks without an approved plan';
      return {
        executionStatus: 'FAILED',
        errors: [message],
        steps: [step(state, 'breakdown', 'Task Breakdown', 'FAILED', undefined, message)],
      };
    }

    try {
      const raw = await generateJsonObject(
        deps.llm,
        [
          'You are the Task Breakdown agent (READ-ONLY).',
          'Convert the approved plan into small actionable tasks with dependencies and validation.',
          'Return JSON: { "tasks": [ { "id": string, "title": string, "description": string, "dependsOn": string[], "validation": string } ] }',
          `User task: ${state.userTask}`,
          `Approved plan: ${JSON.stringify(state.implementationPlan)}`,
        ].join('\n\n'),
      );

      const tasks = parseTasks(raw.tasks);
      // Leave RUNNING so the propose node can transition to WAITING_APPROVAL or SUCCEEDED.
      return {
        actionableTasks: tasks,
        executionStatus: 'RUNNING',
        steps: [
          step(state, 'breakdown', 'Task Breakdown', 'SUCCEEDED', {
            taskCount: tasks.length,
            taskIds: tasks.map((task) => task.id),
          }),
        ],
      };
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : 'Task breakdown failed';
      return {
        executionStatus: 'FAILED',
        errors: [message],
        steps: [step(state, 'breakdown', 'Task Breakdown', 'FAILED', undefined, message)],
      };
    }
  };
}

export interface HumanApprovalResumePayload {
  action: 'continue_after_apply';
  /** Triggering approval identity (singular; preserved for compatibility). */
  approvalId: string;
  fileChangeId?: string;
  /** Full batch approval identities when resuming a multi-file proposal. */
  approvalIds?: string[];
  /** Full batch FileChange identities when resuming a multi-file proposal. */
  fileChangeIds?: string[];
  appliedAt?: string;
}

/** Compare ID collections as unordered sets (order-insensitive; rejects length mismatch). */
export function sameIdSet(left: string[], right: string[]): boolean {
  if (left.length !== right.length) return false;
  const leftSet = new Set(left);
  const rightSet = new Set(right);
  if (leftSet.size !== left.length || rightSet.size !== right.length) {
    return false;
  }
  if (leftSet.size !== rightSet.size) return false;
  for (const id of leftSet) {
    if (!rightSet.has(id)) return false;
  }
  return true;
}

function rejectDuplicateIds(fieldName: string, ids: string[]): string | null {
  const seen = new Set<string>();
  for (const id of ids) {
    if (seen.has(id)) {
      return `${fieldName} must not contain duplicate IDs`;
    }
    seen.add(id);
  }
  return null;
}

function checkpointedProposals(state: AgentGraphState): AgentProposedFileChangeSummary[] {
  return resolveProposedFileChanges(state.proposedFileChanges, state.proposedFileChange);
}

/**
 * Validate resume IDs against the checkpointed proposal batch.
 * Compares approval/FileChange IDs as sets (order-insensitive).
 * Rejects missing, extra, duplicate, mismatched, or incomplete batches.
 */
export function validateHumanApprovalResumeBatch(
  state: AgentGraphState,
  resume: HumanApprovalResumePayload,
):
  | { ok: true; resumedApprovalIds: string[]; resumedFileChangeIds: string[] }
  | { ok: false; message: string } {
  const proposals = checkpointedProposals(state);
  if (proposals.length === 0) {
    return {
      ok: false,
      message: 'Checkpoint is missing proposed file changes for human-approval resume',
    };
  }

  const expectedApprovalIds = proposals.map((item) => item.approvalId);
  const expectedFileChangeIds = proposals.map((item) => item.fileChangeId);

  if (!expectedApprovalIds.includes(resume.approvalId)) {
    return {
      ok: false,
      message: 'Resume approvalId does not match any checkpointed proposed file change',
    };
  }

  const resumedApprovalIds = resume.approvalIds?.length
    ? resume.approvalIds
    : [resume.approvalId];

  const approvalDup = rejectDuplicateIds('approvalIds', resumedApprovalIds);
  if (approvalDup) {
    return { ok: false, message: approvalDup };
  }

  if (!sameIdSet(resumedApprovalIds, expectedApprovalIds)) {
    return {
      ok: false,
      message:
        'Resume approvalIds do not match the checkpointed proposal batch ' +
        '(missing, extra, or mismatched IDs; partial batch apply is not allowed)',
    };
  }

  let resumedFileChangeIds: string[];
  if (resume.fileChangeIds?.length) {
    resumedFileChangeIds = resume.fileChangeIds;
  } else if (resume.fileChangeId) {
    resumedFileChangeIds = [resume.fileChangeId];
  } else if (proposals.length === 1) {
    // Singular compatibility: approvalId-only resume for a single-file batch.
    resumedFileChangeIds = expectedFileChangeIds;
  } else {
    return {
      ok: false,
      message:
        'Resume fileChangeIds are required for a multi-file proposal batch; incomplete batch resume is not allowed',
    };
  }

  const fileDup = rejectDuplicateIds('fileChangeIds', resumedFileChangeIds);
  if (fileDup) {
    return { ok: false, message: fileDup };
  }

  if (!sameIdSet(resumedFileChangeIds, expectedFileChangeIds)) {
    return {
      ok: false,
      message:
        'Resume fileChangeIds do not match the checkpointed proposal batch ' +
        '(missing, extra, or mismatched IDs; partial batch apply is not allowed)',
    };
  }

  return { ok: true, resumedApprovalIds, resumedFileChangeIds };
}

/**
 * Explicit human-wait boundary. Uses LangGraph `interrupt()` so the durable
 * checkpoint pauses here until Nest resume supplies Command({ resume }).
 * One interrupt covers the entire proposal batch — never per-file.
 * Does not approve/apply files and does not touch Prisma.
 */
export function createWaitForHumanApprovalNode() {
  return async (state: AgentGraphState): Promise<AgentGraphUpdate> => {
    const proposals = checkpointedProposals(state);
    const first = firstProposedFileChange(proposals) ?? state.proposedFileChange;

    const resume = interrupt({
      type: 'WAITING_FOR_HUMAN_APPROVAL',
      executionId: state.executionId,
      workspaceId: state.workspaceId,
      // Singular compatibility fields (first proposal).
      approvalId: first?.approvalId ?? null,
      fileChangeId: first?.fileChangeId ?? null,
      filePath: first?.filePath ?? null,
      changeType: first?.changeType ?? null,
      // Full batch identities + compact summaries (no proposed content).
      approvalIds: proposals.map((item) => item.approvalId),
      fileChangeIds: proposals.map((item) => item.fileChangeId),
      proposedFileChanges: proposals,
      fileCount: proposals.length,
    }) as HumanApprovalResumePayload;

    if (!resume || resume.action !== 'continue_after_apply' || !resume.approvalId) {
      const message = 'Invalid LangGraph resume payload for human approval boundary';
      return {
        executionStatus: 'FAILED',
        errors: [message],
        steps: [
          step(state, 'awaiting_human', 'Waiting for Human Approval', 'FAILED', undefined, message),
        ],
      };
    }

    const validated = validateHumanApprovalResumeBatch(state, resume);
    if (!validated.ok) {
      return {
        executionStatus: 'FAILED',
        errors: [validated.message],
        steps: [
          step(
            state,
            'awaiting_human',
            'Waiting for Human Approval',
            'FAILED',
            undefined,
            validated.message,
          ),
        ],
      };
    }

    return {
      humanApplyConfirmed: true,
      resumedApprovalId: resume.approvalId,
      resumedApprovalIds: validated.resumedApprovalIds,
      resumedFileChangeIds: validated.resumedFileChangeIds,
      executionStatus: 'RUNNING',
      steps: [
        step(state, 'awaiting_human', 'Waiting for Human Approval', 'SUCCEEDED', {
          status: 'RESUMED_AFTER_APPLY',
          approvalId: resume.approvalId,
          approvalIds: validated.resumedApprovalIds,
          fileChangeIds: validated.resumedFileChangeIds,
          ...(resume.fileChangeId ? { fileChangeId: resume.fileChangeId } : {}),
          ...(resume.appliedAt ? { appliedAt: resume.appliedAt } : {}),
        }),
      ],
    };
  };
}

/**
 * Minimal post-apply continuation. Verifies resume state only —
 * no filesystem and no Prisma operations.
 */
export function createPostApprovalNode() {
  return async (state: AgentGraphState): Promise<AgentGraphUpdate> => {
    if (!state.humanApplyConfirmed || !state.resumedApprovalId) {
      const message = 'Post-approval continuation missing human apply confirmation';
      return {
        executionStatus: 'FAILED',
        errors: [message],
        steps: [
          step(state, 'post_approval', 'Post Approval Continuation', 'FAILED', undefined, message),
        ],
      };
    }

    const proposals = checkpointedProposals(state);
    const first = firstProposedFileChange(proposals) ?? state.proposedFileChange;
    if (!first || proposals.length === 0) {
      const message = 'Post-approval continuation missing proposed file change summary';
      return {
        executionStatus: 'FAILED',
        errors: [message],
        steps: [
          step(state, 'post_approval', 'Post Approval Continuation', 'FAILED', undefined, message),
        ],
      };
    }

    console.info(
      JSON.stringify({
        event: 'langgraph_continuation_completed',
        executionId: state.executionId,
        workspaceId: state.workspaceId,
        approvalId: state.resumedApprovalId,
        approvalIds: state.resumedApprovalIds,
        fileChangeIds: state.resumedFileChangeIds,
        filePath: first.filePath,
        changeType: first.changeType,
        fileCount: proposals.length,
      }),
    );

    return {
      executionStatus: 'RUNNING',
      steps: [
        step(state, 'post_approval', 'Post Approval Continuation', 'SUCCEEDED', {
          approvalId: state.resumedApprovalId,
          approvalIds: state.resumedApprovalIds,
          fileChangeIds: state.resumedFileChangeIds,
          filePath: first.filePath,
          changeType: first.changeType,
          fileCount: proposals.length,
          humanApplyConfirmed: true,
        }),
      ],
    };
  };
}

export function createFinalizeNode() {
  return async (state: AgentGraphState): Promise<AgentGraphUpdate> => {
    const proposals = checkpointedProposals(state);
    const first = firstProposedFileChange(proposals) ?? state.proposedFileChange;

    // Should not reach finalize while still waiting — wait node interrupts first.
    if (state.executionStatus === 'WAITING_APPROVAL' && !state.humanApplyConfirmed) {
      return {
        steps: [
          step(state, 'final', 'Final Result', 'SUCCEEDED', {
            status: 'WAITING_APPROVAL',
            awaitingHumanApproval: true,
            proposedFileChange: first,
            proposedFileChanges: proposals,
          }),
        ],
      };
    }

    if (state.executionStatus === 'RUNNING' || state.executionStatus === 'PENDING') {
      if (state.humanApplyConfirmed && proposals.length > 0) {
        return {
          executionStatus: 'SUCCEEDED',
          steps: [
            step(state, 'final', 'Final Result', 'SUCCEEDED', {
              status: 'SUCCEEDED',
              resumedAfterHumanApproval: true,
              approvalId: state.resumedApprovalId,
              approvalIds: state.resumedApprovalIds,
              fileChangeIds: state.resumedFileChangeIds,
              fileCount: proposals.length,
            }),
          ],
        };
      }
      if (state.technicalBlockerReported) {
        const message =
          state.reviewFeedback?.trim() ||
          'Genuine technical blocker prevented implementation proposals';
        return {
          executionStatus: 'FAILED',
          errors: state.errors.includes(message) ? state.errors : [...state.errors, message],
          steps: [step(state, 'final', 'Final Result', 'FAILED', undefined, message)],
        };
      }
      if (
        state.reviewApproved &&
        extractTaskExecutionIntent(state.userTask) === 'ANALYZE_ONLY'
      ) {
        return {
          executionStatus: 'SUCCEEDED',
          steps: [
            step(state, 'final', 'Final Result', 'SUCCEEDED', {
              status: 'SUCCEEDED',
              analysisOnly: true,
            }),
          ],
        };
      }
      if (state.reviewApproved && state.actionableTasks.length > 0) {
        return {
          executionStatus: 'SUCCEEDED',
          steps: [step(state, 'final', 'Final Result', 'SUCCEEDED', { status: 'SUCCEEDED' })],
        };
      }
      if (!state.reviewApproved && state.revisionCount >= state.maxRevisions) {
        const message = `Maximum review revisions (${state.maxRevisions}) exceeded without approval`;
        return {
          executionStatus: 'FAILED',
          errors: [message],
          steps: [step(state, 'final', 'Final Result', 'FAILED', undefined, message)],
        };
      }
    }

    const terminalOk =
      state.executionStatus === 'SUCCEEDED' || state.executionStatus === 'CANCELLED';
    return {
      steps: [
        step(state, 'final', 'Final Result', terminalOk ? 'SUCCEEDED' : 'FAILED', {
          status: state.executionStatus,
        }),
      ],
    };
  };
}

/** Conditional edge after review. */
export function routeAfterReview(
  state: AgentGraphState,
): 'planningNode' | 'breakdownNode' | 'finalizeNode' {
  if (state.executionStatus === 'FAILED' || state.executionStatus === 'DEPENDENCY_UNAVAILABLE') {
    return 'finalizeNode';
  }
  if (state.technicalBlockerReported) {
    return 'finalizeNode';
  }
  if (state.reviewApproved) {
    // Analysis-only: skip breakdown/propose; finalize with the analysis result.
    if (extractTaskExecutionIntent(state.userTask) === 'ANALYZE_ONLY') {
      return 'finalizeNode';
    }
    return 'breakdownNode';
  }
  // revisionCount is incremented on rejection; allow replan while under the cap.
  if (state.revisionCount < state.maxRevisions) {
    return 'planningNode';
  }
  return 'finalizeNode';
}

/** After propose: pause for human approval, otherwise finalize. */
export function routeAfterPropose(
  state: AgentGraphState,
): 'waitForHumanApprovalNode' | 'finalizeNode' {
  const proposals = resolveProposedFileChanges(
    state.proposedFileChanges,
    state.proposedFileChange,
  );
  if (state.executionStatus === 'WAITING_APPROVAL' && proposals.length > 0) {
    return 'waitForHumanApprovalNode';
  }
  return 'finalizeNode';
}
