import {
  BadGatewayException,
  BadRequestException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import {
  AgentRunStatus,
  AgentStepStatus,
  Prisma,
  ProposalPersistenceStatus,
  TaskStatus,
} from '@prisma/client';
import {
  firstProposedFileChange,
  isAgentWorkflowResponse,
  parseProposalBatchRecoveryAudit,
  parseStartAgentRunRequest,
  parseUpsertAgentRunActivityStepsRequest,
  resolveProposedFileChanges,
  type AgentRunResult,
  type AgentRunStepSummary,
  type AgentWorkflowResponse,
  type UpsertAgentRunActivityStepsResponse,
} from '@devpilot/shared-types';
import { AiEngineClient } from '../ai-engine/ai-engine.client';
import { loadApiEnv } from '../config/env';
import { PrismaService } from '../prisma/prisma.service';

@Injectable()
export class AgentRunsService {
  /** In-flight background workflows — used by unit tests and to avoid duplicate work. */
  private readonly backgroundRuns = new Map<string, Promise<void>>();

  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(AiEngineClient) private readonly aiEngine: AiEngineClient,
  ) {}

  /**
   * Create the AgentRun immediately and return RUNNING so the UI can poll live steps.
   * The LangGraph workflow continues in the background; failures are persisted on the run.
   */
  async startRun(workspaceId: string, rawBody: unknown): Promise<AgentRunResult> {
    let taskText: string;
    try {
      ({ task: taskText } = parseStartAgentRunRequest(rawBody));
    } catch (error: unknown) {
      throw new BadRequestException(error instanceof Error ? error.message : 'Invalid request');
    }

    const workspace = await this.prisma.workspace.findUnique({
      where: { id: workspaceId },
      select: { id: true, projectId: true },
    });
    if (!workspace) {
      throw new NotFoundException(`Workspace not found: ${workspaceId}`);
    }

    const env = loadApiEnv();
    const startedAt = new Date();

    const task = await this.prisma.task.create({
      data: {
        projectId: workspace.projectId,
        workspaceId: workspace.id,
        title: taskText.length > 120 ? `${taskText.slice(0, 117)}...` : taskText,
        description: taskText,
        status: TaskStatus.IN_PROGRESS,
      },
    });

    const agentRun = await this.prisma.agentRun.create({
      data: {
        taskId: task.id,
        status: AgentRunStatus.RUNNING,
        startedAt,
      },
    });

    const background = this.executeWorkflowInBackground({
      agentRunId: agentRun.id,
      taskId: task.id,
      projectId: workspace.projectId,
      workspaceId,
      taskText,
      nestApiBaseUrl: env.PUBLIC_API_BASE_URL,
    });
    this.backgroundRuns.set(agentRun.id, background);
    void background.finally(() => {
      this.backgroundRuns.delete(agentRun.id);
    });

    return {
      executionId: agentRun.id,
      workspaceId,
      status: 'RUNNING',
      userTask: taskText,
      analysis: null,
      implementationPlan: null,
      reviewFeedback: null,
      reviewApproved: false,
      revisionCount: 0,
      actionableTasks: [],
      relevantCodeChunks: [],
      proposedFileChanges: [],
      proposedFileChange: null,
      steps: [],
      errors: [],
      startedAt: startedAt.toISOString(),
      completedAt: null,
      proposalRecoveryAudit: null,
    };
  }

  /** Await background workflow completion (unit tests). */
  waitForBackgroundRun(executionId: string): Promise<void> {
    return this.backgroundRuns.get(executionId) ?? Promise.resolve();
  }

  /**
   * Upsert live workflow steps while LangGraph is still running.
   * Does not change AgentRun status — finalization still goes through persistWorkflowResult.
   */
  async upsertActivitySteps(
    workspaceId: string,
    executionId: string,
    rawBody: unknown,
  ): Promise<UpsertAgentRunActivityStepsResponse> {
    let steps: AgentRunStepSummary[];
    try {
      ({ steps } = parseUpsertAgentRunActivityStepsRequest(rawBody));
    } catch (error: unknown) {
      throw new BadRequestException(error instanceof Error ? error.message : 'Invalid request');
    }

    const workspace = await this.prisma.workspace.findUnique({
      where: { id: workspaceId },
      select: { id: true },
    });
    if (!workspace) {
      throw new NotFoundException(`Workspace not found: ${workspaceId}`);
    }

    const run = await this.prisma.agentRun.findUnique({
      where: { id: executionId },
      include: { task: { select: { workspaceId: true } } },
    });
    if (!run || run.task?.workspaceId !== workspaceId) {
      throw new NotFoundException(`Agent run not found: ${executionId}`);
    }

    // Only accept live step updates while the run is actively executing.
    if (run.status !== AgentRunStatus.RUNNING && run.status !== AgentRunStatus.PENDING) {
      return { executionId, upserted: 0 };
    }

    await this.prisma.$transaction(async (tx) => {
      for (const step of steps) {
        await upsertAgentStep(tx, executionId, step);
      }
    });

    return { executionId, upserted: steps.length };
  }

  private async executeWorkflowInBackground(input: {
    agentRunId: string;
    taskId: string;
    projectId: string;
    workspaceId: string;
    taskText: string;
    nestApiBaseUrl: string;
  }): Promise<void> {
    try {
      const workflow = await this.aiEngine.runAgentPlan({
        executionId: input.agentRunId,
        workspaceId: input.workspaceId,
        task: input.taskText,
        nestApiBaseUrl: input.nestApiBaseUrl,
      });

      await this.persistWorkflowResult(
        input.agentRunId,
        input.taskId,
        input.projectId,
        input.workspaceId,
        workflow,
      );
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : 'Agent run failed';
      // If proposals were partially persisted before the AI-engine/Nest failure, mark the
      // durable lifecycle INCOMPLETE so approve/apply/resume stay blocked (C4A).
      const current = await this.prisma.agentRun.findUnique({
        where: { id: input.agentRunId },
        select: {
          proposalPersistenceStatus: true,
          proposalIntendedCount: true,
          proposalPersistedCount: true,
        },
      });
      const markIncomplete =
        current?.proposalPersistenceStatus === ProposalPersistenceStatus.IN_PROGRESS;

      await this.prisma.agentRun.update({
        where: { id: input.agentRunId },
        data: {
          status: AgentRunStatus.FAILED,
          error: message,
          completedAt: new Date(),
          ...(markIncomplete
            ? { proposalPersistenceStatus: ProposalPersistenceStatus.INCOMPLETE }
            : {}),
        },
      });
      await this.prisma.task.update({
        where: { id: input.taskId },
        data: { status: TaskStatus.BLOCKED },
      });

      // Background failures are persisted on the AgentRun; surface via getRun polling.
      console.error(
        JSON.stringify({
          event: 'agent_run_background_failed',
          executionId: input.agentRunId,
          workspaceId: input.workspaceId,
          message,
        }),
      );
    }
  }

  async getRun(workspaceId: string, executionId: string): Promise<AgentRunResult> {
    const workspace = await this.prisma.workspace.findUnique({
      where: { id: workspaceId },
      select: { id: true },
    });
    if (!workspace) {
      throw new NotFoundException(`Workspace not found: ${workspaceId}`);
    }

    const run = await this.prisma.agentRun.findUnique({
      where: { id: executionId },
      include: {
        task: true,
        steps: { orderBy: { stepIndex: 'asc' } },
      },
    });
    if (!run || run.task?.workspaceId !== workspaceId) {
      throw new NotFoundException(`Agent run not found: ${executionId}`);
    }

    const proposalRecoveryAudit = parseProposalBatchRecoveryAudit(
      (run as { proposalRecoveryAudit?: unknown }).proposalRecoveryAudit,
    );

    const liveSteps = run.steps.map((step) => ({
      stepIndex: step.stepIndex,
      type: step.type,
      name: step.name ?? step.type,
      status: mapStepStatus(step.status),
      ...(step.error ? { error: step.error } : {}),
      ...(step.output && typeof step.output === 'object' && !Array.isArray(step.output)
        ? { output: step.output as Record<string, unknown> }
        : {}),
    }));

    // While RUNNING/PENDING, always surface live DB steps (activity upserts) — never a stale snapshot.
    if (run.status === AgentRunStatus.RUNNING || run.status === AgentRunStatus.PENDING) {
      return {
        executionId: run.id,
        workspaceId,
        status: mapDbStatus(run.status, run.error),
        userTask: run.task?.description ?? run.task?.title ?? '',
        analysis: null,
        implementationPlan: null,
        reviewFeedback: null,
        reviewApproved: false,
        revisionCount: 0,
        actionableTasks: [],
        relevantCodeChunks: [],
        proposedFileChanges: [],
        proposedFileChange: null,
        steps: liveSteps,
        errors: run.error ? [run.error] : [],
        startedAt: run.startedAt.toISOString(),
        completedAt: run.completedAt?.toISOString() ?? null,
        proposalRecoveryAudit,
      };
    }

    const snapshotStep = [...run.steps]
      .reverse()
      .find((step) => step.type === 'final' || step.type === 'awaiting_human');
    const snapshot =
      snapshotStep?.output && typeof snapshotStep.output === 'object' && !Array.isArray(snapshotStep.output)
        ? (snapshotStep.output as Record<string, unknown>)
        : null;

    if (snapshot && isAgentWorkflowResponse(snapshot)) {
      const proposedFileChanges = resolveProposedFileChanges(
        snapshot.proposedFileChanges,
        snapshot.proposedFileChange,
      );
      return {
        ...snapshot,
        status: mapDbStatus(run.status, run.error),
        proposedFileChanges,
        proposedFileChange:
          snapshot.proposedFileChange ?? firstProposedFileChange(proposedFileChanges),
        startedAt: run.startedAt.toISOString(),
        completedAt: run.completedAt?.toISOString() ?? null,
        proposalRecoveryAudit,
      };
    }

    return {
      executionId: run.id,
      workspaceId,
      status: mapDbStatus(run.status, run.error),
      userTask: run.task?.description ?? run.task?.title ?? '',
      analysis: null,
      implementationPlan: null,
      reviewFeedback: null,
      reviewApproved: false,
      revisionCount: 0,
      actionableTasks: [],
      relevantCodeChunks: [],
      proposedFileChanges: [],
      proposedFileChange: null,
      steps: liveSteps,
      errors: run.error ? [run.error] : [],
      startedAt: run.startedAt.toISOString(),
      completedAt: run.completedAt?.toISOString() ?? null,
      proposalRecoveryAudit,
    };
  }

  private async persistWorkflowResult(
    agentRunId: string,
    parentTaskId: string,
    projectId: string,
    workspaceId: string,
    workflow: AgentWorkflowResponse,
  ): Promise<void> {
    if (!isAgentWorkflowResponse(workflow)) {
      throw new BadGatewayException('AI engine returned an invalid agent workflow payload');
    }

    const succeeded = workflow.status === 'SUCCEEDED';
    const failed =
      workflow.status === 'FAILED' ||
      workflow.status === 'DEPENDENCY_UNAVAILABLE' ||
      workflow.status === 'CANCELLED';

    await this.prisma.$transaction(async (tx) => {
      const current = await tx.agentRun.findUnique({
        where: { id: agentRunId },
        select: {
          proposalPersistenceStatus: true,
          proposalIntendedCount: true,
          proposalPersistedCount: true,
        },
      });
      if (!current) {
        throw new NotFoundException(`Agent run not found: ${agentRunId}`);
      }

      // Reconcile durable proposal lifecycle with the verified AgentRun counters —
      // never mark COMPLETE merely because currently stored Approval rows happen to match.
      const lifecycleUpdate = reconcileProposalPersistenceLifecycle({
        workflowStatus: workflow.status,
        currentStatus: current.proposalPersistenceStatus,
        intendedCount: current.proposalIntendedCount,
        persistedCount: current.proposalPersistedCount,
      });

      // WAITING_APPROVAL is only durable/actionable when the proposal batch is COMPLETE.
      // NONE / IN_PROGRESS / INCOMPLETE at this boundary are not left as actionable waits.
      const awaitingHuman =
        workflow.status === 'WAITING_APPROVAL' &&
        lifecycleUpdate.proposalPersistenceStatus === ProposalPersistenceStatus.COMPLETE;
      const unresolvedWaiting =
        workflow.status === 'WAITING_APPROVAL' &&
        lifecycleUpdate.proposalPersistenceStatus !== ProposalPersistenceStatus.COMPLETE;

      const dbStatus = unresolvedWaiting
        ? AgentRunStatus.FAILED
        : mapWorkflowStatusToDb(workflow.status);

      for (const step of workflow.steps) {
        const output: Record<string, unknown> = { ...(step.output ?? {}) };
        if (step.type === 'final' || step.type === 'awaiting_human') {
          // Persist compact workflow snapshot (no large code bodies).
          // awaiting_human covers the durable interrupt pause before finalize.
          const proposedFileChanges = resolveProposedFileChanges(
            workflow.proposedFileChanges,
            workflow.proposedFileChange,
          );
          Object.assign(output, {
            executionId: workflow.executionId,
            workspaceId: workflow.workspaceId,
            status: unresolvedWaiting ? 'FAILED' : workflow.status,
            userTask: workflow.userTask,
            analysis: workflow.analysis,
            implementationPlan: workflow.implementationPlan,
            reviewFeedback: workflow.reviewFeedback,
            reviewApproved: workflow.reviewApproved,
            revisionCount: workflow.revisionCount,
            actionableTasks: workflow.actionableTasks,
            relevantCodeChunks: workflow.relevantCodeChunks,
            proposedFileChanges,
            proposedFileChange:
              workflow.proposedFileChange ?? firstProposedFileChange(proposedFileChanges),
            steps: workflow.steps,
            errors: unresolvedWaiting
              ? [
                  ...workflow.errors,
                  'Proposal batch was not COMPLETE at workflow-result persistence; approval actions remain blocked',
                ]
              : workflow.errors,
            proposalPersistence: {
              status: lifecycleUpdate.proposalPersistenceStatus,
              intendedCount: current.proposalIntendedCount,
              persistedCount: current.proposalPersistedCount,
            },
          });
        }

        await upsertAgentStep(tx, agentRunId, {
          ...step,
          output,
        });
      }

      for (const item of workflow.actionableTasks) {
        await tx.task.create({
          data: {
            projectId,
            workspaceId,
            title: item.title,
            description: `${item.description}\n\nValidation: ${item.validation}`,
            status: TaskStatus.TODO,
          },
        });
      }

      // COMPLETE transition is atomic with this workflow-result write. If the transaction
      // fails, lifecycle stays IN_PROGRESS and approval actions remain blocked.
      await tx.agentRun.update({
        where: { id: agentRunId },
        data: {
          status: dbStatus,
          error:
            succeeded || awaitingHuman
              ? null
              : unresolvedWaiting
                ? 'Proposal batch was not COMPLETE at workflow-result persistence; approval actions remain blocked'
                : (workflow.errors[0] ?? workflow.status),
          // Human approval still pending — do not mark the run complete.
          completedAt: awaitingHuman ? null : new Date(),
          ...lifecycleUpdate,
        },
      });

      await tx.task.update({
        where: { id: parentTaskId },
        data: {
          status: awaitingHuman
            ? TaskStatus.IN_PROGRESS
            : succeeded
              ? TaskStatus.DONE
              : failed || unresolvedWaiting
                ? TaskStatus.BLOCKED
                : TaskStatus.IN_PROGRESS,
        },
      });
    });
  }
}

