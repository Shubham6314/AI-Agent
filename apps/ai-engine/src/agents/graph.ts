import {
  AGENT_MAX_PROPOSED_FILES_PER_RUN,
  type AgentRunStepSummary,
} from '@devpilot/shared-types';
import { END, START, StateGraph, type BaseCheckpointSaver } from '@langchain/langgraph';
import type { TextGenerationProvider } from '../providers/types';
import {
  createAnalysisNode,
  createBreakdownNode,
  createFinalizeNode,
  createPlanningNode,
  createPostApprovalNode,
  createReviewNode,
  createSupervisorNode,
  createWaitForHumanApprovalNode,
  routeAfterPropose,
  routeAfterReview,
  type AgentNodeDeps,
} from './nodes';
import {
  defaultNestActivityClient,
  type NestActivityClient,
} from './nest-activity';
import {
  defaultNestFileProposeClient,
  type NestFileProposeClient,
} from './nest-file-propose';
import type { NestSearchClient } from './nest-search';
import { createProposeFileChangeNode } from './propose-file-change';
import { AgentStateAnnotation, type AgentGraphState, type AgentGraphUpdate } from './state';

export interface BuildAgentPlanningGraphOptions {
  /**
   * Durable checkpointer required for human-approval pause/resume.
   * Production uses PostgresSaver; tests may inject MemorySaver.
   */
  checkpointer: BaseCheckpointSaver;
  /** Optional live activity reporter (defaults to Nest HTTP client). */
  activity?: NestActivityClient;
}

type NodeFn = (state: AgentGraphState) => Promise<AgentGraphUpdate>;

const NODE_ACTIVITY: Record<string, { type: string; name: string }> = {
  supervisorNode: { type: 'supervisor', name: 'Supervisor' },
  analysisNode: { type: 'analysis', name: 'Codebase Analysis' },
  planningNode: { type: 'planning', name: 'Planning' },
  reviewNode: { type: 'review', name: 'Review' },
  breakdownNode: { type: 'breakdown', name: 'Task Breakdown' },
  proposeFileChangeNode: { type: 'file_propose', name: 'File Change Proposal' },
  waitForHumanApprovalNode: { type: 'awaiting_human', name: 'Waiting for Human Approval' },
  postApprovalNode: { type: 'post_approval', name: 'Post Approval Continuation' },
  finalizeNode: { type: 'final', name: 'Final Result' },
};

/**
 * Wrap a graph node to report RUNNING → terminal steps without changing decision logic.
 */
function withActivityReporting(
  nodeKey: string,
  nodeFn: NodeFn,
  activity: NestActivityClient,
): NodeFn {
  const meta = NODE_ACTIVITY[nodeKey];
  if (!meta) return nodeFn;

  return async (state) => {
    const runningStep: AgentRunStepSummary = {
      stepIndex: state.steps.length,
      type: meta.type,
      name: meta.name,
      status: 'RUNNING',
    };
    await activity.reportSteps(
      state.nestApiBaseUrl,
      state.workspaceId,
      state.executionId,
      [runningStep],
    );

    const update = await nodeFn(state);
    const reported = Array.isArray(update.steps) ? update.steps : [];
    if (reported.length > 0) {
      await activity.reportSteps(
        state.nestApiBaseUrl,
        state.workspaceId,
        state.executionId,
        reported as AgentRunStepSummary[],
      );
    }
    return update;
  };
}

export function buildAgentPlanningGraph(
  deps: AgentNodeDeps,
  options: BuildAgentPlanningGraphOptions,
) {
  const activity = options.activity ?? defaultNestActivityClient;
  const wrap = (key: string, fn: NodeFn): NodeFn => withActivityReporting(key, fn, activity);

  // Node names must not collide with AgentStateAnnotation channel keys.
  const graph = new StateGraph(AgentStateAnnotation)
    .addNode('supervisorNode', wrap('supervisorNode', createSupervisorNode(deps)))
    .addNode('analysisNode', wrap('analysisNode', createAnalysisNode(deps)))
    .addNode('planningNode', wrap('planningNode', createPlanningNode(deps)))
    .addNode('reviewNode', wrap('reviewNode', createReviewNode(deps)))
    .addNode('breakdownNode', wrap('breakdownNode', createBreakdownNode(deps)))
    .addNode(
      'proposeFileChangeNode',
      wrap(
        'proposeFileChangeNode',
        createProposeFileChangeNode({
          llm: deps.llm,
          propose: deps.propose,
          maxProposedFilesPerRun: deps.maxProposedFilesPerRun,
        }),
      ),
    )
    .addNode(
      'waitForHumanApprovalNode',
      wrap('waitForHumanApprovalNode', createWaitForHumanApprovalNode()),
    )
    .addNode('postApprovalNode', wrap('postApprovalNode', createPostApprovalNode()))
    .addNode('finalizeNode', wrap('finalizeNode', createFinalizeNode()))
    .addEdge(START, 'supervisorNode')
    .addEdge('supervisorNode', 'analysisNode')
    .addEdge('analysisNode', 'planningNode')
    .addEdge('planningNode', 'reviewNode')
    .addConditionalEdges('reviewNode', routeAfterReview, {
      planningNode: 'planningNode',
      breakdownNode: 'breakdownNode',
      finalizeNode: 'finalizeNode',
    })
    .addEdge('breakdownNode', 'proposeFileChangeNode')
    .addConditionalEdges('proposeFileChangeNode', routeAfterPropose, {
      waitForHumanApprovalNode: 'waitForHumanApprovalNode',
      finalizeNode: 'finalizeNode',
    })
    .addEdge('waitForHumanApprovalNode', 'postApprovalNode')
    .addEdge('postApprovalNode', 'finalizeNode')
    .addEdge('finalizeNode', END);

  return graph.compile({ checkpointer: options.checkpointer });
}

export function createAgentDeps(
  llm: TextGenerationProvider,
  search: NestSearchClient,
  propose: NestFileProposeClient = defaultNestFileProposeClient,
  maxProposedFilesPerRun: number = AGENT_MAX_PROPOSED_FILES_PER_RUN,
): AgentNodeDeps {
  return { llm, search, propose, maxProposedFilesPerRun };
}
