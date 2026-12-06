import { Annotation } from '@langchain/langgraph';
import type {
  AgentActionableTask,
  AgentCodeChunkRef,
  AgentExecutionStatus,
  AgentImplementationPlan,
  AgentProposedFileChangeSummary,
  AgentRunStepSummary,
} from '@devpilot/shared-types';

export type AgentGraphState = typeof AgentStateAnnotation.State;
export type AgentGraphUpdate = typeof AgentStateAnnotation.Update;

export const AgentStateAnnotation = Annotation.Root({
  executionId: Annotation<string>,
  workspaceId: Annotation<string>,
  userTask: Annotation<string>,
  nestApiBaseUrl: Annotation<string>,
  maxRevisions: Annotation<number>,
  relevantCodeChunks: Annotation<AgentCodeChunkRef[]>({
    reducer: (_left, right) => right,
    default: () => [],
  }),
  /**
   * Deterministic inventory of retrieved file paths (from relevantCodeChunks).
   * Authoritative for file existence — independent of model analysis prose.
   */
  retrievedFileInventory: Annotation<string[]>({
    reducer: (_left, right) => right,
    default: () => [],
  }),
  /**
   * Explicit user file allowlist when resolved unambiguously; null otherwise.
   * Internal AI-engine enforcement only (Milestone 7.1.3F).
   */
  allowedFilePaths: Annotation<string[] | null>({
    reducer: (_left, right) => right,
    default: () => null,
  }),
  /** True when `allowedFilePaths` is a non-empty resolved allowlist. */
  hasExplicitFileAllowlist: Annotation<boolean>({
    reducer: (_left, right) => right,
    default: () => false,
  }),
  /** Ambiguity / invalid-path notes from deterministic constraint extraction. */
  taskConstraintNotes: Annotation<string[]>({
    reducer: (_left, right) => right,
    default: () => [],
  }),
  /**
   * True when the user stated an explicit file restriction that could not be
   * resolved into a safe allowlist — must not be treated as unrestricted.
   */
  hasUnresolvedExplicitRestriction: Annotation<boolean>({
    reducer: (_left, right) => right,
    default: () => false,
  }),
  analysis: Annotation<string | null>({
    reducer: (_left, right) => right,
    default: () => null,
  }),
  implementationPlan: Annotation<AgentImplementationPlan | null>({
    reducer: (_left, right) => right,
    default: () => null,
  }),
  reviewFeedback: Annotation<string | null>({
    reducer: (_left, right) => right,
    default: () => null,
  }),
  reviewApproved: Annotation<boolean>({
    reducer: (_left, right) => right,
    default: () => false,
  }),
  /**
   * Set when Review deterministically accepts an honest technical-blocker report
   * (no unauthorized proposals). Finalize should surface the blocker without replan loops.
   */
  technicalBlockerReported: Annotation<boolean>({
    reducer: (_left, right) => right,
    default: () => false,
  }),
  revisionCount: Annotation<number>({
    reducer: (_left, right) => right,
    default: () => 0,
  }),
  actionableTasks: Annotation<AgentActionableTask[]>({
    reducer: (_left, right) => right,
    default: () => [],
  }),
  /** Multi-file proposal summaries (0..N). Prefer this over the singular field. */
  proposedFileChanges: Annotation<AgentProposedFileChangeSummary[]>({
    reducer: (_left, right) => right,
    default: () => [],
  }),
  /**
   * Temporary compatibility — prefer `proposedFileChanges`.
   * Single-file flows still write this as the first/only proposal summary.
   */
  proposedFileChange: Annotation<AgentProposedFileChangeSummary | null>({
    reducer: (_left, right) => right,
    default: () => null,
  }),
  /**
   * Batch-level flag set after a successful human apply + LangGraph resume.
   * Does not perform filesystem/Prisma work — Nest owns those.
   */
  humanApplyConfirmed: Annotation<boolean>({
    reducer: (_left, right) => right,
    default: () => false,
  }),
  /**
   * Temporary compatibility — prefer `resumedApprovalIds`.
   * Triggering approval identity from the resume payload.
   */
  resumedApprovalId: Annotation<string | null>({
    reducer: (_left, right) => right,
    default: () => null,
  }),
  /** Full batch approval identities supplied on resume (when available). */
  resumedApprovalIds: Annotation<string[]>({
    reducer: (_left, right) => right,
    default: () => [],
  }),
  /** Full batch FileChange identities supplied on resume (when available). */
  resumedFileChangeIds: Annotation<string[]>({
    reducer: (_left, right) => right,
    default: () => [],
  }),
  executionStatus: Annotation<AgentExecutionStatus>({
    reducer: (_left, right) => right,
    default: () => 'PENDING',
  }),
  errors: Annotation<string[]>({
    reducer: (left, right) => left.concat(right),
    default: () => [],
  }),
  steps: Annotation<AgentRunStepSummary[]>({
    reducer: (left, right) => left.concat(right),
    default: () => [],
  }),
  supervisorNotes: Annotation<string | null>({
    reducer: (_left, right) => right,
    default: () => null,
  }),
});
