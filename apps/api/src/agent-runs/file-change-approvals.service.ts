import {
  BadGatewayException,
  BadRequestException,
  Inject,
  Injectable,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import {
  AgentRunStatus,
  AgentStepStatus,
  ApprovalStatus,
  FileChangeType,
  Prisma,
  ProposalPersistenceStatus,
  TaskStatus,
} from '@prisma/client';
import {
  buildFileChangeDiffPayload,
  deriveApprovalBatchState,
  firstProposedFileChange,
  isAgentWorkflowResponse,
  isApprovalBatchReadyToResumeWithLifecycle,
  isProposalPersistenceComplete,
  parseCreateAgentRunFileChangeProposalRequest,
  parseFileChangeDiffPayload,
  parseRecoverIncompleteProposalBatchRequest,
  parseRejectAgentRunApprovalRequest,
  resolveProposedFileChanges,
  serializeFileChangeDiffPayload,
  toFileChangeSummary,
  toProposalPersistenceLifecycle,
  type AgentRunApprovalFileChangePair,
  type AgentRunApprovalSummary,
  type AgentRunPendingApprovalResponse,
  type ApplyAgentRunApprovalResponse,
  type ApprovalBatchInput,
  type CreateAgentRunFileChangeProposalResponse,
  type DecideAgentRunApprovalResponse,
  type ProposalBatchRecoveryAudit,
  type ProposalPersistenceLifecycle,
  type RecoverIncompleteProposalBatchResponse,
  type ResumeAgentRunApprovalResponse,
  type RollbackAgentRunApprovalResponse,
} from '@devpilot/shared-types';
import {
  AiEngineClient,
  AiEngineRequestError,
  AiEngineUnavailableError,
} from '../ai-engine/ai-engine.client';
import { loadApiEnv } from '../config/env';
import { PrismaService } from '../prisma/prisma.service';

type LinkedApprovalRow = {
  id: string;
  agentRunId: string | null;
  fileChangeId: string | null;
  status: ApprovalStatus;
  reason: string | null;
  decidedAt: Date | null;
  createdAt: Date;
  fileChange: {
    id: string;
    agentRunId: string;
    workspaceId: string | null;
    path: string;
    changeType: FileChangeType;
    diff: string | null;
    createdAt: Date;
  } | null;
};

@Injectable()
export class FileChangeApprovalsService {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(AiEngineClient) private readonly aiEngine: AiEngineClient,
  ) {}

  async proposeFileChange(
    workspaceId: string,
    executionId: string,
    rawBody: unknown,
  ): Promise<CreateAgentRunFileChangeProposalResponse> {
    let request;
    try {
      request = parseCreateAgentRunFileChangeProposalRequest(rawBody);
    } catch (error: unknown) {
      throw new BadRequestException(error instanceof Error ? error.message : 'Invalid request');
    }

    const { workspace, run } = await this.loadScopedRun(workspaceId, executionId);

    if (!workspace.rootPath) {
      throw new BadRequestException('Workspace has no registered rootPath');
    }

    if (
      run.status === AgentRunStatus.CANCELLED ||
      run.status === AgentRunStatus.FAILED ||
      run.status === AgentRunStatus.SUCCEEDED
    ) {
      throw new BadRequestException(
        `Cannot propose file changes for agent run in status ${run.status}`,
      );
    }

    // Milestone 7.1.3B1: multiple linked Approval/FileChange pairs are allowed per AgentRun.
    // LangGraph still proposes one file at a time; Nest owns the durable batch lifecycle.
    this.assertProposalBatchAcceptable(run, request.proposalIntendedCount);

    const proposal = await this.aiEngine
      .proposeWorkspaceFileChange({
        rootPath: workspace.rootPath,
        workspaceId,
        filePath: request.filePath,
        changeType: request.changeType,
        proposedContent: request.proposedContent,
      })
      .catch((error: unknown) => this.rethrowAiEngineError(error));

    const changeType =
      proposal.changeType === 'CREATE' ? FileChangeType.CREATE : FileChangeType.MODIFY;
    const diff = serializeFileChangeDiffPayload(
      buildFileChangeDiffPayload({
        filePath: proposal.filePath,
        changeType: proposal.changeType,
        proposedContent: proposal.proposedContent,
        currentContent: proposal.currentContent,
        summary: proposal.diff,
      }),
    );

    const persisted = await this.prisma.$transaction(async (tx) => {
      // Re-read inside the transaction to serialize concurrent proposal persists.
      const current = await tx.agentRun.findUnique({ where: { id: run.id } });
      if (!current) {
        throw new NotFoundException(`Agent run not found: ${run.id}`);
      }
      this.assertProposalBatchAcceptable(current, request.proposalIntendedCount);

      // Duplicate path for this run must not inflate the persisted count.
      const duplicate = await tx.fileChange.findFirst({
        where: {
          agentRunId: run.id,
          workspaceId: workspace.id,
          path: proposal.filePath,
        },
        select: { id: true },
      });
      if (duplicate) {
        throw new BadRequestException(
          `Duplicate proposal for path ${proposal.filePath} in agent run ${run.id}`,
        );
      }

      const nextPersisted = current.proposalPersistedCount + 1;
      if (
        current.proposalIntendedCount != null &&
        nextPersisted > current.proposalIntendedCount
      ) {
        throw new BadRequestException(
          `Cannot persist proposal beyond intended count ${current.proposalIntendedCount}`,
        );
      }
      if (
        current.proposalPersistenceStatus === ProposalPersistenceStatus.NONE &&
        nextPersisted > request.proposalIntendedCount
      ) {
        throw new BadRequestException(
          `Cannot persist proposal beyond intended count ${request.proposalIntendedCount}`,
        );
      }

      const fileChange = await tx.fileChange.create({
        data: {
          agentRunId: run.id,
          workspaceId: workspace.id,
          path: proposal.filePath,
          changeType,
          diff,
        },
      });

      const approval = await tx.approval.create({
        data: {
          agentRunId: run.id,
          taskId: run.taskId,
          fileChangeId: fileChange.id,
          status: ApprovalStatus.PENDING,
        },
      });

      const intendedCount =
        current.proposalPersistenceStatus === ProposalPersistenceStatus.NONE
          ? request.proposalIntendedCount
          : (current.proposalIntendedCount ?? request.proposalIntendedCount);

      // Stay IN_PROGRESS until workflow-result persistence verifies COMPLETE.
      // Even when persistedCount reaches intendedCount, do not mark COMPLETE here.
      const updatedRun = await tx.agentRun.update({
        where: { id: run.id },
        data: {
          status: AgentRunStatus.WAITING_APPROVAL,
          completedAt: null,
          error: null,
          proposalPersistenceStatus: ProposalPersistenceStatus.IN_PROGRESS,
          proposalIntendedCount: intendedCount,
          proposalPersistedCount: nextPersisted,
        },
      });

      if (run.taskId) {
        await tx.task.update({
          where: { id: run.taskId },
          data: { status: TaskStatus.IN_PROGRESS },
        });
      }

      return { fileChange, approval, updatedRun };
    });

    const summary = toFileChangeSummary(
      persisted.fileChange.id,
      persisted.fileChange.path,
      persisted.fileChange.changeType,
      persisted.fileChange.diff,
    );
    if (!summary) {
      throw new BadGatewayException('Failed to serialize file-change summary');
    }

    return {
      executionId: run.id,
      workspaceId,
      agentRunStatus: 'WAITING_APPROVAL',
      fileChange: summary,
      approval: toApprovalSummary(persisted.approval),
      proposalPersistence: lifecycleFromRun(persisted.updatedRun),
    };
  }

  async getPendingApproval(
    workspaceId: string,
    executionId: string,
  ): Promise<AgentRunPendingApprovalResponse> {
    const { run } = await this.loadScopedRun(workspaceId, executionId);

    const approvals = await this.prisma.approval.findMany({
      where: { agentRunId: run.id },
      orderBy: { createdAt: 'asc' },
      include: { fileChange: true },
    });

    const pairs = approvals.map((item) =>
      toApprovalPair(item, run.id, workspaceId),
    );
    const batch = deriveApprovalBatchState(
      approvals.map((item) => toBatchInput(item, run.id, workspaceId)),
    );

    const pending = pairs.find((item) => item.approval.status === 'PENDING') ?? null;
    const latest = pending ?? (pairs.length > 0 ? pairs[pairs.length - 1]! : null);

    return {
      executionId: run.id,
      workspaceId,
      agentRunStatus: mapAgentRunStatus(run.status),
      approval: latest?.approval ?? null,
      fileChanges: pairs
        .map((item) => item.fileChange)
        .filter((item): item is NonNullable<typeof item> => item !== null),
      approvals: pairs,
      batch,
      proposalPersistence: lifecycleFromRun(run),
    };
  }

  async approveFileChange(
    workspaceId: string,
    executionId: string,
    approvalId: string,
  ): Promise<DecideAgentRunApprovalResponse> {
    const { run } = await this.loadScopedRun(workspaceId, executionId);
    this.assertRunEligibleForApprovalAction(run, 'approve');
    this.assertProposalBatchComplete(run, 'approve');

    const approval = await this.loadScopedApproval(run.id, approvalId);

    if (approval.status !== ApprovalStatus.PENDING) {
      throw new BadRequestException(
        `Approval ${approvalId} is already ${approval.status} and cannot be approved again`,
      );
    }

    const decidedAt = new Date();
    const updated = await this.prisma.$transaction(async (tx) => {
      // Conditional CAS — concurrent approve/reject cannot overwrite a decided row.
      // Also refuse to revive FAILED/CANCELLED/etc. via unconditional AgentRun updates.
      const claimedRun = await tx.agentRun.updateMany({
        where: {
          id: run.id,
          status: AgentRunStatus.WAITING_APPROVAL,
          proposalPersistenceStatus: ProposalPersistenceStatus.COMPLETE,
        },
        data: {
          status: AgentRunStatus.WAITING_APPROVAL,
          completedAt: null,
        },
      });
      if (claimedRun.count !== 1) {
        const current = await tx.agentRun.findUnique({ where: { id: run.id } });
        if (!current) {
          throw new NotFoundException(`Agent run not found: ${run.id}`);
        }
        this.assertRunEligibleForApprovalAction(current, 'approve');
        this.assertProposalBatchComplete(current, 'approve');
        throw new BadRequestException(
          `Cannot approve: agent run is not eligible (status ${current.status})`,
        );
      }

      const claimed = await tx.approval.updateMany({
        where: {
          id: approval.id,
          status: ApprovalStatus.PENDING,
        },
        data: {
          status: ApprovalStatus.APPROVED,
          decidedAt,
          reason: null,
        },
      });
      if (claimed.count !== 1) {
        throw new BadRequestException(
          `Approval ${approvalId} is no longer PENDING and cannot be approved`,
        );
      }

      const next = await tx.approval.findUnique({ where: { id: approval.id } });
      if (!next) {
        throw new NotFoundException(`Approval not found: ${approvalId}`);
      }

      return next;
    });

    return {
      executionId: run.id,
      workspaceId,
      agentRunStatus: 'WAITING_APPROVAL',
      approval: toApprovalSummary(updated),
    };
  }

  async rejectFileChange(
    workspaceId: string,
    executionId: string,
    approvalId: string,
    rawBody: unknown,
  ): Promise<DecideAgentRunApprovalResponse> {
    let parsed;
    try {
      parsed = parseRejectAgentRunApprovalRequest(rawBody);
    } catch (error: unknown) {
      throw new BadRequestException(error instanceof Error ? error.message : 'Invalid request');
    }

    const { run } = await this.loadScopedRun(workspaceId, executionId);
    this.assertRunEligibleForApprovalAction(run, 'reject');
    this.assertProposalBatchComplete(run, 'reject');

    const approval = await this.loadScopedApproval(run.id, approvalId);

    if (approval.status !== ApprovalStatus.PENDING) {
      throw new BadRequestException(
        `Approval ${approvalId} is already ${approval.status} and cannot be rejected`,
      );
    }

    const decidedAt = new Date();
    const reason = parsed.reason ?? 'Rejected by user';
    const expireReason = 'Expired because a sibling approval was rejected';

    const updated = await this.prisma.$transaction(async (tx) => {
      // Conditional CAS — refuse to mutate FAILED/CANCELLED/etc. terminal runs.
      const claimedRun = await tx.agentRun.updateMany({
        where: {
          id: run.id,
          status: AgentRunStatus.WAITING_APPROVAL,
          proposalPersistenceStatus: ProposalPersistenceStatus.COMPLETE,
        },
        data: {
          status: AgentRunStatus.CANCELLED,
          completedAt: decidedAt,
          error: reason,
        },
      });
      if (claimedRun.count !== 1) {
        const current = await tx.agentRun.findUnique({ where: { id: run.id } });
        if (!current) {
          throw new NotFoundException(`Agent run not found: ${run.id}`);
        }
        this.assertRunEligibleForApprovalAction(current, 'reject');
        this.assertProposalBatchComplete(current, 'reject');
        throw new BadRequestException(
          `Cannot reject: agent run is not eligible (status ${current.status})`,
        );
      }

      // Claim this approval first so a concurrent approve/reject loses cleanly.
      const claimed = await tx.approval.updateMany({
        where: {
          id: approval.id,
          status: ApprovalStatus.PENDING,
        },
        data: {
          status: ApprovalStatus.REJECTED,
          decidedAt,
          reason,
        },
      });
      if (claimed.count !== 1) {
        throw new BadRequestException(
          `Approval ${approvalId} is no longer PENDING and cannot be rejected`,
        );
      }

      // Expire remaining PENDING siblings atomically. Already APPROVED/REJECTED/EXPIRED
      // rows are left untouched (conditional status filter). Applied files are NOT rolled back.
      await tx.approval.updateMany({
        where: {
          agentRunId: run.id,
          status: ApprovalStatus.PENDING,
          id: { not: approval.id },
        },
        data: {
          status: ApprovalStatus.EXPIRED,
          decidedAt,
          reason: expireReason,
        },
      });

      if (run.taskId) {
        await tx.task.update({
          where: { id: run.taskId },
          data: { status: TaskStatus.CANCELLED },
        });
      }

      const next = await tx.approval.findUnique({ where: { id: approval.id } });
      if (!next) {
        throw new NotFoundException(`Approval not found: ${approvalId}`);
      }
      return next;
    });

    return {
      executionId: run.id,
      workspaceId,
      agentRunStatus: 'CANCELLED',
      approval: toApprovalSummary(updated),
    };
  }

  async applyApprovedFileChange(
    workspaceId: string,
    executionId: string,
    approvalId: string,
  ): Promise<ApplyAgentRunApprovalResponse> {
    const { workspace, run } = await this.loadScopedRun(workspaceId, executionId);

    if (!workspace.rootPath) {
      throw new BadRequestException('Workspace has no registered rootPath');
    }

    const approval = await this.loadScopedApproval(run.id, approvalId);

    if (approval.status === ApprovalStatus.PENDING) {
      throw new BadRequestException('Cannot apply a PENDING approval');
    }
    if (approval.status === ApprovalStatus.REJECTED) {
      throw new BadRequestException('Cannot apply a REJECTED approval');
    }
    if (approval.status === ApprovalStatus.EXPIRED) {
      throw new BadRequestException('Cannot apply an EXPIRED approval');
    }
    if (approval.status !== ApprovalStatus.APPROVED) {
      throw new BadRequestException(
        `Cannot apply approval in status ${approval.status}`,
      );
    }

    // Terminal runs cannot apply. Double-apply is guarded by appliedAt below.
    // Applying one file never marks the AgentRun SUCCEEDED and never resumes the graph.
    this.assertRunEligibleForApprovalAction(run, 'apply');
    this.assertProposalBatchComplete(run, 'apply');

    const fileChange = this.resolveLinkedFileChange(approval, run.id, workspaceId);
    if (
      fileChange.changeType !== FileChangeType.CREATE &&
      fileChange.changeType !== FileChangeType.MODIFY
    ) {
      throw new BadRequestException(
        `Unsupported file change type for apply: ${fileChange.changeType}`,
      );
    }

    const payload = parseFileChangeDiffPayload(fileChange.diff);
    if (!payload || typeof payload.proposedContent !== 'string') {
      throw new BadRequestException('File change is missing required proposal data');
    }
    if (payload.appliedAt) {
      throw new BadRequestException('File change has already been applied');
    }
    if (payload.rolledBackAt) {
      throw new BadRequestException('Cannot apply a file change that has been rolled back');
    }
    if (
      fileChange.changeType === FileChangeType.MODIFY &&
      typeof payload.currentContent !== 'string'
    ) {
      throw new BadRequestException(
        'MODIFY file change is missing currentContent required for stale-safe apply',
      );
    }

    // Re-read immediately before FS mutation to shrink the concurrent-apply window.
    // Limitation (no schema change): appliedAt lives inside FileChange.diff JSON, so Nest
    // cannot CAS-claim apply with updateMany before the filesystem write. AI-engine
    // exclusive CREATE / stale MODIFY checks reduce double-write risk; see final report.
    const fresh = await this.prisma.fileChange.findUnique({
      where: { id: fileChange.id },
    });
    if (!fresh || fresh.agentRunId !== run.id || fresh.workspaceId !== workspaceId) {
      throw new NotFoundException(`Linked file change not found for approval: ${approval.id}`);
    }
    const freshPayload = parseFileChangeDiffPayload(fresh.diff);
    if (freshPayload?.appliedAt) {
      throw new BadRequestException('File change has already been applied');
    }
    if (freshPayload?.rolledBackAt) {
      throw new BadRequestException('Cannot apply a file change that has been rolled back');
    }

    // Filesystem mutation first — only then update Prisma.
    const applyResult = await this.aiEngine
      .applyWorkspaceFileChange({
        rootPath: workspace.rootPath,
        filePath: fileChange.path,
        changeType: fileChange.changeType === FileChangeType.CREATE ? 'CREATE' : 'MODIFY',
        proposedContent: payload.proposedContent,
        expectedCurrentContent:
          fileChange.changeType === FileChangeType.MODIFY ? payload.currentContent : null,
      })
      .catch((error: unknown) => this.rethrowAiEngineError(error));

    const appliedAt = new Date();
    const updatedDiff = serializeFileChangeDiffPayload({
      ...payload,
      backup:
        payload.backup ??
        (fileChange.changeType === FileChangeType.CREATE
          ? { type: 'NON_EXISTENT' }
          : { type: 'CONTENT', content: payload.currentContent ?? '' }),
      appliedAt: appliedAt.toISOString(),
      rolledBackAt: null,
    });

    // Persist appliedAt only if another writer has not already marked this FileChange applied.
    await this.prisma.$transaction(async (tx) => {
      const current = await tx.fileChange.findUnique({ where: { id: fileChange.id } });
      if (!current) {
        throw new NotFoundException(`Linked file change not found for approval: ${approval.id}`);
      }
      const currentPayload = parseFileChangeDiffPayload(current.diff);
      if (currentPayload?.appliedAt) {
        throw new BadRequestException('File change has already been applied');
      }
      if (currentPayload?.rolledBackAt) {
        throw new BadRequestException('Cannot apply a file change that has been rolled back');
      }

      await tx.fileChange.update({
        where: { id: fileChange.id },
        data: { diff: updatedDiff },
      });

      const claimedRun = await tx.agentRun.updateMany({
        where: {
          id: run.id,
          status: AgentRunStatus.WAITING_APPROVAL,
          proposalPersistenceStatus: ProposalPersistenceStatus.COMPLETE,
        },
        data: {
          status: AgentRunStatus.WAITING_APPROVAL,
          completedAt: null,
          error: null,
        },
      });
      if (claimedRun.count !== 1) {
        const current = await tx.agentRun.findUnique({ where: { id: run.id } });
        if (!current) {
          throw new NotFoundException(`Agent run not found: ${run.id}`);
        }
        this.assertRunEligibleForApprovalAction(current, 'apply');
        this.assertProposalBatchComplete(current, 'apply');
        throw new BadRequestException(
          `Cannot apply: agent run is not eligible (status ${current.status})`,
        );
      }

      if (run.taskId) {
        await tx.task.update({
          where: { id: run.taskId },
          data: { status: TaskStatus.IN_PROGRESS },
        });
      }
    });

    const summary = toFileChangeSummary(
      fileChange.id,
      fileChange.path,
      fileChange.changeType,
      updatedDiff,
    );
    if (!summary) {
      throw new BadGatewayException('Failed to serialize file-change summary');
    }

    return {
      executionId: run.id,
      workspaceId,
      agentRunStatus: 'WAITING_APPROVAL',
      approval: toApprovalSummary(approval),
      fileChange: summary,
      apply: {
        filePath: applyResult.filePath,
        changeType: applyResult.changeType,
        bytesWritten: applyResult.bytesWritten,
        previousContentBytes: applyResult.previousContentBytes,
      },
    };
  }

  /**
   * Resume the SAME LangGraph execution after a successful batch apply.
   * Does not approve or apply; requires the full approval batch to be APPLIED
   * and AgentRun WAITING_APPROVAL. Thread identity is always AgentRun.id.
   */
  async resumeAfterApply(
    workspaceId: string,
    executionId: string,
    approvalId: string,
  ): Promise<ResumeAgentRunApprovalResponse> {
    const { run } = await this.loadScopedRun(workspaceId, executionId);
    const approval = await this.loadScopedApproval(run.id, approvalId);

    if (run.status === AgentRunStatus.SUCCEEDED) {
      throw new BadRequestException('Cannot resume an already completed agent run');
    }
    if (run.status === AgentRunStatus.CANCELLED || run.status === AgentRunStatus.FAILED) {
      throw new BadRequestException(`Cannot resume agent run in status ${run.status}`);
    }
    if (run.status === AgentRunStatus.RUNNING) {
      throw new BadRequestException(
        'Cannot resume agent run: a resume is already in progress for this execution',
      );
    }
    if (run.status !== AgentRunStatus.WAITING_APPROVAL) {
      throw new BadRequestException(
        `Cannot resume agent run unless WAITING_APPROVAL (current: ${run.status})`,
      );
    }
    this.assertProposalBatchComplete(run, 'resume');

    if (approval.status === ApprovalStatus.PENDING) {
      throw new BadRequestException('Cannot resume while approval is still PENDING');
    }
    if (approval.status === ApprovalStatus.REJECTED) {
      throw new BadRequestException('Cannot resume a REJECTED approval');
    }
    if (approval.status === ApprovalStatus.EXPIRED) {
      throw new BadRequestException('Cannot resume an EXPIRED approval');
    }
    if (approval.status !== ApprovalStatus.APPROVED) {
      throw new BadRequestException(`Cannot resume approval in status ${approval.status}`);
    }

    // Batch-level guards: a resume for one Approval must not bypass sibling readiness.
    const allApprovals = await this.prisma.approval.findMany({
      where: { agentRunId: run.id },
      orderBy: { createdAt: 'asc' },
      include: { fileChange: true },
    });
    if (allApprovals.length === 0) {
      throw new BadRequestException('Cannot resume: agent run has no linked approvals');
    }
    if (!allApprovals.some((item) => item.id === approval.id)) {
      throw new BadRequestException(
        `Cannot resume: approval ${approvalId} does not belong to agent run ${run.id}`,
      );
    }

    const batchInputs = allApprovals.map((item) =>
      toBatchInput(item, run.id, workspaceId),
    );
    const batch = deriveApprovalBatchState(batchInputs);
    const lifecycle = lifecycleFromRun(run);

    if (batch.hasInconsistent) {
      throw new BadRequestException(
        'Cannot resume: approval batch has a missing or invalid FileChange relationship',
      );
    }
    if (batch.hasRejected || batch.status === 'REJECTED') {
      throw new BadRequestException('Cannot resume a rejected approval batch');
    }
    if (batch.hasPending || batch.status === 'PENDING') {
      throw new BadRequestException(
        'Cannot resume while any required approval in the batch remains PENDING',
      );
    }
    if (batch.hasRolledBack || batch.status === 'ROLLED_BACK') {
      throw new BadRequestException(
        'Cannot resume after any required FileChange in the batch has been rolled back',
      );
    }
    if (batch.status === 'APPROVED') {
      throw new BadRequestException(
        'Cannot resume until every required FileChange in the batch has been successfully applied',
      );
    }
    if (!isApprovalBatchReadyToResumeWithLifecycle(batch, lifecycle)) {
      throw new BadRequestException(
        `Cannot resume until the approval batch is fully APPLIED with a complete proposal lifecycle (current batch status: ${batch.status}, proposalPersistence: ${lifecycle.status})`,
      );
    }

    // Per-approval link still required for the resume payload identity.
    const fileChange = this.resolveLinkedFileChange(approval, run.id, workspaceId);
    const payload = parseFileChangeDiffPayload(fileChange.diff);
    if (!payload?.appliedAt) {
      throw new BadRequestException(
        'Cannot resume until the approved file change has been successfully applied',
      );
    }
    if (payload.rolledBackAt) {
      throw new BadRequestException(
        'Cannot resume after the applied file change has been rolled back',
      );
    }

    // Minimum concurrency guard: claim WAITING_APPROVAL → RUNNING before invoking LangGraph.
    // A second simultaneous resume sees count=0 and is rejected without starting another graph.
    // COMPLETE lifecycle is required so an interrupted batch cannot be resumed.
    const claimed = await this.prisma.agentRun.updateMany({
      where: {
        id: run.id,
        status: AgentRunStatus.WAITING_APPROVAL,
        proposalPersistenceStatus: ProposalPersistenceStatus.COMPLETE,
      },
      data: {
        status: AgentRunStatus.RUNNING,
        completedAt: null,
        error: null,
      },
    });
    if (claimed.count !== 1) {
      const current = await this.prisma.agentRun.findUnique({
        where: { id: run.id },
        select: { status: true },
      });
      if (current?.status === AgentRunStatus.SUCCEEDED) {
        throw new BadRequestException('Cannot resume an already completed agent run');
      }
      if (
        current?.status === AgentRunStatus.CANCELLED ||
        current?.status === AgentRunStatus.FAILED
      ) {
        throw new BadRequestException(`Cannot resume agent run in status ${current.status}`);
      }
      if (current?.status === AgentRunStatus.RUNNING) {
        throw new BadRequestException(
          'Cannot resume agent run: a resume is already in progress for this execution',
        );
      }
      throw new BadRequestException(
        'Cannot claim resume for this execution; retry if the run is still WAITING_APPROVAL',
      );
    }

    const env = loadApiEnv();
    // Full batch identities for LangGraph set-equality resume validation (7.1.3C2).
    // Singular approvalId remains the triggering identity for compatibility.
    const approvalIds = allApprovals.map((item) => item.id);
    const fileChangeIds = allApprovals.map((item) => {
      const linked = this.resolveLinkedFileChange(item, run.id, workspaceId);
      return linked.id;
    });

    // Always derive LangGraph thread_id from AgentRun.id — never accept a client thread id.
    // Never restart from START when the checkpoint is missing; AI engine errors restore WAITING_APPROVAL.
    let workflow;
    try {
      workflow = await this.aiEngine.resumeAgentPlan({
        executionId: run.id,
        workspaceId,
        approvalId: approval.id,
        fileChangeId: fileChange.id,
        approvalIds,
        fileChangeIds,
        appliedAt: payload.appliedAt,
        action: 'continue_after_apply',
        nestApiBaseUrl: env.PUBLIC_API_BASE_URL,
      });
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : 'Agent workflow resume failed';
      // File apply already succeeded — restore WAITING_APPROVAL so the run stays recoverable.
      // Do not erase appliedAt and do not claim SUCCEEDED.
      await this.prisma.agentRun.updateMany({
        where: {
          id: run.id,
          status: AgentRunStatus.RUNNING,
        },
        data: {
          status: AgentRunStatus.WAITING_APPROVAL,
          completedAt: null,
          error: message,
        },
      });
      this.rethrowAiEngineError(error);
    }

    if (!isAgentWorkflowResponse(workflow)) {
      await this.prisma.agentRun.updateMany({
        where: {
          id: run.id,
          status: AgentRunStatus.RUNNING,
        },
        data: {
          status: AgentRunStatus.WAITING_APPROVAL,
          completedAt: null,
          error: 'AI engine returned an invalid resume workflow payload',
        },
      });
      throw new BadGatewayException('AI engine returned an invalid resume workflow payload');
    }

    const completedAt = new Date();
    const succeeded = workflow.status === 'SUCCEEDED';
    const failed =
      workflow.status === 'FAILED' ||
      workflow.status === 'DEPENDENCY_UNAVAILABLE' ||
      workflow.status === 'CANCELLED';
    const graphContinuationCompleted = succeeded || failed;

    await this.prisma.$transaction(async (tx) => {
      const existingSteps = await tx.agentStep.findMany({
        where: { agentRunId: run.id },
        select: { stepIndex: true },
        orderBy: { stepIndex: 'desc' },
        take: 1,
      });
      let nextIndex = (existingSteps[0]?.stepIndex ?? -1) + 1;

      // Persist only continuation steps from the resumed graph (avoid duplicating plan-run steps).
      const continuationSteps = workflow.steps.filter((step) => {
        if (step.type === 'post_approval' || step.type === 'final') return true;
        if (step.type === 'awaiting_human' && step.output?.status === 'RESUMED_AFTER_APPLY') {
          return true;
        }
        return false;
      });

      for (const step of continuationSteps) {
        const output: Record<string, unknown> = { ...(step.output ?? {}) };
        if (step.type === 'final') {
          const proposedFileChanges = resolveProposedFileChanges(
            workflow.proposedFileChanges,
            workflow.proposedFileChange,
          );
          Object.assign(output, {
            executionId: workflow.executionId,
            workspaceId: workflow.workspaceId,
            status: workflow.status,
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
            errors: workflow.errors,
          });
        }

        await tx.agentStep.create({
          data: {
            agentRunId: run.id,
            stepIndex: nextIndex,
            type: step.type,
            name: step.name,
            status:
              step.status === 'SUCCEEDED'
                ? AgentStepStatus.SUCCEEDED
                : step.status === 'SKIPPED'
                  ? AgentStepStatus.SKIPPED
                  : AgentStepStatus.FAILED,
            error: step.error ?? null,
            input: Prisma.JsonNull,
            output: output as Prisma.InputJsonValue,
          },
        });
        nextIndex += 1;
      }

      const finalized = await tx.agentRun.updateMany({
        where: {
          id: run.id,
          status: AgentRunStatus.RUNNING,
        },
        data: {
          status: succeeded
            ? AgentRunStatus.SUCCEEDED
            : failed
              ? workflow.status === 'CANCELLED'
                ? AgentRunStatus.CANCELLED
                : AgentRunStatus.FAILED
              : AgentRunStatus.WAITING_APPROVAL,
          completedAt: succeeded || failed ? completedAt : null,
          error: succeeded ? null : (workflow.errors[0] ?? workflow.status),
        },
      });
      if (finalized.count !== 1) {
        throw new BadRequestException(
          'Cannot finalize resume: agent run is no longer in the claimed RUNNING state',
        );
      }

      if (run.taskId) {
        await tx.task.update({
          where: { id: run.taskId },
          data: {
            status: succeeded
              ? TaskStatus.DONE
              : failed
                ? TaskStatus.BLOCKED
                : TaskStatus.IN_PROGRESS,
          },
        });
      }
    });

    const summary = toFileChangeSummary(
      fileChange.id,
      fileChange.path,
      fileChange.changeType,
      fileChange.diff,
    );

    const agentRunStatus = mapAgentRunStatus(
      succeeded
        ? AgentRunStatus.SUCCEEDED
        : failed
          ? workflow.status === 'CANCELLED'
            ? AgentRunStatus.CANCELLED
            : AgentRunStatus.FAILED
          : AgentRunStatus.WAITING_APPROVAL,
    );

    return {
      executionId: run.id,
      workspaceId,
      agentRunStatus,
      resumeAccepted: true,
      graphContinuationCompleted,
      recoverableFailure: null,
      approval: toApprovalSummary(approval),
      fileChange: summary,
      workflow: {
        status: workflow.status,
        steps: workflow.steps,
        errors: workflow.errors,
      },
    };
  }

  /**
   * Operator recovery for non-actionable proposal batches (Milestone 7.1.3C4B).
   *
   * Expires still-PENDING approvals, cancels the AgentRun/Task, preserves all
   * Approval/FileChange rows and any already-applied file metadata, and never
   * rolls back or deletes workspace files. Authorization is enforced by
   * OperatorRecoveryGuard; this method still requires a non-empty reason + operatorId.
   */
  async recoverIncompleteProposalBatch(
    workspaceId: string,
    executionId: string,
    rawBody: unknown,
  ): Promise<RecoverIncompleteProposalBatchResponse> {
    let parsed;
    try {
      parsed = parseRecoverIncompleteProposalBatchRequest(rawBody);
    } catch (error: unknown) {
      throw new BadRequestException(error instanceof Error ? error.message : 'Invalid request');
    }

    const { run } = await this.loadScopedRun(workspaceId, executionId);

    const approvals = await this.prisma.approval.findMany({
      where: { agentRunId: run.id },
      orderBy: { createdAt: 'asc' },
      include: { fileChange: true },
    });
    const fileChangeCount = await this.prisma.fileChange.count({
      where: { agentRunId: run.id },
    });

    const pendingApprovals = approvals.filter((item) => item.status === ApprovalStatus.PENDING);
    this.assertEligibleForIncompleteBatchRecovery(run, {
      pendingApprovalCount: pendingApprovals.length,
      fileChangeCount,
    });

    const hasAppliedChangesRemaining = approvals.some((item) => {
      if (!item.fileChange) return false;
      const payload = parseFileChangeDiffPayload(item.fileChange.diff);
      return Boolean(payload?.appliedAt) && !payload?.rolledBackAt;
    });

    const recoveredAt = new Date();
    const expireReason = `Expired by operator recovery: ${parsed.reason}`;
    const pendingIds = pendingApprovals.map((item) => item.id);

    const audit: ProposalBatchRecoveryAudit = {
      operatorId: parsed.operatorId,
      reason: parsed.reason,
      recoveredAt: recoveredAt.toISOString(),
      agentRunId: run.id,
      proposalPersistenceStatus: lifecycleFromRun(run).status,
      expiredApprovalIds: pendingIds,
      pendingApprovalsExpired: pendingIds.length,
      hasAppliedChangesRemaining,
    };

    await this.prisma.$transaction(async (tx) => {
      // CAS: claim only eligible non-terminal-recovery rows. Concurrent recovery/
      // rejection that already moved the run loses cleanly (count !== 1).
      // proposalRecoveryAudit is Milestone 7.1.3C4B (requires migrate + prisma generate).
      const claimedRun = await tx.agentRun.updateMany({
        where: {
          id: run.id,
          status: {
            in: [
              AgentRunStatus.WAITING_APPROVAL,
              AgentRunStatus.FAILED,
              AgentRunStatus.PENDING,
            ],
          },
          proposalPersistenceStatus: {
            in: [
              ProposalPersistenceStatus.IN_PROGRESS,
              ProposalPersistenceStatus.INCOMPLETE,
              ProposalPersistenceStatus.NONE,
            ],
          },
          proposalRecoveryAudit: { equals: Prisma.DbNull },
        } as Prisma.AgentRunWhereInput,
        data: {
          status: AgentRunStatus.CANCELLED,
          completedAt: recoveredAt,
          error: parsed.reason,
          // Preserve proposalPersistenceStatus / intended / persisted for diagnosis.
          // Do not promote NONE/IN_PROGRESS/INCOMPLETE to COMPLETE.
          proposalRecoveryAudit: audit as unknown as Prisma.InputJsonValue,
        } as Prisma.AgentRunUpdateManyMutationInput,
      });
      if (claimedRun.count !== 1) {
        const current = await tx.agentRun.findUnique({ where: { id: run.id } });
        if (!current) {
          throw new NotFoundException(`Agent run not found: ${run.id}`);
        }
        this.assertEligibleForIncompleteBatchRecovery(current, {
          pendingApprovalCount: pendingApprovals.length,
          fileChangeCount,
        });
        throw new BadRequestException(
          `Cannot recover: agent run is not eligible (status ${current.status}, ` +
            `proposalPersistence=${current.proposalPersistenceStatus})`,
        );
      }

      // Expire only still-PENDING approvals. APPROVED/REJECTED/EXPIRED and all
      // FileChange rows (including appliedAt/backup/diff) are left untouched.
      if (pendingIds.length > 0) {
        const expired = await tx.approval.updateMany({
          where: {
            agentRunId: run.id,
            status: ApprovalStatus.PENDING,
            id: { in: pendingIds },
          },
          data: {
            status: ApprovalStatus.EXPIRED,
            decidedAt: recoveredAt,
            reason: expireReason,
          },
        });
        if (expired.count !== pendingIds.length) {
          throw new BadRequestException(
            'Cannot recover: concurrent approval decision changed PENDING rows; retry after refresh',
          );
        }
      }

      if (run.taskId) {
        await tx.task.update({
          where: { id: run.taskId },
          data: { status: TaskStatus.CANCELLED },
        });
      }
    });

    return {
      executionId: run.id,
      workspaceId,
      agentRunStatus: 'CANCELLED',
      proposalPersistence: lifecycleFromRun(run),
      pendingApprovalsExpired: pendingIds.length,
      expiredApprovalIds: pendingIds,
      hasAppliedChangesRemaining,
      recovery: audit,
    };
  }

  async rollbackAppliedFileChange(
    workspaceId: string,
    executionId: string,
    approvalId: string,
  ): Promise<RollbackAgentRunApprovalResponse> {
    const { workspace, run } = await this.loadScopedRun(workspaceId, executionId);

    if (!workspace.rootPath) {
      throw new BadRequestException('Workspace has no registered rootPath');
    }

    const approval = await this.loadScopedApproval(run.id, approvalId);

    if (approval.status === ApprovalStatus.PENDING) {
      throw new BadRequestException('Cannot rollback a PENDING approval');
    }
    if (approval.status === ApprovalStatus.REJECTED) {
      throw new BadRequestException('Cannot rollback a REJECTED approval');
    }
    if (approval.status === ApprovalStatus.EXPIRED) {
      throw new BadRequestException('Cannot rollback an EXPIRED approval');
    }
    if (approval.status !== ApprovalStatus.APPROVED) {
      throw new BadRequestException(
        `Cannot rollback approval in status ${approval.status}`,
      );
    }

    const fileChange = this.resolveLinkedFileChange(approval, run.id, workspaceId);
    if (
      fileChange.changeType !== FileChangeType.CREATE &&
      fileChange.changeType !== FileChangeType.MODIFY
    ) {
      throw new BadRequestException(
        `Unsupported file change type for rollback: ${fileChange.changeType}`,
      );
    }

    const payload = parseFileChangeDiffPayload(fileChange.diff);
    if (!payload) {
      throw new BadRequestException('File change is missing required proposal data');
    }
    if (!payload.appliedAt) {
      throw new BadRequestException('Cannot rollback a file change that was never applied');
    }
    if (payload.rolledBackAt) {
      throw new BadRequestException('File change has already been rolled back');
    }
    if (!payload.backup) {
      throw new BadRequestException('File change is missing backup information for rollback');
    }
    if (
      fileChange.changeType === FileChangeType.CREATE &&
      payload.backup.type !== 'NON_EXISTENT'
    ) {
      throw new BadRequestException('CREATE rollback requires NON_EXISTENT backup');
    }
    if (
      fileChange.changeType === FileChangeType.MODIFY &&
      (payload.backup.type !== 'CONTENT' || typeof payload.backup.content !== 'string')
    ) {
      throw new BadRequestException('MODIFY rollback requires CONTENT backup');
    }

    const changeType =
      fileChange.changeType === FileChangeType.CREATE ? 'CREATE' : 'MODIFY';

    // Filesystem mutation first — only then update Prisma metadata.
    const rollbackResult = await this.aiEngine
      .rollbackWorkspaceFileChange({
        rootPath: workspace.rootPath,
        filePath: fileChange.path,
        changeType,
        expectedAppliedContent: payload.proposedContent,
        backupType: payload.backup.type,
        restoreContent:
          payload.backup.type === 'CONTENT' ? payload.backup.content ?? null : null,
      })
      .catch((error: unknown) => this.rethrowAiEngineError(error));

    const rolledBackAt = new Date();
    const updatedDiff = serializeFileChangeDiffPayload({
      ...payload,
      rolledBackAt: rolledBackAt.toISOString(),
    });

    // Persist rolledBackAt only when the row is still applied and not already rolled back.
    await this.prisma.$transaction(async (tx) => {
      const current = await tx.fileChange.findUnique({ where: { id: fileChange.id } });
      if (!current) {
        throw new NotFoundException(`Linked file change not found for approval: ${approval.id}`);
      }
      const currentPayload = parseFileChangeDiffPayload(current.diff);
      if (!currentPayload?.appliedAt) {
        throw new BadRequestException('Cannot rollback a file change that was never applied');
      }
      if (currentPayload.rolledBackAt) {
        throw new BadRequestException('File change has already been rolled back');
      }

      await tx.fileChange.update({
        where: { id: fileChange.id },
        data: { diff: updatedDiff },
      });
    });

    // Rollback is recovery metadata only — do not invent a terminal AgentRun status.
    const summary = toFileChangeSummary(
      fileChange.id,
      fileChange.path,
      fileChange.changeType,
      updatedDiff,
    );
    if (!summary) {
      throw new BadGatewayException('Failed to serialize file-change summary');
    }

    return {
      executionId: run.id,
      workspaceId,
      agentRunStatus: mapAgentRunStatus(run.status),
      approval: toApprovalSummary(approval),
      fileChange: summary,
      rollback: {
        filePath: rollbackResult.filePath,
        changeType: rollbackResult.changeType,
        action: rollbackResult.action,
      },
    };
  }

  private async loadScopedRun(workspaceId: string, executionId: string) {
    const workspace = await this.prisma.workspace.findUnique({
      where: { id: workspaceId },
      select: { id: true, rootPath: true, projectId: true },
    });
    if (!workspace) {
      throw new NotFoundException(`Workspace not found: ${workspaceId}`);
    }

    const run = await this.prisma.agentRun.findUnique({
      where: { id: executionId },
      include: { task: true },
    });
    if (!run || run.task?.workspaceId !== workspaceId) {
      throw new NotFoundException(`Agent run not found: ${executionId}`);
    }

    return { workspace, run };
  }

  private async loadScopedApproval(agentRunId: string, approvalId: string) {
    const approval = await this.prisma.approval.findUnique({
      where: { id: approvalId },
      include: { fileChange: true },
    });
    if (!approval || approval.agentRunId !== agentRunId) {
      throw new NotFoundException(`Approval not found: ${approvalId}`);
    }
    return approval;
  }

  /**
   * Resolve the durable Approval → FileChange link.
   * Never falls back to array position, createdAt order, or findFirst.
   */
  private resolveLinkedFileChange(
    approval: {
      id: string;
      fileChangeId: string | null;
      fileChange: {
        id: string;
        agentRunId: string;
        workspaceId: string | null;
        path: string;
        changeType: FileChangeType;
        diff: string | null;
        createdAt: Date;
      } | null;
    },
    agentRunId: string,
    workspaceId: string,
  ) {
    if (!approval.fileChangeId) {
      throw new BadRequestException(
        `Approval ${approval.id} is not linked to a file change`,
      );
    }
    const fileChange = approval.fileChange;
    if (!fileChange || fileChange.id !== approval.fileChangeId) {
      throw new NotFoundException(
        `Linked file change not found for approval: ${approval.id}`,
      );
    }
    if (fileChange.agentRunId !== agentRunId) {
      throw new BadRequestException(
        `Linked file change does not belong to agent run: ${agentRunId}`,
      );
    }
    if (fileChange.workspaceId !== workspaceId) {
      throw new NotFoundException(
        `Linked file change not found in workspace for approval: ${approval.id}`,
      );
    }
    return fileChange;
  }

  /**
   * Incomplete-batch recovery eligibility (Milestone 7.1.3C4B).
   *
   * Allowed:
   * - IN_PROGRESS (e.g. Nest crash mid-batch) while not actively RUNNING
   * - INCOMPLETE (known partial persistence)
   * - Legacy NONE with at least one PENDING approval or FileChange row
   *
   * Blocked:
   * - COMPLETE batches (use normal reject, not this endpoint)
   * - Healthy RUNNING executions
   * - SUCCEEDED / already CANCELLED (or already audited recovery)
   * - Legacy NONE with nothing to recover
   */
  private assertEligibleForIncompleteBatchRecovery(
    run: {
      id: string;
      status: AgentRunStatus;
      proposalPersistenceStatus: ProposalPersistenceStatus;
      proposalRecoveryAudit?: unknown | null;
    },
    counts: { pendingApprovalCount: number; fileChangeCount: number },
  ): void {
    const recoveryAudit = (run as { proposalRecoveryAudit?: unknown | null })
      .proposalRecoveryAudit;
    if (recoveryAudit != null) {
      throw new BadRequestException(
        `Agent run ${run.id} has already been recovered by an operator`,
      );
    }
    if (run.status === AgentRunStatus.RUNNING) {
      throw new BadRequestException(
        'Cannot recover: agent run is currently RUNNING and cannot be cancelled via incomplete-batch recovery',
      );
    }
    if (run.status === AgentRunStatus.SUCCEEDED) {
      throw new BadRequestException(
        'Cannot recover: agent run is already SUCCEEDED',
      );
    }
    if (run.status === AgentRunStatus.CANCELLED) {
      throw new BadRequestException(
        'Cannot recover: agent run is already CANCELLED',
      );
    }
    if (run.proposalPersistenceStatus === ProposalPersistenceStatus.COMPLETE) {
      throw new BadRequestException(
        'Cannot recover: COMPLETE proposal batches cannot use incomplete-batch recovery',
      );
    }
    if (run.proposalPersistenceStatus === ProposalPersistenceStatus.NONE) {
      if (counts.pendingApprovalCount === 0 && counts.fileChangeCount === 0) {
        throw new BadRequestException(
          'Cannot recover: legacy NONE batch has no pending approvals or file changes',
        );
      }
      return;
    }
    if (
      run.proposalPersistenceStatus === ProposalPersistenceStatus.IN_PROGRESS ||
      run.proposalPersistenceStatus === ProposalPersistenceStatus.INCOMPLETE
    ) {
      return;
    }
    throw new BadRequestException(
      `Cannot recover: unsupported proposalPersistenceStatus ${run.proposalPersistenceStatus}`,
    );
  }

  /**
   * Normal approval actions require WAITING_APPROVAL. Terminal FAILED/CANCELLED/SUCCEEDED
   * runs must not be revived. Rollback remains separate and does not use this guard.
   */
  private assertRunEligibleForApprovalAction(
    run: { id: string; status: AgentRunStatus },
    action: 'approve' | 'reject' | 'apply' | 'resume',
  ): void {
    if (run.status === AgentRunStatus.FAILED || run.status === AgentRunStatus.CANCELLED) {
      throw new BadRequestException(
        `Cannot ${action}: agent run is ${run.status} and cannot be revived`,
      );
    }
    if (run.status === AgentRunStatus.SUCCEEDED) {
      throw new BadRequestException(
        `Cannot ${action}: agent run is already SUCCEEDED`,
      );
    }
    if (run.status === AgentRunStatus.RUNNING || run.status === AgentRunStatus.PENDING) {
      throw new BadRequestException(
        `Cannot ${action}: agent run must be WAITING_APPROVAL (current: ${run.status})`,
      );
    }
    if (run.status !== AgentRunStatus.WAITING_APPROVAL) {
      throw new BadRequestException(
        `Cannot ${action}: agent run must be WAITING_APPROVAL (current: ${run.status})`,
      );
    }
  }

  /**
   * Approve / reject / apply / resume require a verified COMPLETE proposal batch.
   * IN_PROGRESS (e.g. Nest crash mid-batch) and INCOMPLETE (partial persistence)
   * are blocked until operator recovery (C4B). Legacy NONE is never assumed complete.
   */
  private assertProposalBatchComplete(
    run: {
      proposalPersistenceStatus: ProposalPersistenceStatus;
      proposalIntendedCount: number | null;
      proposalPersistedCount: number;
    },
    action: 'approve' | 'reject' | 'apply' | 'resume',
  ): void {
    const lifecycle = lifecycleFromRun(run);
    if (!isProposalPersistenceComplete(lifecycle)) {
      throw new BadRequestException(
        `Cannot ${action}: proposal batch is not COMPLETE ` +
          `(status=${lifecycle.status}, persisted=${lifecycle.persistedCount}, ` +
          `intended=${lifecycle.intendedCount ?? 'null'})`,
      );
    }
  }

  private assertProposalBatchAcceptable(
    run: {
      id: string;
      proposalPersistenceStatus: ProposalPersistenceStatus;
      proposalIntendedCount: number | null;
      proposalPersistedCount: number;
    },
    intendedCount: number,
  ): void {
    if (
      run.proposalPersistenceStatus === ProposalPersistenceStatus.COMPLETE ||
      run.proposalPersistenceStatus === ProposalPersistenceStatus.INCOMPLETE
    ) {
      throw new BadRequestException(
        `Cannot propose file changes after proposal batch is ${run.proposalPersistenceStatus}`,
      );
    }

    if (run.proposalPersistenceStatus === ProposalPersistenceStatus.NONE) {
      // Newly tracked batch — intended count must be supplied by the caller.
      if (!Number.isInteger(intendedCount) || intendedCount < 1) {
        throw new BadRequestException('proposalIntendedCount must be a positive integer');
      }
      return;
    }

    // IN_PROGRESS — subsequent proposals must match the initialized intended count.
    if (run.proposalIntendedCount == null) {
      throw new BadRequestException(
        'Cannot propose: IN_PROGRESS batch is missing proposalIntendedCount',
      );
    }
    if (run.proposalIntendedCount !== intendedCount) {
      throw new BadRequestException(
        `proposalIntendedCount mismatch: batch expects ${run.proposalIntendedCount}, got ${intendedCount}`,
      );
    }
    if (run.proposalPersistedCount >= run.proposalIntendedCount) {
      throw new BadRequestException(
        `Cannot persist proposal beyond intended count ${run.proposalIntendedCount}`,
      );
    }
  }

  private rethrowAiEngineError(error: unknown): never {
    const message = error instanceof Error ? error.message : 'File-change proposal failed';
    if (error instanceof AiEngineUnavailableError) {
      throw new ServiceUnavailableException(message);
    }
    if (error instanceof AiEngineRequestError && error.statusCode >= 400 && error.statusCode < 500) {
      throw new BadRequestException(message);
    }
    throw new BadGatewayException(message);
  }
}

