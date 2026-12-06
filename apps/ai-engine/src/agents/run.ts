import {
  firstProposedFileChange,
  resolveProposedFileChanges,
  type AgentWorkflowRequest,
  type AgentWorkflowResponse,
} from '@devpilot/shared-types';
import { Command, isInterrupted, type BaseCheckpointSaver } from '@langchain/langgraph';
import { createTextGenerationProvider } from '../providers/create-provider';
import type { AiEngineEnv } from '../config/env';
import type { TextGenerationProvider } from '../providers/types';
import { getDurableCheckpointer, threadConfig } from './checkpointer';
import { buildAgentPlanningGraph, createAgentDeps } from './graph';
import type { HumanApprovalResumePayload } from './nodes';
import {
  defaultNestFileProposeClient,
  type NestFileProposeClient,
} from './nest-file-propose';
import { defaultNestSearchClient, type NestSearchClient } from './nest-search';
import type { AgentGraphState } from './state';

export interface RunAgentWorkflowOptions {
  env: AiEngineEnv;
  request: AgentWorkflowRequest;
  llm?: TextGenerationProvider;
  search?: NestSearchClient;
  propose?: NestFileProposeClient;
  /** Override durable checkpointer (tests). */
  checkpointer?: BaseCheckpointSaver;
  /** Override live activity reporter (tests may no-op). */
  activity?: import('./nest-activity').NestActivityClient;
}

export interface ResumeAgentWorkflowRequest {
  executionId: string;
  workspaceId: string;
  approvalId: string;
  fileChangeId?: string;
  approvalIds?: string[];
  fileChangeIds?: string[];
  appliedAt?: string;
  /** Explicit continuation action — approve/apply must not imply resume. */
  action: 'continue_after_apply';
  nestApiBaseUrl: string;
}

export interface ResumeAgentWorkflowOptions {
  env: AiEngineEnv;
  request: ResumeAgentWorkflowRequest;
  llm?: TextGenerationProvider;
  search?: NestSearchClient;
  propose?: NestFileProposeClient;
  checkpointer?: BaseCheckpointSaver;
  /** Override live activity reporter (tests may no-op). */
  activity?: import('./nest-activity').NestActivityClient;
}

function toWorkflowResponse(state: AgentGraphState): AgentWorkflowResponse {
  const proposedFileChanges = resolveProposedFileChanges(
    state.proposedFileChanges,
    state.proposedFileChange,
  );
  return {
    executionId: state.executionId,
    workspaceId: state.workspaceId,
    status: state.executionStatus,
    userTask: state.userTask,
    analysis: state.analysis,
    implementationPlan: state.implementationPlan,
    reviewFeedback: state.reviewFeedback,
    reviewApproved: state.reviewApproved,
    revisionCount: state.revisionCount,
    actionableTasks: state.actionableTasks,
    relevantCodeChunks: state.relevantCodeChunks,
    proposedFileChanges,
    // Compatibility: first array item for Nest/single-file consumers.
    proposedFileChange: state.proposedFileChange ?? firstProposedFileChange(proposedFileChanges),
    steps: state.steps,
    errors: state.errors,
  };
}

function withAwaitingHumanStep(state: AgentGraphState): AgentWorkflowResponse {
  const response = toWorkflowResponse(state);
  const proposals = resolveProposedFileChanges(
    state.proposedFileChanges,
    state.proposedFileChange,
  );
  const first = state.proposedFileChange ?? firstProposedFileChange(proposals);
  const alreadyLogged = response.steps.some((step) => step.type === 'awaiting_human');
  if (alreadyLogged) {
    return {
      ...response,
      status: 'WAITING_APPROVAL',
    };
  }

  return {
    ...response,
    status: 'WAITING_APPROVAL',
    steps: [
      ...response.steps,
      {
        stepIndex: response.steps.length,
        type: 'awaiting_human',
        name: 'Waiting for Human Approval',
        status: 'SUCCEEDED',
        output: {
          status: 'WAITING_APPROVAL',
          awaitingHumanApproval: true,
          interrupted: true,
          approvalId: first?.approvalId ?? null,
          fileChangeId: first?.fileChangeId ?? null,
          filePath: first?.filePath ?? null,
          changeType: first?.changeType ?? null,
          approvalIds: proposals.map((item) => item.approvalId),
          fileChangeIds: proposals.map((item) => item.fileChangeId),
          proposedFileChanges: proposals,
          fileCount: proposals.length,
        },
      },
    ],
  };
}

