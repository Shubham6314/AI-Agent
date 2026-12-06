import type {
  AgentExecutionStatus,
  AgentRunResult,
  AgentRunStepStatus,
  AgentRunStepSummary,
} from '@devpilot/shared-types';

/** Display status for a timeline stage (matches product requirements). */
export type ActivityTimelineStatus =
  | 'PENDING'
  | 'RUNNING'
  | 'SUCCEEDED'
  | 'FAILED'
  | 'SKIPPED';

export type ActivityStageType =
  | 'supervisor'
  | 'analysis'
  | 'planning'
  | 'review'
  | 'breakdown'
  | 'file_propose'
  | 'awaiting_human'
  | 'applying_changes'
  | 'post_approval'
  | 'final';

export interface ActivityTimelineStage {
  id: string;
  type: ActivityStageType;
  title: string;
  description: string;
  status: ActivityTimelineStatus;
  stepIndex: number | null;
  error?: string;
  /** True when this stage is the current focus for a live / waiting run. */
  isCurrent: boolean;
}

export interface BuildActivityTimelineOptions {
  /**
   * Local operator action in progress (approve/apply/resume/…).
   * Used to surface Applying Changes / Resuming without inventing LangGraph steps.
   */
  busyAction?: string | null;
}

const STAGE_COPY: Record<
  ActivityStageType,
  { title: string; description: string; runningDescription: string }
> = {
  supervisor: {
    title: 'Supervisor',
    description: 'Understood the task',
    runningDescription: 'Understanding the task…',
  },
  analysis: {
    title: 'Codebase Analysis',
    description: 'Inspected relevant files',
    runningDescription: 'Analyzing project files…',
  },
  planning: {
    title: 'Planning',
    description: 'Prepared an implementation plan',
    runningDescription: 'Preparing the implementation plan…',
  },
  review: {
    title: 'Review',
    description: 'Reviewed the proposed plan',
    runningDescription: 'Reviewing the proposed plan…',
  },
  breakdown: {
    title: 'Task Breakdown',
    description: 'Identified implementation steps',
    runningDescription: 'Thinking through the implementation…',
  },
  file_propose: {
    title: 'File Change Proposal',
    description: 'Generated proposed code changes',
    runningDescription: 'Generating code changes…',
  },
  awaiting_human: {
    title: 'Waiting for Approval',
    description: 'Waiting for your approval',
    runningDescription: 'Waiting for your approval…',
  },
  applying_changes: {
    title: 'Applying Changes',
    description: 'Applied approved changes',
    runningDescription: 'Applying approved changes…',
  },
  post_approval: {
    title: 'Resuming Workflow',
    description: 'Continued the agent workflow',
    runningDescription: 'Continuing the agent workflow…',
  },
  final: {
    title: 'Completed',
    description: 'Finished execution',
    runningDescription: 'Finalizing…',
  },
};

const KNOWN_STEP_TYPES = new Set<string>([
  'supervisor',
  'analysis',
  'planning',
  'review',
  'breakdown',
  'file_propose',
  'awaiting_human',
  'post_approval',
  'final',
]);

function isActivityStageType(value: string): value is ActivityStageType {
  return value in STAGE_COPY;
}

function mapStepType(type: string): ActivityStageType | null {
  if (type === 'awaiting_human') return 'awaiting_human';
  if (isActivityStageType(type) && KNOWN_STEP_TYPES.has(type)) return type;
  return null;
}

function titleForFinal(runStatus: AgentExecutionStatus): string {
  if (runStatus === 'FAILED' || runStatus === 'DEPENDENCY_UNAVAILABLE') return 'Failed';
  if (runStatus === 'CANCELLED') return 'Cancelled';
  if (runStatus === 'WAITING_APPROVAL') return 'Paused for approval';
  if (runStatus === 'SUCCEEDED') return 'Completed';
  return 'Final Result';
}