function lifecycleFromRun(run: {
  proposalPersistenceStatus: ProposalPersistenceStatus | string;
  proposalIntendedCount: number | null;
  proposalPersistedCount: number;
}): ProposalPersistenceLifecycle {
  return toProposalPersistenceLifecycle({
    status: run.proposalPersistenceStatus,
    intendedCount: run.proposalIntendedCount,
    persistedCount: run.proposalPersistedCount,
  });
}

function toApprovalSummary(approval: {
  id: string;
  status: ApprovalStatus | string;
  reason: string | null;
  decidedAt: Date | null;
  createdAt: Date;
  fileChangeId?: string | null;
}): AgentRunApprovalSummary {
  return {
    id: approval.id,
    status: approval.status as AgentRunApprovalSummary['status'],
    reason: approval.reason,
    decidedAt: approval.decidedAt?.toISOString() ?? null,
    createdAt: approval.createdAt.toISOString(),
    fileChangeId: approval.fileChangeId ?? null,
  };
}

function toBatchInput(
  approval: LinkedApprovalRow,
  agentRunId: string,
  workspaceId: string,
): ApprovalBatchInput {
  const linked =
    approval.fileChange &&
    approval.fileChangeId &&
    approval.fileChange.id === approval.fileChangeId &&
    approval.fileChange.agentRunId === agentRunId &&
    approval.fileChange.workspaceId === workspaceId
      ? approval.fileChange
      : null;
  const payload = linked ? parseFileChangeDiffPayload(linked.diff) : null;

  return {
    id: approval.id,
    status: approval.status,
    fileChangeId: approval.fileChangeId,
    linkedFileChangeId: linked?.id ?? null,
    appliedAt: payload?.appliedAt ?? null,
    rolledBackAt: payload?.rolledBackAt ?? null,
  };
}

