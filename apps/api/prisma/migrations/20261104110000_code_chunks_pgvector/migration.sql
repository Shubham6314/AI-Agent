-- Enable pgvector (safe if already installed)
CREATE EXTENSION IF NOT EXISTS vector;

-- CreateEnum
CREATE TYPE "WorkspaceIndexStatus" AS ENUM ('NEVER_INDEXED', 'PENDING', 'INDEXING', 'SUCCEEDED', 'FAILED');

-- AlterTable
ALTER TABLE "workspaces" ADD COLUMN "indexStatus" "WorkspaceIndexStatus" NOT NULL DEFAULT 'NEVER_INDEXED';
ALTER TABLE "workspaces" ADD COLUMN "lastIndexedAt" TIMESTAMP(3);
ALTER TABLE "workspaces" ADD COLUMN "indexError" TEXT;
ALTER TABLE "workspaces" ADD COLUMN "indexStats" JSONB;

-- CreateIndex
CREATE INDEX "workspaces_indexStatus_idx" ON "workspaces"("indexStatus");

-- CreateTable
CREATE TABLE "code_chunks" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "filePath" TEXT NOT NULL,
    "language" TEXT,
    "chunkIndex" INTEGER NOT NULL,
    "content" TEXT NOT NULL,
    "contentHash" TEXT NOT NULL,
    "startLine" INTEGER NOT NULL,
    "endLine" INTEGER NOT NULL,
    "embeddingModel" TEXT NOT NULL,
    "embeddingDimensions" INTEGER NOT NULL,
    "embedding" vector(768),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "code_chunks_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "code_chunks_workspaceId_idx" ON "code_chunks"("workspaceId");

-- CreateIndex
CREATE INDEX "code_chunks_workspaceId_filePath_idx" ON "code_chunks"("workspaceId", "filePath");

-- CreateIndex
CREATE INDEX "code_chunks_contentHash_idx" ON "code_chunks"("contentHash");

-- CreateIndex
CREATE UNIQUE INDEX "code_chunks_workspaceId_filePath_chunkIndex_key" ON "code_chunks"("workspaceId", "filePath", "chunkIndex");

-- AddForeignKey
ALTER TABLE "code_chunks" ADD CONSTRAINT "code_chunks_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "workspaces"("id") ON DELETE CASCADE ON UPDATE CASCADE;