function descriptionForStatus(
  type: ActivityStageType,
  status: ActivityTimelineStatus,
  runStatus: AgentExecutionStatus,
): string {
  if (type === 'final') {
    if (status === 'FAILED' || runStatus === 'FAILED' || runStatus === 'DEPENDENCY_UNAVAILABLE') {
      return 'Execution failed';
    }
    if (status === 'SKIPPED') return 'Finalization was skipped';
    if (runStatus === 'CANCELLED') return 'Execution was cancelled';
    if (runStatus === 'WAITING_APPROVAL') return 'Workflow paused for human approval';
    if (status === 'RUNNING') return 'Finalizing…';
    return 'Execution finished';
  }
  if (status === 'RUNNING') return STAGE_COPY[type].runningDescription;
  if (status === 'FAILED') return `Failed during: ${STAGE_COPY[type].title.toLowerCase()}`;
  if (status === 'SKIPPED') return 'Skipped for this execution';
  if (status === 'PENDING') return 'Not started';
  return STAGE_COPY[type].description;
}

/**
 * Resolve a persisted step into a timeline status, accounting for run-level state.
 * Waiting-for-approval must not look like the agent is still "thinking".
 */
export function resolveTimelineStepStatus(
  step: AgentRunStepSummary,
  runStatus: AgentExecutionStatus,
): ActivityTimelineStatus {
  const stageType = mapStepType(step.type);

  if (stageType === 'awaiting_human') {
    if (runStatus === 'WAITING_APPROVAL') return 'RUNNING';
    if (runStatus === 'CANCELLED') return 'SKIPPED';
    if (runStatus === 'FAILED' || runStatus === 'DEPENDENCY_UNAVAILABLE') {
      return step.status === 'FAILED' ? 'FAILED' : 'SUCCEEDED';
    }
    // Past the wait (resume completed, or succeeded without staying in wait).
    if (step.status === 'FAILED') return 'FAILED';
    if (step.status === 'SKIPPED') return 'SKIPPED';
    return 'SUCCEEDED';
  }

  if (step.status === 'PENDING') return 'PENDING';
  if (step.status === 'RUNNING') {
    // Never keep a step "RUNNING" after the run left the active execution path.
    if (
      runStatus === 'WAITING_APPROVAL' ||
      runStatus === 'SUCCEEDED' ||
      runStatus === 'FAILED' ||
      runStatus === 'CANCELLED' ||
      runStatus === 'DEPENDENCY_UNAVAILABLE'
    ) {
      if (runStatus === 'FAILED' || runStatus === 'DEPENDENCY_UNAVAILABLE') return 'FAILED';
      if (runStatus === 'CANCELLED') return 'SKIPPED';
      return 'SUCCEEDED';
    }
    return 'RUNNING';
  }
  if (step.status === 'SUCCEEDED') return 'SUCCEEDED';
  if (step.status === 'SKIPPED') return 'SKIPPED';
  return 'FAILED';
}

function busyActionKind(busyAction: string | null | undefined): 'apply' | 'resume' | null {
  if (!busyAction) return null;
  if (busyAction.startsWith('apply:')) return 'apply';
  if (busyAction.startsWith('resume:')) return 'resume';
  return null;
}

function selectCurrentStageId(
  stages: ActivityTimelineStage[],
  runStatus: AgentExecutionStatus,
  busy: 'apply' | 'resume' | null,
): string | null {
  if (busy === 'apply') {
    return stages.find((stage) => stage.type === 'applying_changes')?.id ?? null;
  }
  if (busy === 'resume') {
    return (
      stages.find((stage) => stage.type === 'post_approval' && stage.status === 'RUNNING')?.id ??
      stages.find((stage) => stage.type === 'post_approval')?.id ??
      null
    );
  }

  const running = stages.find((stage) => stage.status === 'RUNNING');
  if (running) return running.id;

  if (runStatus === 'WAITING_APPROVAL') {
    return stages.find((stage) => stage.type === 'awaiting_human')?.id ?? null;
  }

  if (
    runStatus === 'FAILED' ||
    runStatus === 'DEPENDENCY_UNAVAILABLE' ||
    runStatus === 'CANCELLED'
  ) {
    const failed = [...stages].reverse().find((stage) => stage.status === 'FAILED');
    if (failed) return failed.id;
    return stages[stages.length - 1]?.id ?? null;
  }

  if (runStatus === 'SUCCEEDED') {
    return stages.find((stage) => stage.type === 'final')?.id ?? stages[stages.length - 1]?.id ?? null;
  }

  return stages[stages.length - 1]?.id ?? null;
}

