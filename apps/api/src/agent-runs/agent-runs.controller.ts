import { Body, Controller, Get, Inject, Param, Post, UseGuards } from '@nestjs/common';
import { OperatorRecoveryGuard } from '../auth/operator-recovery.guard';
import { AgentRunsService } from './agent-runs.service';
import { FileChangeApprovalsService } from './file-change-approvals.service';

@Controller('workspaces')
export class AgentRunsController {
  constructor(
    @Inject(AgentRunsService) private readonly agentRuns: AgentRunsService,
    @Inject(FileChangeApprovalsService)
    private readonly fileChangeApprovals: FileChangeApprovalsService,
  ) {}

  @Post(':workspaceId/agent-runs')
  startRun(@Param('workspaceId') workspaceId: string, @Body() body: unknown) {
    return this.agentRuns.startRun(workspaceId, body);
  }

  @Get(':workspaceId/agent-runs/:executionId')
  getRun(
    @Param('workspaceId') workspaceId: string,
    @Param('executionId') executionId: string,
  ) {
    return this.agentRuns.getRun(workspaceId, executionId);
  }

  /** Live activity step upserts from the AI engine (no LangGraph decision changes). */
  @Post(':workspaceId/agent-runs/:executionId/activity-steps')
  upsertActivitySteps(
    @Param('workspaceId') workspaceId: string,
    @Param('executionId') executionId: string,
    @Body() body: unknown,
  ) {
    return this.agentRuns.upsertActivitySteps(workspaceId, executionId, body);
  }

  @Post(':workspaceId/agent-runs/:executionId/file-changes')
  proposeFileChange(
    @Param('workspaceId') workspaceId: string,
    @Param('executionId') executionId: string,
    @Body() body: unknown,
  ) {
    return this.fileChangeApprovals.proposeFileChange(workspaceId, executionId, body);
  }

  @Get(':workspaceId/agent-runs/:executionId/approvals/pending')
  getPendingApproval(
    @Param('workspaceId') workspaceId: string,
    @Param('executionId') executionId: string,
  ) {
    return this.fileChangeApprovals.getPendingApproval(workspaceId, executionId);
  }

  @Post(':workspaceId/agent-runs/:executionId/approvals/:approvalId/approve')
  approveFileChange(
    @Param('workspaceId') workspaceId: string,
    @Param('executionId') executionId: string,
    @Param('approvalId') approvalId: string,
  ) {
    return this.fileChangeApprovals.approveFileChange(workspaceId, executionId, approvalId);
  }

  @Post(':workspaceId/agent-runs/:executionId/approvals/:approvalId/reject')
  rejectFileChange(
    @Param('workspaceId') workspaceId: string,
    @Param('executionId') executionId: string,
    @Param('approvalId') approvalId: string,
    @Body() body: unknown,
  ) {
    return this.fileChangeApprovals.rejectFileChange(workspaceId, executionId, approvalId, body);
  }

  @Post(':workspaceId/agent-runs/:executionId/approvals/:approvalId/apply')
  applyApprovedFileChange(
    @Param('workspaceId') workspaceId: string,
    @Param('executionId') executionId: string,
    @Param('approvalId') approvalId: string,
  ) {
    return this.fileChangeApprovals.applyApprovedFileChange(workspaceId, executionId, approvalId);
  }

  @Post(':workspaceId/agent-runs/:executionId/approvals/:approvalId/resume')
  resumeAfterApply(
    @Param('workspaceId') workspaceId: string,
    @Param('executionId') executionId: string,
    @Param('approvalId') approvalId: string,
  ) {
    return this.fileChangeApprovals.resumeAfterApply(workspaceId, executionId, approvalId);
  }

  @Post(':workspaceId/agent-runs/:executionId/approvals/:approvalId/rollback')
  rollbackAppliedFileChange(
    @Param('workspaceId') workspaceId: string,
    @Param('executionId') executionId: string,
    @Param('approvalId') approvalId: string,
  ) {
    return this.fileChangeApprovals.rollbackAppliedFileChange(workspaceId, executionId, approvalId);
  }

  /**
   * Operator recovery for non-actionable incomplete / stuck proposal batches.
   * Requires OperatorRecoveryGuard (X-DevPilot-Operator-Token) + non-empty reason.
   */
  @Post(':workspaceId/agent-runs/:executionId/proposal-batch/recover-incomplete')
  @UseGuards(OperatorRecoveryGuard)
  recoverIncompleteProposalBatch(
    @Param('workspaceId') workspaceId: string,
    @Param('executionId') executionId: string,
    @Body() body: unknown,
  ) {
    return this.fileChangeApprovals.recoverIncompleteProposalBatch(
      workspaceId,
      executionId,
      body,
    );
  }
}
