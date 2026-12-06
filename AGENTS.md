# AGENTS.md — DevPilot

Instructions for AI coding agents working in this repository. Permanent engineering principles: `.devpilot/constitution.md`. Product context: `docs/PRD.md`. Setup and scripts: root `README.md` and root `package.json` (verify before assuming commands).

## Monorepo structure

npm workspaces (`apps/*`, `packages/*`):

| Path | Package | Responsibility |
| ---- | ------- | -------------- |
| `apps/web` | `@devpilot/web` | React + Vite UI. Talks to the Nest API only. |
| `apps/api` | `@devpilot/api` | NestJS REST API. Owns Prisma, PostgreSQL business data, pgvector persistence, approval records. |
| `apps/ai-engine` | `@devpilot/ai-engine` | Node HTTP AI service. Owns LangGraph, LLM/embeddings, workspace filesystem ops. |
| `packages/shared-types` | `@devpilot/shared-types` | Shared API/AI contracts, parsers, and guards. |
| `packages/config` | `@devpilot/config` | Shared TypeScript config presets. |

Default local ports (from README/env examples): web `5173`, API `3000`, AI engine `3001`.

## Ownership boundaries

### API / database

- All Prisma access and business-table writes happen in `apps/api`.
- The API orchestrates work and calls the AI engine over HTTP (`AI_ENGINE_URL`).
- Do not move database ownership into the AI engine or the web app.

### AI engine / filesystem

- LangGraph graphs, durable checkpoints (`langgraph` schema via `PostgresSaver`), and workspace `read` / `propose` / `apply` / `rollback` live in `apps/ai-engine`.
- The AI engine must never use Prisma or write business tables. It may call Nest HTTP for search, proposal persistence, and activity steps.
- The web app must never call the AI engine or model providers directly.

## Human approval for workspace file changes

- Propose ≠ apply. Approve ≠ apply. Apply ≠ resume.
- Workspace disk mutations through DevPilot require explicit human approval, then an explicit apply. Rollback and resume are separate operations.
- Do not add auto-apply or auto-resume shortcuts. See `.devpilot/constitution.md`.

## Required agent behavior

1. **Inspect before changing.** Read the existing module, tests, and shared-types contracts for the area you touch. Prefer extending current patterns.
2. **Follow the constitution.** `.devpilot/constitution.md` is authoritative for ownership, HITL, path safety, checkpointing, and security.
3. **Verify commands from the repo.** Use scripts declared in the root and workspace `package.json` files. Do not invent undocumented tooling.
4. **Test and typecheck after implementation.** Run the relevant package or root scripts, typically:
   - `npm run test` (or `npm run test -w @devpilot/<pkg>`)
   - `npm run typecheck`
5. **Avoid unrelated file changes.** Do not reformat, rename, or “clean up” files outside the task scope. Do not rewrite `README.md` unless asked.
6. **Do not invent architecture.** If ownership, APIs, status transitions, or product behavior are unclear, stop and ask the human. Prefer documenting uncertainty over guessing.
7. **Documentation vs code.** This task class and similar SDD work may be docs-only—do not modify application source, Prisma schema, or dependencies unless the human explicitly requests it.

## Uncertainty

When something is missing from code, constitution, PRD, or `package.json`:

- Ask before introducing new services, queues, auth systems, Git workflows, or schema models.
- Distinguish **implemented** behavior from **planned** items in `docs/PRD.md`.
- Treat root `README.md` as setup guidance; if it conflicts with code, trust the code and call out the conflict.