/**
 * Decide the durable proposalPersistenceStatus transition for a workflow result.
 * COMPLETE only when the intended batch was fully persisted (persisted === intended > 0).
 * Partial / interrupted batches become INCOMPLETE. No-proposal runs stay NONE.
 */
function reconcileProposalPersistenceLifecycle(input: {
  workflowStatus: AgentWorkflowResponse['status'];
  currentStatus: ProposalPersistenceStatus;
  intendedCount: number | null;
  persistedCount: number;
}): { proposalPersistenceStatus: ProposalPersistenceStatus } {
  const { workflowStatus, currentStatus, intendedCount, persistedCount } = input;

  if (currentStatus === ProposalPersistenceStatus.NONE) {
    return { proposalPersistenceStatus: ProposalPersistenceStatus.NONE };
  }

  if (currentStatus === ProposalPersistenceStatus.COMPLETE) {
    return { proposalPersistenceStatus: ProposalPersistenceStatus.COMPLETE };
  }

  if (currentStatus === ProposalPersistenceStatus.INCOMPLETE) {
    return { proposalPersistenceStatus: ProposalPersistenceStatus.INCOMPLETE };
  }

  // IN_PROGRESS
  const countsMatch =
    intendedCount != null &&
    intendedCount > 0 &&
    persistedCount === intendedCount;

  if (workflowStatus === 'WAITING_APPROVAL' && countsMatch) {
    return { proposalPersistenceStatus: ProposalPersistenceStatus.COMPLETE };
  }

  if (
    workflowStatus === 'FAILED' ||
    workflowStatus === 'DEPENDENCY_UNAVAILABLE' ||
    workflowStatus === 'CANCELLED' ||
    workflowStatus === 'WAITING_APPROVAL'
  ) {
    // WAITING_APPROVAL with mismatched counts, or any failure: do not leave an
    // actionable incomplete batch. Preserve intended/persisted counts on the row.
    return { proposalPersistenceStatus: ProposalPersistenceStatus.INCOMPLETE };
  }

  // SUCCEEDED / RUNNING / PENDING with an open IN_PROGRESS batch is inconsistent —
  // treat as incomplete so approval APIs stay blocked.
  if (persistedCount > 0 || intendedCount != null) {
    return { proposalPersistenceStatus: ProposalPersistenceStatus.INCOMPLETE };
  }

  return { proposalPersistenceStatus: ProposalPersistenceStatus.NONE };
}