async function resolveCheckpointer(
  env: AiEngineEnv,
  override?: BaseCheckpointSaver,
): Promise<BaseCheckpointSaver> {
  if (override) return override;
  return getDurableCheckpointer(env);
}

export async function runAgentWorkflow(
  options: RunAgentWorkflowOptions,
): Promise<AgentWorkflowResponse> {
  const llm = options.llm ?? createTextGenerationProvider(options.env);
  const search = options.search ?? defaultNestSearchClient;
  const propose = options.propose ?? defaultNestFileProposeClient;
  const checkpointer = await resolveCheckpointer(options.env, options.checkpointer);
  const graph = buildAgentPlanningGraph(
    createAgentDeps(llm, search, propose, options.env.AGENT_MAX_PROPOSED_FILES_PER_RUN),
    { checkpointer, activity: options.activity },
  );

  const maxRevisions = options.request.maxRevisions ?? options.env.AGENT_MAX_REVIEW_REVISIONS;
  const config = threadConfig(options.request.executionId);

  const finalState = await graph.invoke(
    {
      executionId: options.request.executionId,
      workspaceId: options.request.workspaceId,
      userTask: options.request.task,
      nestApiBaseUrl: options.request.nestApiBaseUrl,
      maxRevisions,
      relevantCodeChunks: [],
      retrievedFileInventory: [],
      allowedFilePaths: null,
      hasExplicitFileAllowlist: false,
      taskConstraintNotes: [],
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
      executionStatus: 'PENDING',
      errors: [],
      steps: [],
      supervisorNotes: null,
    },
    config,
  );

  console.info(
    JSON.stringify({
      event: 'langgraph_checkpoint_created',
      executionId: options.request.executionId,
      workspaceId: options.request.workspaceId,
      threadId: options.request.executionId,
    }),
  );

  if (isInterrupted(finalState)) {
    const interrupted = finalState as AgentGraphState;
    const proposals = resolveProposedFileChanges(
      interrupted.proposedFileChanges,
      interrupted.proposedFileChange,
    );
    console.info(
      JSON.stringify({
        event: 'langgraph_workflow_paused_for_human_approval',
        executionId: options.request.executionId,
        workspaceId: options.request.workspaceId,
        approvalId: interrupted.proposedFileChange?.approvalId ?? proposals[0]?.approvalId ?? null,
        approvalIds: proposals.map((item) => item.approvalId),
        fileChangeIds: proposals.map((item) => item.fileChangeId),
        fileCount: proposals.length,
      }),
    );
    return withAwaitingHumanStep(interrupted);
  }

  return toWorkflowResponse(finalState as AgentGraphState);
}