/**
 * Build a user-facing activity timeline from persisted workflow steps + run status.
 * Only includes stages that actually appear in the execution (plus local apply/resume).
 */
export function buildActivityTimeline(
  result: Pick<AgentRunResult, 'status' | 'steps' | 'errors'>,
  options: BuildActivityTimelineOptions = {},
): ActivityTimelineStage[] {
  const busy = busyActionKind(options.busyAction);
  const stages: ActivityTimelineStage[] = [];
  const steps = Array.isArray(result.steps) ? result.steps : [];

  for (const step of steps) {
    const type = mapStepType(step.type);
    if (!type) continue;

    const status = resolveTimelineStepStatus(step, result.status);
    const title =
      type === 'final' ? titleForFinal(result.status) : STAGE_COPY[type].title;

    stages.push({
      id: `step-${step.stepIndex}-${type}`,
      type,
      title,
      description: descriptionForStatus(type, status, result.status),
      status,
      stepIndex: step.stepIndex,
      ...(step.error ? { error: step.error } : {}),
      isCurrent: false,
    });
  }

  const hasAwaiting = stages.some((stage) => stage.type === 'awaiting_human');
  const hasPostApproval = stages.some((stage) => stage.type === 'post_approval');
  const hasFinalAfterWait =
    hasAwaiting && stages.some((stage) => stage.type === 'final' && (stage.stepIndex ?? -1) >= 0);

  if (busy === 'apply') {
    stages.push({
      id: 'local-applying-changes',
      type: 'applying_changes',
      title: STAGE_COPY.applying_changes.title,
      description: STAGE_COPY.applying_changes.runningDescription,
      status: 'RUNNING',
      stepIndex: null,
      isCurrent: false,
    });
  } else if (hasAwaiting && (hasPostApproval || hasFinalAfterWait)) {
    // Apply is a Nest-side action between wait and resume — insert once we see continuation.
    const awaitIndex = stages.findIndex((stage) => stage.type === 'awaiting_human');
    if (awaitIndex >= 0) {
      stages.splice(awaitIndex + 1, 0, {
        id: 'derived-applying-changes',
        type: 'applying_changes',
        title: STAGE_COPY.applying_changes.title,
        description: STAGE_COPY.applying_changes.description,
        status: 'SUCCEEDED',
        stepIndex: null,
        isCurrent: false,
      });
    }
  }

  if (busy === 'resume') {
    const existing = stages.find((stage) => stage.type === 'post_approval');
    if (existing) {
      existing.status = 'RUNNING';
      existing.description = STAGE_COPY.post_approval.runningDescription;
    } else {
      stages.push({
        id: 'local-resuming-workflow',
        type: 'post_approval',
        title: STAGE_COPY.post_approval.title,
        description: STAGE_COPY.post_approval.runningDescription,
        status: 'RUNNING',
        stepIndex: null,
        isCurrent: false,
      });
    }
  }

  const currentId = selectCurrentStageId(stages, result.status, busy);
  return stages.map((stage) => ({
    ...stage,
    isCurrent: stage.id === currentId,
  }));
}

/** True when the UI should keep polling getAgentRun for live timeline updates. */
export function shouldPollAgentRun(status: AgentExecutionStatus): boolean {
  return status === 'PENDING' || status === 'RUNNING';
}

export function activityStatusLabel(status: ActivityTimelineStatus): string {
  switch (status) {
    case 'PENDING':
      return 'Pending';
    case 'RUNNING':
      return 'In progress';
    case 'SUCCEEDED':
      return 'Done';
    case 'FAILED':
      return 'Failed';
    case 'SKIPPED':
      return 'Skipped';
    default:
      return status;
  }
}

/** Map raw step status strings for tests / defensive UI. */
export function coerceStepStatus(status: string): AgentRunStepStatus {
  switch (status) {
    case 'PENDING':
    case 'RUNNING':
    case 'SUCCEEDED':
    case 'FAILED':
    case 'SKIPPED':
      return status;
    default:
      return 'FAILED';
  }
}