function mapWorkflowStatusToDb(status: AgentWorkflowResponse['status']): AgentRunStatus {
  switch (status) {
    case 'SUCCEEDED':
      return AgentRunStatus.SUCCEEDED;
    case 'WAITING_APPROVAL':
      return AgentRunStatus.WAITING_APPROVAL;
    case 'CANCELLED':
      return AgentRunStatus.CANCELLED;
    case 'RUNNING':
    case 'PENDING':
      return AgentRunStatus.RUNNING;
    case 'FAILED':
    case 'DEPENDENCY_UNAVAILABLE':
    default:
      return AgentRunStatus.FAILED;
  }
}

function mapIncomingStepStatus(status: string): AgentStepStatus {
  switch (status) {
    case 'PENDING':
      return AgentStepStatus.PENDING;
    case 'RUNNING':
      return AgentStepStatus.RUNNING;
    case 'SUCCEEDED':
      return AgentStepStatus.SUCCEEDED;
    case 'SKIPPED':
      return AgentStepStatus.SKIPPED;
    case 'FAILED':
    default:
      return AgentStepStatus.FAILED;
  }
}

function mapStepStatus(
  status: AgentStepStatus,
): AgentRunStepSummary['status'] {
  if (status === AgentStepStatus.PENDING) return 'PENDING';
  if (status === AgentStepStatus.RUNNING) return 'RUNNING';
  if (status === AgentStepStatus.SUCCEEDED) return 'SUCCEEDED';
  if (status === AgentStepStatus.SKIPPED) return 'SKIPPED';
  return 'FAILED';
}