function toApprovalPair(
  approval: LinkedApprovalRow,
  agentRunId: string,
  workspaceId: string,
): AgentRunApprovalFileChangePair {
  const summary = toApprovalSummary(approval);
  if (
    !approval.fileChangeId ||
    !approval.fileChange ||
    approval.fileChange.id !== approval.fileChangeId ||
    approval.fileChange.agentRunId !== agentRunId ||
    approval.fileChange.workspaceId !== workspaceId
  ) {
    return { approval: summary, fileChange: null };
  }

  return {
    approval: summary,
    fileChange: toFileChangeSummary(
      approval.fileChange.id,
      approval.fileChange.path,
      approval.fileChange.changeType,
      approval.fileChange.diff,
    ),
  };
}

function mapAgentRunStatus(
  status: AgentRunStatus,
): AgentRunPendingApprovalResponse['agentRunStatus'] {
  switch (status) {
    case AgentRunStatus.PENDING:
      return 'PENDING';
    case AgentRunStatus.RUNNING:
      return 'RUNNING';
    case AgentRunStatus.WAITING_APPROVAL:
      return 'WAITING_APPROVAL';
    case AgentRunStatus.SUCCEEDED:
      return 'SUCCEEDED';
    case AgentRunStatus.CANCELLED:
      return 'CANCELLED';
    case AgentRunStatus.FAILED:
    default:
      return 'FAILED';
  }
}
