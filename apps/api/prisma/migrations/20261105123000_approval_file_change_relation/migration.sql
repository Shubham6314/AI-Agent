-- Milestone 7.1.3A: durable optional 1:1 Approval → FileChange relationship.
--
-- Backfill limitation:
-- Existing Approval rows (if any) cannot be deterministically associated with
-- FileChange rows from timestamps/order alone. Do NOT invent historical links.
-- fileChangeId remains nullable so pre-existing Approvals are preserved as-is.
-- Development database inspection prior to this migration found 0 approvals and
-- 0 file_changes; no backfill was performed.

-- AlterTable
ALTER TABLE "approvals" ADD COLUMN "fileChangeId" TEXT;

-- CreateIndex
CREATE UNIQUE INDEX "approvals_fileChangeId_key" ON "approvals"("fileChangeId");

-- AddForeignKey
ALTER TABLE "approvals" ADD CONSTRAINT "approvals_fileChangeId_fkey" FOREIGN KEY ("fileChangeId") REFERENCES "file_changes"("id") ON DELETE SET NULL ON UPDATE CASCADE;
