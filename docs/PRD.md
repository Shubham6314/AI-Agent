# DevPilot Product Requirements Document (PRD)

This document describes DevPilot as implemented today and the product direction for Spec-Driven Development (SDD). It is documentation-only. Implementation details and permanent engineering rules live in code and `.devpilot/constitution.md`. Agent operating instructions live in root `AGENTS.md`.

## 1. Product vision

DevPilot is a local-first, human-in-the-loop AI coding agent platform. It helps developers understand a codebase, ask grounded questions about it, and run planning agents that propose workspace file changes—then apply those changes only after explicit human approval.

## 2. Problem DevPilot solves

Modern coding agents often blur planning, writing, and applying changes. That makes it hard to review intent, recover from partial failure, or keep durable state across pauses. DevPilot separates:

- understanding a workspace (scan, index, search, Q&A),
- planning and proposing changes,
- human approval,
- disk apply / rollback,
- resuming the agent after apply.

Durable business state lives in PostgreSQL via the NestJS API. Durable LangGraph checkpoints live in a separate Postgres schema owned by the AI engine. Workspace disk mutations are performed only by the AI engine after Nest-mediated human approval.

## 3. Target users

- Individual developers and small teams running DevPilot against local project folders.
- Operators recovering incomplete proposal batches (shared-secret recovery endpoint).

Multi-tenant SaaS auth, org administration, and hosted multi-user isolation are not product goals today.

## 4. Core product capabilities

| Capability | Description |
| ---------- | ----------- |
| Workspace registration | Register a project with an absolute local `rootPath` |
| Workspace scan | Read-only filesystem inventory (languages, frameworks, tree) |
| Code indexing | Chunk + embed workspace files into PostgreSQL/pgvector |
| Semantic search | Vector search over indexed chunks |
| Codebase Q&A | RAG answers grounded in retrieved chunks |
| Chat | Single-turn LLM chat (provider-configurable) |
| Agent plan-run | LangGraph planning → review → multi-file propose → HITL |
| Approvals | Approve or reject proposed file changes |
| Apply / rollback | Explicit disk apply and rollback after approval |
| Resume | Explicit resume of the LangGraph thread after a full batch apply |
| Operator recovery | Cancel stuck/incomplete proposal batches without inventing COMPLETE |

## 5. Existing implemented capabilities

Verified in the current monorepo (not exhaustive endpoint lists—see code and `README.md` for setup):

**Monorepo apps**

- `apps/web` — React + Vite UI (Chat, Workspaces, Codebase Q&A, Agent Tasks).
- `apps/api` — NestJS REST API + Prisma + pgvector ownership.
- `apps/ai-engine` — Node HTTP service: LLM/embeddings, LangGraph, filesystem primitives.
- `packages/shared-types` — Shared request/response contracts and parsers.
- `packages/config` — Shared TypeScript config presets.

**Backend / AI**

- Project/workspace CRUD and workspace scan via AI engine.
- Indexing pipeline (enumerate/chunk/embed in AI engine; persist vectors in API).
- Semantic search and codebase ask.
- Provider selection: Gemini, Groq, Ollama for chat; Gemini or Ollama for embeddings.
- Agent plan-run with LangGraph (`PostgresSaver` checkpoints in schema `langgraph`).
- Multi-file CREATE/MODIFY proposals persisted as `FileChange` + `Approval`.
- Proposal persistence lifecycle (`NONE` → `IN_PROGRESS` → `COMPLETE` / `INCOMPLETE`).
- Separate approve, apply, rollback, and resume operations.
- Live agent activity step upserts and web polling while `PENDING`/`RUNNING`.
- Operator recovery for incomplete proposal batches (`OperatorRecoveryGuard`).

**Frontend**

- Register/list/delete projects; scan and index workspaces.
- Chat panel; Codebase Q&A panel.
- Agent Tasks: start run, activity timeline, approval batch UI, diffs, apply/resume/rollback, operator recovery form.

**Quality tooling present**

- Root scripts: `dev`, `build`, `typecheck`, `lint`, `test`, Prisma scripts (see root `package.json`).

## 6. Planned capabilities

These are **not** implemented as product features yet (or are only partially present). Do not treat them as shipped:

| Planned / incomplete | Current reality |
| -------------------- | --------------- |
| Spec-Driven Development (SDD) | Documentation foundation (this PRD, constitution, `AGENTS.md`) only; SDD runtime/workflow not implemented |
| Full user authentication | No JWT/session user auth; only operator recovery shared-secret gate |
| Conversation / Message product APIs | Prisma models exist; no REST controllers |
| Task management UI/API | Tasks created internally for agent runs; no general Task CRUD product surface |
| DELETE / RENAME file operations | Enum values exist in Prisma; apply/rollback support CREATE/MODIFY only |
| Dedicated semantic-search UI | API + client helper exist; web has no dedicated search page |
| Redis / BullMQ job queues | Absent; agent background work is in-process |
| Docker packaging | Absent; local PostgreSQL expected |
| Zod-validated env schemas | Env loaders are structured for future Zod; not wired |
| Explicit free-form pause API | Pause is LangGraph interrupt → `WAITING_APPROVAL`, not a separate pause endpoint |
| Git integration | Not required and not implemented |

## 7. Human-in-the-loop philosophy

1. Agents may **propose** workspace file changes; they must not silently mutate the workspace.
2. Humans **approve** or **reject** proposals. Approve does not write disk.
3. Humans (via API/UI) trigger **apply**. Apply does not auto-resume the graph.
4. Humans trigger **resume** only after the required approval batch is fully applied and proposal persistence is `COMPLETE`.
5. **Rollback** is a separate operation from reject/recover.
6. Operator **recovery** may cancel stuck runs and expire pending approvals; it must not invent `COMPLETE` or silently rewrite applied disk state.

## 8. Product goals and non-goals

### Goals

- Reliable local coding-agent workflows with durable pause/resume.
- Clear ownership boundaries (API/DB vs AI engine/FS/LangGraph).
- Reviewable file proposals with path safety and explicit apply.
- Grounded codebase Q&A over indexed workspace content.
- Establish documentation that enables Spec-Driven Development without rewriting the platform.

### Non-goals (current product)

- Fully autonomous disk writes without human approval.
- AI engine direct Prisma access to business tables.
- Git commit/push/PR automation as a platform requirement.
- Multi-tenant cloud auth, billing, or org administration.
- Claiming README “Milestone 1–5.1 only” scope—that README line is stale relative to the codebase.

## 9. High-level system architecture

```
Browser (apps/web :5173)
    │  REST JSON
    ▼
NestJS API (apps/api :3000)  ── Prisma / PostgreSQL (business tables + pgvector)
    │  HTTP /internal/*
    ▼
AI engine (apps/ai-engine :3001)
    ├── LLM / embedding providers (Gemini | Groq | Ollama)
    ├── LangGraph + PostgresSaver (schema `langgraph`)
    └── Workspace filesystem (read / propose / apply / rollback)
```

**Ownership summary**

| Concern | Owner |
| ------- | ----- |
| REST API, Prisma models, vector persistence, approval records | `apps/api` |
| LangGraph graphs, checkpoints, LLM calls, workspace FS ops | `apps/ai-engine` |
| Shared contracts | `packages/shared-types` |
| Operator UI | `apps/web` (talks only to the API) |

Contracts and permanent engineering principles: `.devpilot/constitution.md`. Agent instructions: `AGENTS.md`.