export async function resumeAgentWorkflow(
  options: ResumeAgentWorkflowOptions,
): Promise<AgentWorkflowResponse> {
  const { request } = options;

  console.info(
    JSON.stringify({
      event: 'langgraph_resume_requested',
      executionId: request.executionId,
      workspaceId: request.workspaceId,
      approvalId: request.approvalId,
      action: request.action,
    }),
  );

  if (request.action !== 'continue_after_apply') {
    console.info(
      JSON.stringify({
        event: 'langgraph_resume_rejected',
        reason: 'invalid_action',
        executionId: request.executionId,
        workspaceId: request.workspaceId,
      }),
    );
    throw new Error('Resume action must be continue_after_apply');
  }

  const llm = options.llm ?? createTextGenerationProvider(options.env);
  const search = options.search ?? defaultNestSearchClient;
  const propose = options.propose ?? defaultNestFileProposeClient;
  const checkpointer = await resolveCheckpointer(options.env, options.checkpointer);
  const graph = buildAgentPlanningGraph(
    createAgentDeps(llm, search, propose, options.env.AGENT_MAX_PROPOSED_FILES_PER_RUN),
    { checkpointer, activity: options.activity },
  );
  const config = threadConfig(request.executionId);

  const existing = await graph.getState(config);
  if (!existing.values || Object.keys(existing.values).length === 0) {
    console.info(
      JSON.stringify({
        event: 'langgraph_resume_rejected',
        reason: 'checkpoint_missing',
        executionId: request.executionId,
        workspaceId: request.workspaceId,
      }),
    );
    throw new Error(
      `No LangGraph checkpoint found for executionId ${request.executionId}. ` +
        'Resume is recoverable: the AgentRun was not completed; diagnose or restore the checkpoint before retrying. ' +
        'A new graph execution from START will not be created.',
    );
  }

  const values = existing.values as Partial<AgentGraphState>;
  if (values.executionId && values.executionId !== request.executionId) {
    console.info(
      JSON.stringify({
        event: 'langgraph_resume_rejected',
        reason: 'execution_id_mismatch',
        executionId: request.executionId,
        workspaceId: request.workspaceId,
      }),
    );
    throw new Error('executionId does not match the checkpointed execution');
  }
  if (values.workspaceId && values.workspaceId !== request.workspaceId) {
    console.info(
      JSON.stringify({
        event: 'langgraph_resume_rejected',
        reason: 'workspace_mismatch',
        executionId: request.executionId,
        workspaceId: request.workspaceId,
      }),
    );
    throw new Error('workspaceId does not match the checkpointed execution');
  }

  const terminal = values.executionStatus;
  if (terminal === 'SUCCEEDED' || terminal === 'FAILED' || terminal === 'CANCELLED') {
    console.info(
      JSON.stringify({
        event: 'langgraph_resume_rejected',
        reason: 'execution_terminal',
        executionId: request.executionId,
        workspaceId: request.workspaceId,
        executionStatus: terminal,
      }),
    );
    throw new Error(`Cannot resume agent run in status ${terminal}`);
  }

  if (values.executionStatus !== 'WAITING_APPROVAL') {
    console.info(
      JSON.stringify({
        event: 'langgraph_resume_rejected',
        reason: 'not_waiting_approval',
        executionId: request.executionId,
        workspaceId: request.workspaceId,
        executionStatus: values.executionStatus ?? null,
      }),
    );
    throw new Error(
      `Cannot resume agent run unless WAITING_APPROVAL (current: ${values.executionStatus ?? 'unknown'})`,
    );
  }

  const resumePayload: HumanApprovalResumePayload = {
    action: 'continue_after_apply',
    approvalId: request.approvalId,
    ...(request.fileChangeId ? { fileChangeId: request.fileChangeId } : {}),
    ...(request.approvalIds?.length ? { approvalIds: request.approvalIds } : {}),
    ...(request.fileChangeIds?.length ? { fileChangeIds: request.fileChangeIds } : {}),
    ...(request.appliedAt ? { appliedAt: request.appliedAt } : {}),
  };

  const finalState = await graph.invoke(new Command({ resume: resumePayload }), config);

  console.info(
    JSON.stringify({
      event: 'langgraph_checkpoint_resumed',
      executionId: request.executionId,
      workspaceId: request.workspaceId,
      approvalId: request.approvalId,
    }),
  );

  if (isInterrupted(finalState)) {
    console.info(
      JSON.stringify({
        event: 'langgraph_resume_rejected',
        reason: 'still_interrupted',
        executionId: request.executionId,
        workspaceId: request.workspaceId,
      }),
    );
    throw new Error('LangGraph resume completed but the graph is still interrupted');
  }

  return toWorkflowResponse(finalState as AgentGraphState);
}
