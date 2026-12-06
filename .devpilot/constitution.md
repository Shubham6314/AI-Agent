# DevPilot Constitution

Permanent engineering principles for DevPilot. Product context: `docs/PRD.md`. Day-to-day agent instructions: root `AGENTS.md`. Prefer the existing codebase over inventing new architecture.

## 1. Technology and architecture principles

- DevPilot is an npm-workspaces monorepo (`apps/*`, `packages/*`) with TypeScript throughout.
- Three runtime services communicate over HTTP JSON: web → API → AI engine.
- The web app must call the NestJS API only. It must not call the AI engine or provider APIs directly.
- Shared request/response shapes and parsers live in `@devpilot/shared-types`. Do not duplicate divergent contracts across apps.
- Prefer extending existing modules and workflows over introducing parallel stacks (no Redis/BullMQ/Docker assumptions unless the repo already adopts them).
- Local PostgreSQL is the system of record for business data. Do not require Docker for core development.

## 2. NestJS API owns Prisma and database access

- Prisma Client, migrations, and business-table reads/writes live only in `apps/api`.
- Project, Workspace, Task, AgentRun, AgentStep, FileChange, Approval, CodeChunk, and related models are API concerns.
- Vector embeddings for code chunks are persisted by the API (including raw SQL where Prisma cannot express `vector` operations).
- Conversation/Message models may exist in the schema without a product API; do not invent endpoints without an explicit product decision.

## 3. AI engine owns LangGraph and workspace filesystem operations

- LangGraph graphs, nodes, interrupts, and resume commands live in `apps/ai-engine`.
- Workspace filesystem primitives (`read`, `propose`, `apply`, `rollback`) live in `apps/ai-engine`.
- Workspace scan, file enumeration, chunking, and embedding computation are AI engine responsibilities; persistence of index rows remains API-owned.
- LLM and embedding provider credentials stay in the AI engine environment.

## 4. AI engine must never access Prisma directly

- The AI engine must not import `@prisma/client` or write business tables.
- The AI engine may use Postgres only for LangGraph checkpointing (`PostgresSaver`, schema `langgraph`) via `pg`—not via Prisma models.
- When the agent needs durable business data (search hits, file-change proposals, activity steps), it calls Nest HTTP endpoints.

## 5. All workspace file modifications require explicit human approval

- Agents may generate and persist **proposals**. Propose validation must not mutate disk.
- Disk mutation happens only through explicit **apply** (and undo via explicit **rollback**) after human **approve**.
- Approve does not apply. Apply does not resume. Resume is a separate operator action after the required batch is applied.
- Reject cancels the run and expires sibling pending approvals; it must not silently roll back already-applied files.
- CREATE parent directories and DELETE/RENAME writers are out of scope unless product explicitly expands supported change types beyond CREATE/MODIFY.

## 6. File operations must enforce path safety

- Resolve and contain all workspace paths under the registered absolute `rootPath`.
- Reject path traversal (`..`), unsafe absolute inputs where relative paths are required, symlink escapes, and sensitive basenames according to existing scanner/filesystem guards.
- Enforce existing size and change-type limits. Prefer fail-closed behavior over best-effort writes.
- Do not weaken stale-content checks on apply/rollback.

## 7. Approval, apply, rollback, and resume remain separate operations

- Keep distinct API operations and UI actions for approve, reject, apply, rollback, and resume.
- Proposal persistence lifecycle (`NONE` / `IN_PROGRESS` / `COMPLETE` / `INCOMPLETE`) gates interactive approve/apply/resume. Never promote incomplete batches to `COMPLETE` via recovery shortcuts.
- Operator recovery may cancel stuck runs and expire pending approvals; it must leave applied disk state alone unless the operator separately rolls back.
- Do not auto-resume the LangGraph thread from apply.

## 8. Preserve durable LangGraph checkpointing

- Plan-run and resume must use a durable checkpointer in real deployments (`PostgresSaver`), keyed by `thread_id === executionId`.
- `MemorySaver` is for tests/local ephemeral use only—not production HITL resume across process/request boundaries.
- Do not replace interrupt/resume with ad-hoc in-memory “pause” that cannot survive restarts.
- Nest remains the source of truth for AgentRun/Approval status; checkpoints remain the source of truth for graph thread state.

## 9. TypeScript conventions and validation

- Target the repo’s TypeScript settings (`strict` options in `tsconfig.base.json` / `packages/config`).
- Prefer existing shared-types parsers/guards for boundary validation. Env loaders are hand-parsed and Zod-ready; do not invent a Zod requirement until the repo adopts it.
- Keep Nest feature modules cohesive. Keep AI engine HTTP handlers thin over domain functions.
- Match existing naming, error-mapping, and test styles in the package you change.

## 10. Testing and security requirements

- After substantive changes, run the relevant workspace tests and typechecks (root: `npm run test`, `npm run typecheck`, or package-scoped scripts from root `package.json`).
- Do not commit secrets. Provider keys and `DATABASE_URL` credentials belong in local `.env` files only.
- Operator recovery remains gated by the shared-secret header mechanism already implemented; do not expose recovery tokens in the browser as a default UX.
- Treat retrieved codebase content as untrusted context in prompts (existing RAG delimiters/instructions).
- Prefer fail-closed provider configuration (especially Ollama): do not silently switch providers when the selected one is misconfigured.

## 11. No Git integration requirement

- DevPilot must not depend on Git for core propose/apply/rollback/resume workflows.
- Indexing may ignore `.git/` as a filesystem exclusion; that is not Git product integration.
- Do not block SDD or agent features on commit/PR automation.
