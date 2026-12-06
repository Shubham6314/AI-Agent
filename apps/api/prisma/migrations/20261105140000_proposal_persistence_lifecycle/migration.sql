-- Milestone 7.1.3C4A: durable proposal-batch persistence lifecycle on AgentRun.
--
-- Legacy compatibility policy:
-- - Existing agent_runs receive NONE / null intended / persisted=0.
-- - Pre-migration Approval/FileChange rows are NOT backfilled to COMPLETE.
-- - Approve / apply / resume require COMPLETE with matching intended/persisted counts.
-- - Legacy NONE rows with orphaned or historical approvals are therefore not
--   actionable via normal approval APIs until operator recovery (C4B).
-- - Rollback of already-applied FileChanges remains available regardless.

-- CreateEnum
CREATE TYPE "ProposalPersistenceStatus" AS ENUM ('NONE', 'IN_PROGRESS', 'COMPLETE', 'INCOMPLETE');

-- AlterTable
ALTER TABLE "agent_runs" ADD COLUMN "proposalPersistenceStatus" "ProposalPersistenceStatus" NOT NULL DEFAULT 'NONE';
ALTER TABLE "agent_runs" ADD COLUMN "proposalIntendedCount" INTEGER;
ALTER TABLE "agent_runs" ADD COLUMN "proposalPersistedCount" INTEGER NOT NULL DEFAULT 0;

-- CreateIndex
CREATE INDEX "agent_runs_proposalPersistenceStatus_idx" ON "agent_runs"("proposalPersistenceStatus");
