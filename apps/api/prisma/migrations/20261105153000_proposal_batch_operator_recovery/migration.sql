-- Milestone 7.1.3C4B: durable audit payload for operator incomplete-batch recovery.
--
-- Why a new column (not AgentStep / Approval.reason alone):
-- - No AuditLog table exists in this schema.
-- - AgentStep.stepIndex is owned by LangGraph workflow persistence and is a poor
--   fit for an out-of-band operator action that must survive independently.
-- - Approval.reason only covers per-row expire/reject text; batch-level actor,
--   timestamp, and the full set of affected approval IDs belong on the AgentRun.
-- - proposalPersistenceStatus is intentionally NOT changed by recovery
--   (IN_PROGRESS / INCOMPLETE / NONE must not become COMPLETE).

ALTER TABLE "agent_runs" ADD COLUMN "proposalRecoveryAudit" JSONB;
