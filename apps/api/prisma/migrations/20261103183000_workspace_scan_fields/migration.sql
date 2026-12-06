-- CreateEnum
CREATE TYPE "WorkspaceScanStatus" AS ENUM ('NEVER_SCANNED', 'PENDING', 'SCANNING', 'SUCCEEDED', 'FAILED');

-- AlterTable
ALTER TABLE "workspaces" ADD COLUMN "scanStatus" "WorkspaceScanStatus" NOT NULL DEFAULT 'NEVER_SCANNED';
ALTER TABLE "workspaces" ADD COLUMN "lastScannedAt" TIMESTAMP(3);
ALTER TABLE "workspaces" ADD COLUMN "scanError" TEXT;
ALTER TABLE "workspaces" ADD COLUMN "scanMetadata" JSONB;

-- CreateIndex
CREATE INDEX "workspaces_scanStatus_idx" ON "workspaces"("scanStatus");
