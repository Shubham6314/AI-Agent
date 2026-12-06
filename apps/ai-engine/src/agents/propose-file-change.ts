import {
  AGENT_MAX_PROPOSED_FILES_PER_RUN,
  parseAgentFileChangeProposalDraft,
  type AgentFileChangeProposalDraft,
  type AgentProposedFileChangeSummary,
} from '@devpilot/shared-types';
import type { TextGenerationProvider } from '../providers/types';
import {
  parseAgentFileChangePlan,
  type AgentFileChangePlanEntry,
} from './file-change-plan';
import { generateJsonObject } from './llm-json';
import { NestFileProposeError, type NestFileProposeClient } from './nest-file-propose';
import type { AgentGraphState, AgentGraphUpdate } from './state';
import {
  formatAllowlistViolationFeedback,
  formatTaskConstraintsForPrompt,
  validatePathsAgainstAllowlist,
} from './task-constraints';

function nextStepIndex(state: AgentGraphState): number {
  return state.steps.length;
}

function step(
  state: AgentGraphState,
  status: 'SUCCEEDED' | 'FAILED' | 'SKIPPED',
  output?: Record<string, unknown>,
  error?: string,
) {
  return {
    stepIndex: nextStepIndex(state),
    type: 'file_propose',
    name: 'File Change Proposal',
    status,
    ...(output ? { output } : {}),
    ...(error ? { error } : {}),
  };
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

function compactSummaries(summaries: AgentProposedFileChangeSummary[]) {
  return summaries.map((summary) => ({
    filePath: summary.filePath,
    changeType: summary.changeType,
    proposedContentBytes: summary.proposedContentBytes,
    fileChangeId: summary.fileChangeId,
    approvalId: summary.approvalId,
  }));
}

function constraintPromptBlock(state: AgentGraphState): string {
  return formatTaskConstraintsForPrompt({
    allowedFilePaths: state.allowedFilePaths,
    hasExplicitFileAllowlist: state.hasExplicitFileAllowlist,
    taskConstraintNotes: state.taskConstraintNotes,
  });
}

function buildPlanPrompt(state: AgentGraphState, maxFiles: number): string {
  return [
    'You are the File Change Proposal planner.',
    'Produce a structured file-change PLAN only — do NOT include proposedContent or full file bodies.',
    `You may propose up to ${maxFiles} CREATE or MODIFY file changes for human approval.`,
    'Never propose DELETE or RENAME. Never invent file paths unsupported by the plan/context.',
    'Use only files and architectural assumptions supported by the retrieved workspace context and approved plan.',
    'Treat any explicit file allowlist as a HARD REQUIREMENT — every files[].filePath must be within it.',
    'If no code change is needed, set shouldPropose to false and files to [].',
    'Return JSON: { "shouldPropose": boolean, "files": [ { "filePath": string, "changeType": "CREATE"|"MODIFY", "rationale": string } ] }',
    `Maximum files: ${maxFiles}`,
    `User task: ${state.userTask}`,
    constraintPromptBlock(state),
    `Analysis: ${state.analysis ?? 'n/a'}`,
    `Approved plan: ${JSON.stringify(state.implementationPlan)}`,
    `Actionable tasks: ${JSON.stringify(state.actionableTasks)}`,
    'Retrieved excerpts (use only these files; do not invent paths):',
    contextBlock(state),
  ].join('\n\n');
}

function buildContentPrompt(
  state: AgentGraphState,
  entry: AgentFileChangePlanEntry,
  index: number,
  total: number,
): string {
  return [
    'You are the File Change Proposal content agent.',
    `Generate COMPLETE resulting file contents for proposal ${index + 1} of ${total}.`,
    'You must NEVER write files yourself. Never propose DELETE or RENAME.',
    'proposedContent must be the COMPLETE resulting file contents (not a partial patch).',
    'Return JSON: { "proposedContent": string }',
    `Target filePath: ${entry.filePath}`,
    `Target changeType: ${entry.changeType}`,
    `File-specific rationale: ${entry.rationale}`,
    `User task: ${state.userTask}`,
    constraintPromptBlock(state),
    `Analysis: ${state.analysis ?? 'n/a'}`,
    `Approved plan: ${JSON.stringify(state.implementationPlan)}`,
    'Retrieved excerpts (use only these files; do not invent paths):',
    contextBlock(state),
  ].join('\n\n');
}

function rejectConstraintViolation(
  state: AgentGraphState,
  stage: 'A' | 'B',
  validation: Extract<
    ReturnType<typeof validatePathsAgainstAllowlist>,
    { ok: false }
  >,
): AgentGraphUpdate {
  const feedback = formatAllowlistViolationFeedback(validation);
  const message = `File Change Proposal Stage ${stage} rejected: ${feedback}`;
  return {
    executionStatus: 'FAILED',
    errors: [message],
    steps: [
      step(
        state,
        'FAILED',
        {
          shouldPropose: true,
          constraintViolation: true,
          stage,
          forbiddenPaths: validation.violations.map((item) => item.path),
          allowedFilePaths: validation.allowedFilePaths,
          fileCount: 0,
        },
        message,
      ),
    ],
  };
}

export interface ProposeFileChangeNodeDeps {
  llm: TextGenerationProvider;
  propose: NestFileProposeClient;
  /** From AGENT_MAX_PROPOSED_FILES_PER_RUN; defaults to shared constant. */
  maxProposedFilesPerRun?: number;
}

/**
 * After an approved plan/breakdown, optionally generate 1..N CREATE/MODIFY proposals
 * and submit them through Nest. Never writes the filesystem from the agent.
 *
 * Stage A: structured file-change plan (no content).
 * Stage B: bounded sequential per-file content generation + validation.
 * Stage C: sequential Nest persistence only after every draft validates.
 * Exactly one WAITING_APPROVAL interrupt follows a fully persisted batch.
 */
export function createProposeFileChangeNode(deps: ProposeFileChangeNodeDeps) {
  const maxFiles = deps.maxProposedFilesPerRun ?? AGENT_MAX_PROPOSED_FILES_PER_RUN;

  return async (state: AgentGraphState): Promise<AgentGraphUpdate> => {
    if (
      state.executionStatus === 'FAILED' ||
      state.executionStatus === 'DEPENDENCY_UNAVAILABLE' ||
      state.executionStatus === 'CANCELLED'
    ) {
      return { steps: [step(state, 'SKIPPED')] };
    }

    if (!state.reviewApproved || !state.implementationPlan) {
      return {
        steps: [
          step(state, 'SKIPPED', {
            reason: 'No approved plan available for file proposal',
          }),
        ],
      };
    }

    try {
      // --- Stage A: file-change plan (no contents) ---
      const planRaw = await generateJsonObject(deps.llm, buildPlanPrompt(state, maxFiles));
      const plan = parseAgentFileChangePlan(planRaw, { maxFiles });

      if (!plan.shouldPropose || plan.files.length === 0) {
        return {
          steps: [
            step(state, 'SUCCEEDED', {
              shouldPropose: false,
              rationale:
                typeof planRaw.rationale === 'string'
                  ? planRaw.rationale
                  : 'No file change proposed',
              fileCount: 0,
            }),
          ],
        };
      }

      // Deterministic allowlist gate on Stage A paths — reject the whole batch;
      // never silently drop invalid files. No Nest calls yet.
      const stageACheck = validatePathsAgainstAllowlist(
        plan.files.map((entry) => entry.filePath),
        state.allowedFilePaths,
      );
      if (!stageACheck.ok) {
        return rejectConstraintViolation(state, 'A', stageACheck);
      }

      // --- Stage B: generate + validate every draft before any Nest call ---
      const drafts: AgentFileChangeProposalDraft[] = [];
      for (let index = 0; index < plan.files.length; index += 1) {
        const entry = plan.files[index]!;
        const contentRaw = await generateJsonObject(
          deps.llm,
          buildContentPrompt(state, entry, index, plan.files.length),
        );

        if (typeof contentRaw.proposedContent !== 'string') {
          throw new Error(
            `Draft ${index + 1}/${plan.files.length} (${entry.filePath}): proposedContent must be a string`,
          );
        }

        const draft = parseAgentFileChangeProposalDraft({
          filePath: entry.filePath,
          changeType: entry.changeType,
          proposedContent: contentRaw.proposedContent,
        });

        if (draft.filePath !== entry.filePath || draft.changeType !== entry.changeType) {
          throw new Error(
            `Draft ${index + 1}/${plan.files.length} does not match the validated plan entry for ${entry.filePath}`,
          );
        }

        // Re-validate every draft path against the allowlist before persistence.
        const stageBCheck = validatePathsAgainstAllowlist(
          [draft.filePath],
          state.allowedFilePaths,
        );
        if (!stageBCheck.ok) {
          return rejectConstraintViolation(state, 'B', stageBCheck);
        }

        drafts.push(draft);
      }

      // Final batch allowlist check before any Nest persistence request.
      const batchCheck = validatePathsAgainstAllowlist(
        drafts.map((draft) => draft.filePath),
        state.allowedFilePaths,
      );
      if (!batchCheck.ok) {
        return rejectConstraintViolation(state, 'B', batchCheck);
      }

      // --- Stage C: sequential Nest persistence (not atomic as a group) ---
      // Every proposal carries the same intended count so Nest can initialize and
      // validate the durable proposal-batch lifecycle before the first persist.
      const intendedCount = drafts.length;
      const summaries: AgentProposedFileChangeSummary[] = [];
      try {
        for (let index = 0; index < drafts.length; index += 1) {
          const draft = drafts[index]!;
          const summary = await deps.propose.propose(
            state.nestApiBaseUrl,
            state.workspaceId,
            state.executionId,
            draft,
            { proposalIntendedCount: intendedCount },
          );
          summaries.push(summary);
        }
      } catch (error: unknown) {
        if (error instanceof NestFileProposeError && error.code === 'RATE_LIMIT') {
          const message =
            summaries.length > 0
              ? `Partial persistence failure after ${summaries.length}/${drafts.length} proposals (rate limit): ${error.message}. ` +
                `Successfully persisted approvalIds=[${summaries.map((s) => s.approvalId).join(', ')}] ` +
                `fileChangeIds=[${summaries.map((s) => s.fileChangeId).join(', ')}]. ` +
                'Earlier proposals were NOT rolled back automatically.'
              : error.message;
          return {
            ...(summaries.length > 0
              ? {
                  proposedFileChanges: summaries,
                  proposedFileChange: summaries[0] ?? null,
                }
              : {}),
            executionStatus: 'DEPENDENCY_UNAVAILABLE',
            errors: [message],
            steps: [
              step(
                state,
                'FAILED',
                {
                  shouldPropose: true,
                  partialPersistence: summaries.length > 0,
                  persistedCount: summaries.length,
                  intendedCount: drafts.length,
                  persisted: compactSummaries(summaries),
                  // Explicitly omit proposedContent.
                },
                message,
              ),
            ],
          };
        }

        const baseMessage =
          error instanceof Error ? error.message : 'File-change proposal persistence failed';
        const message =
          summaries.length > 0
            ? `Partial persistence failure after ${summaries.length}/${drafts.length} proposals: ${baseMessage}. ` +
              `Successfully persisted approvalIds=[${summaries.map((s) => s.approvalId).join(', ')}] ` +
              `fileChangeIds=[${summaries.map((s) => s.fileChangeId).join(', ')}]. ` +
              'Earlier proposals were NOT rolled back automatically; do not assume the batch was cleaned up.'
            : baseMessage;

        return {
          ...(summaries.length > 0
            ? {
                proposedFileChanges: summaries,
                proposedFileChange: summaries[0] ?? null,
              }
            : {}),
          executionStatus: 'FAILED',
          errors: [message],
          steps: [
            step(
              state,
              'FAILED',
              {
                shouldPropose: true,
                partialPersistence: summaries.length > 0,
                persistedCount: summaries.length,
                intendedCount: drafts.length,
                persisted: compactSummaries(summaries),
              },
              message,
            ),
          ],
        };
      }

      const first = summaries[0]!;
      return {
        proposedFileChange: first,
        proposedFileChanges: summaries,
        executionStatus: 'WAITING_APPROVAL',
        steps: [
          step(state, 'SUCCEEDED', {
            shouldPropose: true,
            fileCount: summaries.length,
            filePaths: summaries.map((summary) => summary.filePath),
            changeTypes: summaries.map((summary) => summary.changeType),
            proposedContentBytes: summaries.map((summary) => summary.proposedContentBytes),
            fileChangeIds: summaries.map((summary) => summary.fileChangeId),
            approvalIds: summaries.map((summary) => summary.approvalId),
            // Singular compatibility fields (first summary only).
            filePath: first.filePath,
            changeType: first.changeType,
            fileChangeId: first.fileChangeId,
            approvalId: first.approvalId,
            // Explicitly omit proposedContent from step output.
          }),
        ],
      };
    } catch (error: unknown) {
      if (error instanceof NestFileProposeError && error.code === 'RATE_LIMIT') {
        const message = error.message;
        return {
          executionStatus: 'DEPENDENCY_UNAVAILABLE',
          errors: [message],
          steps: [step(state, 'FAILED', undefined, message)],
        };
      }

      const message = error instanceof Error ? error.message : 'File-change proposal failed';
      return {
        executionStatus: 'FAILED',
        errors: [message],
        steps: [step(state, 'FAILED', undefined, message)],
      };
    }
  };
}