type StepTx = {
  agentStep: {
    upsert: (args: {
      where: { agentRunId_stepIndex: { agentRunId: string; stepIndex: number } };
      create: {
        agentRunId: string;
        stepIndex: number;
        type: string;
        name: string | null;
        status: AgentStepStatus;
        error: string | null;
        input: typeof Prisma.JsonNull;
        output: Prisma.InputJsonValue;
      };
      update: {
        type: string;
        name: string | null;
        status: AgentStepStatus;
        error: string | null;
        output: Prisma.InputJsonValue;
      };
    }) => Promise<unknown>;
  };
};

async function upsertAgentStep(
  tx: StepTx,
  agentRunId: string,
  step: AgentRunStepSummary,
): Promise<void> {
  const output = (step.output ?? Prisma.JsonNull) as Prisma.InputJsonValue;
  await tx.agentStep.upsert({
    where: {
      agentRunId_stepIndex: { agentRunId, stepIndex: step.stepIndex },
    },
    create: {
      agentRunId,
      stepIndex: step.stepIndex,
      type: step.type,
      name: step.name,
      status: mapIncomingStepStatus(step.status),
      error: step.error ?? null,
      input: Prisma.JsonNull,
      output,
    },
    update: {
      type: step.type,
      name: step.name,
      status: mapIncomingStepStatus(step.status),
      error: step.error ?? null,
      output,
    },
  });
}

function mapDbStatus(
  status: AgentRunStatus,
  error: string | null,
): AgentRunResult['status'] {
  if (status === AgentRunStatus.SUCCEEDED) return 'SUCCEEDED';
  if (status === AgentRunStatus.WAITING_APPROVAL) return 'WAITING_APPROVAL';
  if (status === AgentRunStatus.CANCELLED) return 'CANCELLED';
  if (error && /rate limit|unavailable|dependency/i.test(error)) {
    return 'DEPENDENCY_UNAVAILABLE';
  }
  if (status === AgentRunStatus.RUNNING || status === AgentRunStatus.PENDING) return 'RUNNING';
  return 'FAILED';
}
