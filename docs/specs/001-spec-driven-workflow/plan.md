# Technical Plan: Spec-Driven Development Workflow

| Field | Value |
| ----- | ----- |
| Spec ID | `001-spec-driven-workflow` |
| Spec | `docs/specs/001-spec-driven-workflow/spec.md` |
| Status | Approval-ready plan (final architecture correction; documentation only) |
| Product | DevPilot |
| Related docs | `docs/PRD.md`, `.devpilot/constitution.md`, `AGENTS.md` |
| Implementation status | **Not started.** This document does not authorize code changes by itself. Follow-on `tasks.md` is out of scope for this deliverable. |
| Audit | Final comprehensive correction: single-instance AI-engine concurrency (§5.6), complete decision-payload attempt binding, Gate A/B traceability, honest verification outcomes, race-safe cancel-wait, analyze-only completeness, numeric version identity, and D1–D9 locked as selected plan decisions. |

This plan translates the SDD feature specification into an implementation approach grounded in the **current** Agent Tasks / LangGraph / Nest / shared-types architecture. It clearly separates **existing** reusable foundations from **proposed** changes. Corrections below keep the architecture; they do **not** redesign the Agent Tasks graph, 7.1.3F allowlist, review/proposal gates, or file HITL lifecycle.

---

## 0. Executive summary

SDD extends the existing Agent Tasks plan-run. It does **not** introduce a parallel agent stack, Redis/BullMQ, Docker, Git workflows, Conversation/Message APIs, or DELETE/RENAME apply support.

**Selected shape (D1–D9 locked in §19; ready for `tasks.md`):**

1. After codebase analysis, generate a structured **Feature Specification** (JSON contract in `@devpilot/shared-types`) into draft state only.
2. Pause the LangGraph thread with a **second durable interrupt** for human **specification approval** (distinct from file-change approval); set `executionStatus = WAITING_SPEC_APPROVAL` before `interrupt()` (**D1**).
3. Persist the specification as Nest/Prisma **business data** via dedicated `FeatureSpecificationVersion` (**D4**); keep draft + **immutable approved snapshot** channels in LangGraph state. JSON is authoritative; Markdown is derived only (**D2**).
4. Route after decision via `routeAfterSpecificationDecision` (APPROVE→plan, REVISE→specification, REJECT→finalize). Gate planning on the **approved** snapshot when SDD is enabled. Ambiguities block approve unless revised or explicitly accepted (**D3**).
5. Reuse Milestone **7.1.3F** allowlist helpers as the auto-draft starting scope; after approval, approved-spec `allowedFiles` / `forbiddenFiles` are effective scope with exact paths + directory prefixes only (**D6**). Path safety remains mandatory.
6. Apply **two** deterministic validation gates (**D7**): Gate A after breakdown / before proposal Stage A (task identity + requirement links); Gate B after proposal drafts / before Nest persistence (path scope + proposal `requirementIds`/`taskIds` resolution).
7. Keep propose → approve → apply → rollback → resume unchanged for disk mutations; use a crash-safe Nest lease protocol plus **process-local** AI-engine single-flight keyed by `executionId` under a **v1 single-instance AI-engine deployment** (§5.6). Checkpoint owner/in-flight/consumed fields are durable recovery evidence — **not** distributed locks.
8. Add deterministic **analyze-only / execution-intent** protection (§3.6) so analysis/explanation tasks cannot enter proposal generation (SDD and non-SDD). Analysis-only specs use analysis-oriented completeness rules (no forced invented FR/AC).
9. Roll out behind an **opt-in** `sddEnabled` flag on start-run, default `false` (**D9**).
10. Spec-wait recovery uses operator-guarded cancel-wait (**D8**). Terminals: human reject / cancel-wait → `CANCELLED`; technical generation/validation failure → `FAILED` (§21.4). Specification reopen after approval is **out of scope for v1**.
11. UI: `SpecificationReviewPanel` inside existing Agent Tasks (**D5**). Verification is a lightweight **coverage assessment** with honest per-criterion outcomes — not a claim that tests ran unless evidence exists (§9 / §18 Phase 5).

---

## 1. Current architecture and reusable components

### 1.1 Runtime topology (existing)

```
Browser (apps/web)
  → NestJS API (apps/api)  — Prisma business data, approvals, activity steps
    → AI engine (apps/ai-engine) — LangGraph, LLM, workspace FS propose/apply/rollback
```

Ownership (constitution / `AGENTS.md`):

| Concern | Owner today |
| ------- | ----------- |
| Prisma / AgentRun / AgentStep / FileChange / Approval | `apps/api` |
| LangGraph graph, `PostgresSaver` (`langgraph` schema), interrupts | `apps/ai-engine` |
| Workspace path safety + apply/rollback | `apps/ai-engine` |
| Shared contracts/parsers | `packages/shared-types` |
| Agent Tasks UI | `apps/web` → API only |

### 1.2 Current LangGraph plan-run (existing)

Implemented in `apps/ai-engine/src/agents/graph.ts`:

```
START
  → supervisorNode
  → analysisNode
  → planningNode
  → reviewNode
      ├─ (reject, revisions left) → planningNode
      ├─ (approved) → breakdownNode
      └─ (exhausted / failed) → finalizeNode
  → proposeFileChangeNode
      ├─ (WAITING_APPROVAL + proposals) → waitForHumanApprovalNode → postApprovalNode → finalizeNode
      └─ (no proposals / failed) → finalizeNode
  → END
```

Durable pause today: `waitForHumanApprovalNode` calls LangGraph `interrupt()`; Nest keeps `AgentRun.status = WAITING_APPROVAL` only when proposal persistence is `COMPLETE`. Resume is an **explicit** Nest → AI-engine call with `action: 'continue_after_apply'` (`Command({ resume })`). Approve ≠ apply ≠ resume.

### 1.3 Existing reusable foundations (do not rebuild)

| Foundation | Location | Role for SDD |
| ---------- | -------- | ------------ |
| Deterministic file allowlist extraction/enforcement (7.1.3F) | `task-constraints.ts` (`extractTaskFileConstraints`, `normalizeConstraintFilePath`, `validatePathsAgainstAllowlist`, …) | Seed / enforce `allowedFiles`; extend for denylist; **extend** with deterministic `extractTaskExecutionIntent` for analyze-only (§3.6) |
| Retrieved inventory + grounded analysis | `buildRetrievedFileInventory`, `composeGroundedAnalysis`; state channels `retrievedFileInventory`, `allowedFilePaths` | Keep inventory authoritative vs model prose (AC-011) |
| Deterministic review gate | `createReviewNode` allowlist check **before** LLM review | Same pattern vs approved-spec scope (AC-004) |
| Deterministic proposal gates | `propose-file-change.ts` Stage A/B/batch allowlist; fail whole batch | Same pattern + no partial actionable persistence (AC-005) |
| Structured LLM JSON helper | `llm-json.ts` `generateJsonObject` / `parseJsonObject` | Spec generation structured output |
| Activity reporting | `graph.ts` `withActivityReporting` + Nest `activity-steps` | New nodes report as timeline stages |
| HITL file-change lifecycle | Nest `file-change-approvals.service.ts` + web `ApprovalBatchPanel` | Preserve unchanged (AC-008) |
| Proposal persistence lifecycle | `NONE` → `IN_PROGRESS` → `COMPLETE` / `INCOMPLETE` | Unchanged; SDD adds earlier scope fail-closed gate |
| Operator recovery | `recover-incomplete` + `OperatorRecoveryPanel` | Unchanged; no silent COMPLETE |
| Checkpointing | `checkpointer.ts` `PostgresSaver`; `thread_id === executionId` | Spec interrupt must use same durable pattern |
| Run orchestration | Nest `agent-runs.service.ts` background invoke + `persistWorkflowResult` snapshot on `final` / `awaiting_human` | Extend for spec-wait status + snapshot |
| Agent Tasks UI shell | `AgentTasksPanel`, timeline, polling, session restore | Add spec review panel; no product redesign |

### 1.4 What is **not** SDD today

- No structured feature specification artifact (§4 of `spec.md`).
- No human **specification** approval distinct from file-change approval.
- No planning gate on an approved specification.
- No structured `forbiddenFiles` denylist in graph state.
- No formal `FR-###` / `AC-###` traceability through tasks/proposals/verification.
- No dedicated post-resume verification stage tied to acceptance criteria.
- No product “SDD enabled” run mode (`docs/PRD.md` lists SDD as planned only).

### 1.5 Relevant persistence reality (existing)

- `AgentRun` stores status + proposal-batch lifecycle fields; **not** a full workflow JSON blob.
- Durable workflow snapshot for UI is reconstructed primarily from `AgentStep.output` on `final` / `awaiting_human` (see `getRun`).
- While `RUNNING`/`PENDING`, `getRun` returns live steps but **nulls** analysis/plan fields—UI relies on activity steps until a wait/final snapshot exists.
- `Approval` rows are **file-change** decisions (1:1 with `FileChange`), not requirement/specification approvals.
- AI engine never touches Prisma business tables; it calls Nest HTTP for search, proposals, and activity steps.

---

## 2. Proposed SDD architecture (integrated into Agent Tasks)

### 2.1 Principle

**Extend** the existing plan-run graph and Agent Tasks UX. When SDD is disabled for a run, behavior remains today’s path (`analysis → planning → …`). When enabled, insert Specification + Spec Approval between analysis and planning, then keep the rest of the pipeline.

### 2.2 Proposed end-to-end flow

```
User Task (+ optional sddEnabled)
  → Supervisor
  → Codebase Analysis (+ 7.1.3F constraints + inventory + deterministic executionIntent)
        ├─ executionIntent=ANALYZE_ONLY + !sddEnabled → Finalize (analysis result; no planning/propose)
        └─ otherwise continue
  → [SDD] Specification generation (draft only; analysis-oriented shape when ANALYZE_ONLY)
  → [SDD] Human Specification Approval (LangGraph interrupt; executionStatus=WAITING_SPEC_APPROVAL; no disk)
        ├─ APPROVE → continue (ANALYZE_ONLY → Finalize SUCCEEDED; else planning)
        ├─ REVISE  → regenerate specification (new version)
        └─ REJECT  → Finalize CANCELLED (no planning)
  → Implementation Plan   ← consumes approvedFeatureSpecification only (IMPLEMENTATION_ALLOWED)
  → Review (deterministic scope gate first, then LLM)
  → Implementation Tasks
  → [SDD] Gate A: taskTraceabilityValidation (task ids + requirementIds vs approved FR/NFR/AC)
  → File Change Proposal Stage A/B (existing; hard-blocked when ANALYZE_ONLY)
  → [SDD] Gate B: proposalTraceabilityValidation (paths + proposal requirementIds/taskIds)
        → only then Nest proposal persistence
  → Human File-Change Approval (existing interrupt / WAITING_APPROVAL)
  → Apply (existing)
  → Resume (existing continue_after_apply)
  → [SDD] Lightweight Verification (honest AC coverage assessment; no false VERIFIED)
  → Finalize
```

### 2.3 Two human approvals (must remain distinct)

| Kind | Approves | Nest/UI surface | Disk |
| ---- | -------- | --------------- | ---- |
| Specification approval | WHAT to build | New Agent Tasks panel + new API | None |
| File-change approval | WHICH CODE may later apply | Existing `ApprovalBatchPanel` | None until Apply |

Rejecting a specification must not create file proposals. Rejecting file changes must not rewrite the approved specification. No auto-apply / auto-resume.

### 2.4 Ownership under SDD

| Artifact | Working copy | Durable business source of truth |
| -------- | ------------ | -------------------------------- |
| Draft / approved specification | LangGraph state channels | Nest/Prisma `FeatureSpecificationVersion` (**D4**) |
| Graph thread pause/resume | `PostgresSaver` checkpoint | Nest `AgentRun.status` for operator/UI |
| File proposals / approvals | Checkpoint summaries | Existing `FileChange` + `Approval` |
| Activity timeline | Graph steps | Existing `AgentStep` upserts |

AI engine still **must not** write Prisma business tables; it persists specifications via Nest HTTP (same pattern as file proposals / activity).

---

## 3. Proposed LangGraph changes and node flow

### 3.1 Existing vs proposed topology

**Existing edges (keep):**

- `START → supervisor → analysis`
- `planning → review` with revision loop
- `breakdown → propose → waitForHumanApproval → postApproval → finalize`

**Proposed edges when `sddEnabled`:**

```
analysisNode
  → routeAfterAnalysis                 // NEW thin router (also used when SDD off)
        ├─ ANALYZE_ONLY → (SDD still enabled) specificationNode  // document analysis; never propose
        └─ else → specificationNode
  → waitForSpecificationApprovalNode   // sets executionStatus=WAITING_SPEC_APPROVAL; interrupt()
  → routeAfterSpecificationDecision    // conditional — never a bare edge to planning
        ├─ APPROVE + ANALYZE_ONLY → finalizeNode   // useful analysis/spec; no planning/propose
        ├─ APPROVE → planningNode
        ├─ REVISE  → specificationNode
        └─ REJECT  → finalizeNode      // terminal CANCELLED; no planning
  → … (existing planning → review → breakdown)
  → taskTraceabilityValidationNode     // Gate A — before Stage A (§12.2)
  → proposeFileChangeNode              // Stage A/B; hard-refuses ANALYZE_ONLY; Gate B before Nest persist
  → … (existing file HITL)
  → postApprovalNode
  → verificationNode                   // new lightweight honest coverage assessment
  → finalizeNode
```

**When `sddEnabled` is false:** `routeAfterAnalysis`: `ANALYZE_ONLY → finalizeNode`; else keep `analysisNode → planningNode` (today’s edge). `specificationNode` / wait / verification / Gate A may be omitted from the graph compile path via conditional edges (prefer omit to avoid fake interrupts).

### 3.2 New / changed nodes

| Node | Status | Responsibility |
| ---- | ------ | -------------- |
| `analysisNode` | **Change** | Also set `executionIntent` via `extractTaskExecutionIntent` (§3.6); keep existing 7.1.3F allowlist/inventory behavior. |
| `specificationNode` | **New** | LLM structured JSON → parse/validate FeatureSpecification (implementation or analysis-oriented shape per `executionIntent`); merge deterministic constraints from analysis; write **draft only** to `featureSpecification`; clear any stale pending decision; report activity step `type: 'specification'`. Must **not** write `approvedFeatureSpecification` / `approvedSpecificationVersion`. |
| `routeAfterAnalysis` | **New routing fn** | After analysis: non-SDD `ANALYZE_ONLY` → `finalizeNode`; SDD `ANALYZE_ONLY` → `specificationNode`; else existing SDD/non-SDD next hop. See §3.6. |
| `waitForSpecificationApprovalNode` | **New** | Set `executionStatus = 'WAITING_SPEC_APPROVAL'` **before** `interrupt({ type: 'WAITING_FOR_SPECIFICATION_APPROVAL', … })`; clear prior attempt owner/in-flight/consumed channels on new wait entry. On resume: process-local single-flight (§5.6); validate complete decision identity (§3.5); persist `specResumeConsumedAttemptId` + `specResumeConsumedDecision` (full payload fingerprint) with decision side effects; **no disk**, no proposals. Then exit to `routeAfterSpecificationDecision`. |
| `routeAfterSpecificationDecision` | **New routing fn** | Explicit conditional edges (same pattern as `routeAfterReview` / `routeAfterPropose`). Includes APPROVE+ANALYZE_ONLY → finalize. See §3.5 / §3.6. |
| `planningNode` | **Change** | When SDD on: require `specificationStatus === 'APPROVED'` **and** non-null `approvedFeatureSpecification` + `approvedSpecificationVersion` (**numeric** version); prompt/gates consume **only** the approved snapshot, never `featureSpecification` draft. |
| `reviewNode` | **Change** | Deterministic gate uses effective scope from **approved** snapshot (allow + forbid); LLM review evaluates against approved requirements / AC coverage. |
| `breakdownNode` | **Change** | Ensure each `AgentActionableTask` keeps its existing stable `id`; prompt tasks to include `requirementIds` against approved FR/NFR/AC IDs; parse structured IDs. |
| `taskTraceabilityValidationNode` | **New (Gate A)** | After breakdown, **before** Stage A: validate every implementation task has stable `id`, non-empty `requirementIds`, and every id resolves against approved FR/NFR/AC; validate approved scope + required specification fields; refuse `ANALYZE_ONLY`. Does **not** validate proposal fields (they do not exist yet). |
| `proposeFileChangeNode` | **Change** | Effective scope from approved snapshot; hard-refuse `ANALYZE_ONLY`; keep Stage A/B fail-closed batch behavior. After drafts exist, run **Gate B** (§12.2) before any Nest proposal persistence: path allow/deny + proposal `requirementIds`/`taskIds` resolution. |
| `verificationNode` | **New (v1 light)** | After file resume: emit honest per-AC coverage assessment into steps (human-visible). Default outcome when no checks executed: `NOT_RUN` / `NEEDS_HUMAN_REVIEW` — never invent `VERIFIED` from an LLM checklist alone. Does not auto-apply or mutate disk. |
| `waitForHumanApprovalNode` / apply / resume | **Reuse** | Unchanged semantics (`WAITING_APPROVAL`, apply-before-resume). |

### 3.5 `routeAfterSpecificationDecision` (required)

Mirrors existing `routeAfterReview` / `routeAfterPropose` in `graph.ts`. **An unapproved or rejected specification must never reach `planningNode`.**

| Decision | Graph state after resume handling | Next node |
| -------- | -------------------------------- | --------- |
| `APPROVE` (implementation intent) | `specificationStatus = APPROVED`; populate `approvedFeatureSpecification` + `approvedSpecificationVersion` (**numeric** `version`) from the decided draft; keep draft channel for audit | `planningNode` |
| `APPROVE` + `executionIntent=ANALYZE_ONLY` | Same approved snapshot population; **do not** enter planning/propose | `finalizeNode` with analysis + approved analysis-oriented spec; AgentRun **`SUCCEEDED`** (no FileChange/Approval) |
| `REVISE` | `specificationStatus = DRAFT` (or equivalent pre-pending); set revision feedback; version increments in `specificationNode`; **v1 revise-before-first-approval only** (reopen-after-approve is out of scope — §5.7) | `specificationNode` |
| `REJECT` | `specificationStatus = REJECTED`; approved channels remain null/unset | `finalizeNode` with terminal **`CANCELLED`** (human rejection; no proposals) — see §21.4 |

**Resume payload (AI engine):**

```
{
  action: 'continue_after_specification_decision',
  decision: 'approve' | 'reject' | 'revise',
  specificationVersion: number,          // numeric FeatureSpecificationVersion.version (NOT Prisma row id)
  resumeAttemptId: string,               // Nest durable attempt UUID — process-local single-flight key
  decisionPayloadFingerprint: string,    // hash of complete canonical decision payload (below)
  acceptedAssumptionIds?: string[],      // approve only
  feedback?: string,                     // revise (required when revise)
  reason?: string                        // reject optional
}
```

**Complete decision identity (required):** Nest and AI-engine bind every attempt to the **entire** canonical decision payload, not merely `{ decision, specificationVersion, resumeAttemptId }`. Canonical fields (deterministic JSON / hash input):

- `decision`
- `specificationVersion` (numeric)
- `resumeAttemptId`
- `acceptedAssumptionIds` (sorted; approve)
- `feedback` (revise)
- `reason` (reject)

`decisionPayloadFingerprint` = deterministic hash/canonical serialization of those fields. Persist the same fingerprint on Nest (`pendingDecision` / attempt row) and in checkpoint `specResumeConsumedDecision`.

| Retry case | Behavior |
| ---------- | -------- |
| Same `resumeAttemptId` + **identical** complete payload | Idempotent (in-progress ack or consumed ack) |
| Same `resumeAttemptId` + **changed** payload | **Reject** as idempotency conflict (`409` / `RESUME_ATTEMPT_PAYLOAD_MISMATCH`) — never silently alter the human decision |
| Different `resumeAttemptId` while an active owner / single-flight holder exists | **Reject** — do not steal ownership; do not advance the graph |

**Decision validation (wait node / resume path):**

1. Enter process-local per-`executionId` single-flight (§5.6) before applying any decision side effects.
2. Current checkpoint `executionStatus === 'WAITING_SPEC_APPROVAL'` **or** this `resumeAttemptId` already equals `specResumeConsumedAttemptId` **with matching complete decision identity / fingerprint** (idempotent ack path).
3. `action === 'continue_after_specification_decision'` (never accept `continue_after_apply` here).
4. `decision` is one of `approve` | `reject` | `revise`.
5. `specificationVersion` matches the pending draft **numeric** version in graph (reject mismatch). Nest resolves the Prisma row by `agentRunId + version`.
6. Approve: draft present + parseable; ambiguities empty **or** covered by `acceptedAssumptionIds`; intent-aware completeness rules (§4.2 — implementation FR/AC strict; analysis-oriented allows N/A with rationale; never invent FR/AC for ANALYZE_ONLY).
7. Revise: non-empty `feedback`.
8. Reject: allowed with optional `reason`.
9. On first successful consume: persist `specResumeConsumedAttemptId` + `specResumeConsumedDecision` (including fingerprint + full identity fields) in the **same** graph state update that applies the decision (before routing).

**Graph state update then routing:** apply the table above, then `routeAfterSpecificationDecision` returns the next node name. Do **not** use a fixed edge `waitForSpecificationApprovalNode → planningNode`.

### 3.6 Deterministic analyze-only / execution-intent protection (required)

**Problem (AC-009 / AC-010):** An analyze/explain-only task (historical ProductController case) can still drift into invented implementation planning or file proposals when enforcement is only an LLM prompt or a model-written non-goal.

**Smallest compatible foundation:** extend Milestone **7.1.3F** `task-constraints.ts` — do **not** invent a parallel agent workflow or a second graph.

#### Detection (deterministic; not LLM)

Add `extractTaskExecutionIntent(userTask): TaskExecutionIntent` beside `extractTaskFileConstraints`:

| Intent | Meaning |
| ------ | ------- |
| `ANALYZE_ONLY` | Task states an **explicit whole-task** read-only / analysis-only intent: analysis/explanation/description/review **of the task as a whole**, **and** an explicit prohibition of modifications / implementations / proposals / code changes for the task |
| `IMPLEMENTATION_ALLOWED` | Default when whole-task analyze-only patterns do **not** match, including ambiguous or mixed instructions |

Match with rule/regex patterns only (same family as controller/path restrict patterns). **Required conjunction for `ANALYZE_ONLY`:**

1. **Whole-task analyze/read-only cue**, for example: `analysis only`, `analyze only`, `read-only`, `read only analysis`, `explanation only`, unambiguous compounds like `analyze … do not modify anything` / `explain … without making changes`.
2. **Whole-task prohibit-implement cue**, for example: `do not (modify|change|edit|update|implement|create|propose) (any |code|files|the codebase)`, `no (code )?changes`, `without (modifying|changing|editing) (anything|code|files)`.

**Must NOT classify as `ANALYZE_ONLY`:**

- Generic negative **file/scope** constraints alone (e.g. “do not create a controller”, “do not modify this particular file”, “leave `X.ts` alone”) — these remain 7.1.3F allow/deny / constraint notes, not execution-intent signals.
- Soft caution prose alone (“be careful”, “prefer minimal changes”).
- Tasks that also contain **explicit implementation instructions** (e.g. “implement”, “add endpoint”, “create service”, “propose file changes”) — explicit implementation wins → `IMPLEMENTATION_ALLOWED`.
- **Mixed / contradictory** instructions (analyze-only cues **and** implementation cues) → do **not** silently choose read-only; keep `IMPLEMENTATION_ALLOWED` (documented default for ambiguity).

Ambiguous tasks stay `IMPLEMENTATION_ALLOWED` (existing behavior preserved).

#### State + where it is set

| Piece | Change |
| ----- | ------ |
| Graph channel | `executionIntent: 'ANALYZE_ONLY' \| 'IMPLEMENTATION_ALLOWED'` (default `IMPLEMENTATION_ALLOWED`) |
| `analysisNode` | Call `extractTaskExecutionIntent(state.userTask)` and write the channel (same place 7.1.3F constraints are applied) |
| Prompts | May restate intent for the model, but **must not** be the only enforcement |

#### Enforcement (graph + propose; defense in depth)

| Mode | Routing / gate |
| ---- | -------------- |
| Non-SDD + `ANALYZE_ONLY` | `routeAfterAnalysis` → `finalizeNode` after analysis. **Skip** planning, review, breakdown, propose. Run ends **`SUCCEEDED`** with a useful analysis result. **No** `FileChange` / `Approval` rows. |
| SDD + `ANALYZE_ONLY` | Still may enter `specificationNode` + spec wait (document findings with **analysis-oriented** completeness — §4.2). `routeAfterSpecificationDecision`: `APPROVE` → `finalizeNode` (**not** `planningNode`); `REJECT` → `finalizeNode` **`CANCELLED`**. Never planning → Gate A → propose. |
| Either mode | `proposeFileChangeNode` / Stage A **and** Gate A / Gate B hard-refuse `ANALYZE_ONLY` (no Nest proposal persistence) even if a routing bug occurs. |
| `IMPLEMENTATION_ALLOWED` | Unchanged existing non-SDD path; SDD path unchanged aside from other SDD rules. |

**Invariants:**

- Analyze-only must **not** enter planning, breakdown, Gate A/B, or implementation proposal generation.
- Analyze-only must **not** create `FileChange` or `Approval` records.
- Analyze-only must finish with a useful analysis result (and, when SDD approve path used, the approved analysis-oriented specification snapshot).
- Approving an analysis-only specification finalizes **`SUCCEEDED`** without implementation tasks or file proposals.
- Restriction must **not** depend solely on an LLM prompt or a model-generated `nonGoals[]` entry.
- Do not invent a parallel agent stack; only extend `task-constraints` + conditional edges on the existing plan-run graph.

### 3.3 Interrupt model (**D1** — selected)

Approaches considered (`spec.md` §18.3):

| Approach | Pros | Cons |
| -------- | ---- | ---- |
| **A. Second LangGraph `interrupt`** (**selected**) | Matches constitution durable pause/resume; survives process restart; mirrors file-change wait | Requires new Nest status + resume action; `run.ts` must distinguish interrupt kinds |
| B. Nest-only gate (finish analysis HTTP call, wait for approve, then start new graph invoke for planning) | Simpler Nest mental model | Breaks single-thread checkpoint continuity; risks restarting planning without durable mid-run state; invents a second orchestration path |
| C. Soft “RUNNING with pending step” without interrupt | No new status | Not durable; violates constitution §8 |

**Selected plan decision (D1):** Approach A — second interrupt in `waitForSpecificationApprovalNode`, same checkpointer, `thread_id === executionId`, with distinct Nest/shared-types status `WAITING_SPEC_APPROVAL`.

### 3.4 Interrupt detection in `run.ts` (proposed)

Today `isInterrupted(finalState)` always maps to file-approval `withAwaitingHumanStep`. Proposed:

- Inspect interrupt payload `type` **or** graph channels (`executionStatus`, `specificationStatus`, presence of proposals).
- If interrupt / `executionStatus === 'WAITING_SPEC_APPROVAL'` → return workflow status `WAITING_SPEC_APPROVAL` with step type `awaiting_specification` snapshot (include draft specification; **no** invented proposals; approved snapshot null until decided).
- If `WAITING_FOR_HUMAN_APPROVAL` / `executionStatus === 'WAITING_APPROVAL'` → existing file-approval path (`awaiting_human`).

**Shared-types status changes (required):**

- Extend `AgentExecutionStatus` / workflow status unions with `WAITING_SPEC_APPROVAL`.
- Keep `WAITING_APPROVAL` meaning **file-change wait only**.
- Spec resume request type distinct from `AgentWorkflowResumeRequest` (`continue_after_apply`).

Resume entry points must remain **separate**:

- Spec resume: Nest decide endpoints → AI engine with `action: 'continue_after_specification_decision'` + `resumeAttemptId` + complete decision payload / fingerprint (§5.6 Nest protocol + process-local single-flight).
- Spec inspect: Nest recovery uses read-only checkpoint inspect (§5.6) — never treat `WAITING_SPEC_APPROVAL` alone as idle.
- File resume: existing `continue_after_apply` only after batch apply, still gated on `WAITING_APPROVAL` + proposal `COMPLETE` + apply-before-resume.

Do not overload `continue_after_apply` for specification decisions. File resume must retain existing `WAITING_APPROVAL` and apply-before-resume safeguards.

---

## 4. Specification generation and structured output validation

### 4.1 Spec format (**D2** — selected)

Approaches (`spec.md` §18.9):

| Format | Pros | Cons |
| ------ | ---- | ---- |
| **JSON schema + shared-types parsers** (**selected**) | Matches existing `generateJsonObject` + hand parsers; queryable IDs; gateable | Less “document-like” for humans |
| Markdown-only with required headings | Readable | Weak machine validation; brittle parsing |
| Both (JSON authority + Markdown render) | Best of both for UI | Extra transform; dual storage risk if both treated as sources of truth |

**Selected plan decision (D2):** JSON object is the **authoritative** artifact in `@devpilot/shared-types`. UI may render Markdown **derived from JSON only** — Markdown is never a second source of truth and is not stored as authoritative content.

### 4.2 Proposed shared type (conceptual — not implementation code)

`FeatureSpecification` sections per `spec.md` §4, with intent-aware completeness:

**Common fields (both intents):**

- `objective` (required, non-empty)
- `constraints[]`
- `allowedFiles: string[] | null`
- `forbiddenFiles: string[]` (default `[]`; new capability)
- `nonGoals[]`
- `assumptions[]` (`id?`, `text`, `acceptedByHuman?: boolean`)
- `ambiguitiesRequiringClarification[]`
- `evidenceRefs[]` (inventory paths / chunk refs; recommended)
- `specificationKind: 'IMPLEMENTATION' | 'ANALYSIS'` (aligned with `executionIntent` at generation time)

**`IMPLEMENTATION` (when `executionIntent=IMPLEMENTATION_ALLOWED`):**

- `functionalRequirements[]` (`id: FR-###`, `text`) — **required non-empty** at approve
- `nonFunctionalRequirements[]` (`id: NFR-###`, `text`) — may be empty if N/A with rationale
- `acceptanceCriteria[]` (`id: AC-###`, `text`) — **required non-empty** at approve
- `testingRequirements[]`
- Empty FR/AC lists at approve → **hard fail** (do not invent requirements to unblock)

**`ANALYSIS` (when `executionIntent=ANALYZE_ONLY`):**

- Analysis-oriented sections (findings, observed behavior, questions, evidence) instead of forcing invented implementation FR/AC.
- Implementation FR/NFR/AC may be represented as **not applicable** with an explicit `implementationRequirementsApplicable: false` (or equivalent) **plus** a non-empty `implementationRequirementsNotApplicableRationale` / `rationale` field when the schema requires those arrays.
- Do **not** invent fake FR/AC solely to satisfy implementation completeness rules.
- Approving an analysis-oriented specification still finalizes successfully (§3.6) with **no** implementation tasks or file proposals.

`requirementIds` on downstream artifacts (when implementation path runs) may be derived from FR/NFR/AC lists rather than duplicated on the specification root.

Add `parseFeatureSpecification(unknown, { intent })` that:

- Requires object shape and non-empty `objective` when SDD active.
- Applies **intent-specific** completeness rules (above).
- Normalizes paths via the same rules as `normalizeConstraintFilePath` (reject absolute / `..`; `\` → `/`).
- Rejects silently omitted constraint sections when analysis notes indicate an intended restriction.
- Does **not** invent `allowedFiles` from ambiguous controller matches.

### 4.3 Generation algorithm (proposed)

1. Inputs: `userTask`, grounded `analysis`, `retrievedFileInventory`, `allowedFilePaths` / `taskConstraintNotes` from analysis (7.1.3F).
2. LLM returns JSON draft via `generateJsonObject`.
3. Deterministic post-processing:
   - If analysis resolved a non-empty allowlist → set/overwrite draft `allowedFiles` from that allowlist for **auto-generated** drafts (model cannot silently widen). See §11.1 allowlist authority.
   - If constraint notes record ambiguity → copy into `ambiguitiesRequiringClarification`; **do not** invent allowlist.
   - Seed `evidenceRefs` from inventory paths.
   - Assign stable IDs if model omitted them (deterministic numbering in parser), but never invent requirements text.
4. Write result only to `featureSpecification` (draft). Never mutate `approvedFeatureSpecification` here.
5. Validation failure → node FAILED / run FAILED with explicit error (fail closed), not unconstrained fallback when a restriction was clearly intended.

### 4.4 Authority after approval

Once approved:

- `specificationStatus === 'APPROVED'`.
- `approvedFeatureSpecification` holds the **immutable** approved JSON snapshot.
- `approvedSpecificationVersion` holds the **numeric** `FeatureSpecificationVersion.version` (per-AgentRun version counter). Nest resolves the Prisma row by `agentRunId + version`. **Never** interchange Prisma row `id` with numeric `version`.
- Planning, review, breakdown, Gate A/B, proposal generation, and verification consume **only** `approvedFeatureSpecification` + `approvedSpecificationVersion` — never the mutable `featureSpecification` draft.
- Original `userTask` remains auditable provenance on the run.

Only the **approval** operation may populate the approved channels (§5.6). A revision creates a **new** version row; it must not mutate an already approved version row or overwrite the approved snapshot in place. Draft revisions create new version rows; approved content is immutable.

---

## 5. Specification approval and checkpoint/resume behavior

### 5.1 State channels (proposed additions on `AgentStateAnnotation`)

| Channel | Purpose |
| ------- | ------- |
| `sddEnabled: boolean` | Run mode |
| `featureSpecification: FeatureSpecification \| null` | **Editable draft only** (generation / revision working copy) |
| `approvedFeatureSpecification: FeatureSpecification \| null` | **Immutable** approved snapshot; null until approve; consumed by planning/review/propose/validation |
| `approvedSpecificationVersion: number \| null` | **Numeric** approved `FeatureSpecificationVersion.version`; null until approve. Not the Prisma row `id`. |
| `specificationStatus: 'NONE' \| 'DRAFT' \| 'PENDING_APPROVAL' \| 'APPROVED' \| 'REJECTED'` | Spec lifecycle (graph view) |
| `specificationVersion: number` | Current draft **numeric** version (increments on regenerate/revise) |
| `specificationDecisionNotes: string \| null` | Human reject/revise reason / feedback |
| `forbiddenFilePaths: string[]` | Effective denylist copied from **approved** snapshot (or empty) |
| `executionIntent: 'ANALYZE_ONLY' \| 'IMPLEMENTATION_ALLOWED'` | Deterministic analyze-only flag from §3.6; set in `analysisNode` |
| `specResumeOwnerAttemptId: string \| null` | Last attempt recorded as owner for durable **recovery/stale-attempt evidence**. Null while idle at wait or cleared when a new wait interrupt is entered. **Not** a distributed lock. |
| `specResumeInFlightAttemptId: string \| null` | Attempt last marked in-flight; may be orphaned after engine crash. Durable recovery evidence only. |
| `specResumeConsumedAttemptId: string \| null` | Attempt that **successfully consumed** this interrupt; part of authoritative consumption proof. |
| `specResumeConsumedDecision: SpecResumeDecisionIdentity \| null` | Durable **complete decision identity** recorded with consumption: `{ resumeAttemptId, decision, specificationVersion, decisionPayloadFingerprint, acceptedAssumptionIds?, feedback?, reason? }`. Authoritative for which decision was consumed. |
| Effective allowlist | After approve: update existing `allowedFilePaths` / `hasExplicitFileAllowlist` from **approved** snapshot so 7.1.3F gates keep working |

**Version identity (standardized):**

| Concept | Meaning |
| ------- | ------- |
| `FeatureSpecificationVersion.id` | Prisma row UUID/cuid — internal DB identity only |
| `FeatureSpecificationVersion.version` | Numeric per-`AgentRun` version counter |
| Graph `specificationVersion` / `approvedSpecificationVersion` | Always the **numeric** version |
| Resume payloads `specificationVersion` | Always the **numeric** version |
| Nest row lookup | Resolve by `agentRunId + version` — never treat row `id` as version |

**Authoritative identities for recovery:**

| Identity | Authority | Where recorded |
| -------- | --------- | -------------- |
| Nest `resumeAttemptId` + payload fingerprint | Nest Prisma `FeatureSpecificationVersion` (and optional AgentRun denorm) | Nest business SoT for “which attempt Nest is driving” and which complete payload |
| Checkpoint consumed attempt + complete decision | `specResumeConsumedAttemptId` + `specResumeConsumedDecision` (incl. fingerprint) | **Authoritative proof of consumption** for this wait cycle |
| Checkpoint owner / in-flight | `specResumeOwnerAttemptId` / `specResumeInFlightAttemptId` | Durable **recovery evidence** and stale-attempt detection — **not** multi-process locking |
| Process single-flight | In-memory per-`executionId` mutex in the **single** AI-engine process | v1 concurrent-request exclusivity; inspect exposes `singleFlightActive` |

**Invariant:** Only the approval resume path may set `approvedFeatureSpecification` and `approvedSpecificationVersion`. Draft upserts / `specificationNode` must never write those fields. Downstream SDD nodes must read approved channels, not the draft. Entering `waitForSpecificationApprovalNode` (new interrupt) **clears** owner/in-flight/consumed attempt channels for the prior wait cycle (so a successful REVISE that starts a new wait does **not** leave the old consumed attempt id in the current checkpoint).

Do not remove existing file-HITL channels (`proposedFileChanges`, `humanApplyConfirmed`, …).

### 5.2 Approve / reject / revise semantics

| Human action | Graph effect | Disk | Approved snapshot |
| ------------ | ------------ | ---- | ----------------- |
| Approve | Resume → set approved channels from decided draft **numeric** version; `specificationStatus=APPROVED`; route → `planningNode` (or finalize if ANALYZE_ONLY) | None | Frozen for this version |
| Approve with accepted assumptions | Same; requires each open ambiguity covered by `acceptedAssumptionIds` | None | Assumptions recorded on that version |
| Reject | Resume → `REJECTED`; route → `finalizeNode` with AgentRun **`CANCELLED`** (human rejection; §21.4); approved channels unset | None | Not authoritative |
| Request revision | Resume → route → `specificationNode` (new version++; prior PENDING/DRAFT → SUPERSEDED); re-enter wait; **does not** mutate an already APPROVED version row | None | v1: revise-before-first-approval only |

**Ambiguity policy (**D3** — selected):** block Approve when `ambiguitiesRequiringClarification` is non-empty **unless** the approve payload includes explicit `acceptedAssumptionIds` covering them (or human clears ambiguities via revision). Do not invent scope to unblock.

### 5.3 Nest status (**D1** — selected)

| Option | Pros | Cons |
| ------ | ---- | ---- |
| **New `WAITING_SPEC_APPROVAL`** (**selected**) | Clear AC-012 separation; UI/API cannot confuse panels | Prisma migration + shared-types status unions |
| Reuse `WAITING_APPROVAL` + discriminator field | Fewer enum changes | High confusion risk with file batch UX and approve/apply gates |

**Selected:** add `WAITING_SPEC_APPROVAL` to `AgentRunStatus` / `AgentExecutionStatus`. File approve/apply/resume remain gated on `WAITING_APPROVAL` + proposal `COMPLETE` only. Pending decision statuses on `FeatureSpecificationVersion` are exactly `APPROVED_PENDING_RESUME`, `REJECTED_PENDING_RESUME`, and `REVISE_PENDING_RESUME`.

### 5.4 Explicit `executionStatus` at spec wait

`waitForSpecificationApprovalNode` **must**:

1. Set graph `executionStatus = 'WAITING_SPEC_APPROVAL'`.
2. Then call LangGraph `interrupt({ type: 'WAITING_FOR_SPECIFICATION_APPROVAL', specificationVersion, … })`.

Spec resume validation **must** reject unless checkpoint `executionStatus === 'WAITING_SPEC_APPROVAL'` and `action === 'continue_after_specification_decision'`.

File wait continues to set `executionStatus = 'WAITING_APPROVAL'` before its interrupt; file resume keeps existing apply-before-resume and `continue_after_apply` checks. The two waits are distinct actions and statuses (AC-012).

### 5.5 Checkpoint / resume invariants (preserve)

- Real deployments: `PostgresSaver` only (not `MemorySaver`).
- Spec interrupt and file interrupt are sequential on the **same** thread.
- Missing checkpoint on resume → recoverable failure; never restart from START.
- Spec approve must not call apply or file-change resume.
- File apply must not auto-resume; existing rule stands.
- **Do not assume** a database transaction can atomically commit a LangGraph checkpoint together with Prisma rows.

### 5.6 Crash-safe idempotent approval / resume protocol (required)

Inspected existing file HITL (`file-change-approvals.service.ts`):

- **Approve** is a CAS update on `Approval` rows; it does **not** resume the graph.
- **Resume** separately CAS-claims `AgentRun` `WAITING_APPROVAL → RUNNING`, calls AI engine `continue_after_apply`, and on **definite** engine failure **restores** `WAITING_APPROVAL` (never invents SUCCEEDED/COMPLETE).
- That file path has the same class of crash window (Nest claimed RUNNING, then crashed before/during AI call). Spec decide+resume **must** close that window explicitly because the decision *is* the resume payload and `*_PENDING_RESUME` otherwise strands retries.

**Non-assumptions:** Prisma and LangGraph checkpoints are **not** cross-system atomic. Never restart the graph from START. Never invent SUCCEEDED/COMPLETE from a failed or ambiguous resume. **A Nest lease alone does not guarantee AI-engine exclusivity.** Seeing checkpoint `executionStatus === WAITING_SPEC_APPROVAL` does **not** prove that no resume request is currently in flight.

#### Durable fields (Nest / Prisma)

On dedicated `FeatureSpecificationVersion` (**D4**; keep claim pointers denormalized on `AgentRun` if helpful for CAS):

| Field | Role |
| ----- | ---- |
| `id` | Prisma row identity (never used as graph/API version number) |
| `version` | Numeric per-AgentRun version |
| `status` | `PENDING_APPROVAL` → exact `APPROVED_PENDING_RESUME` / `REJECTED_PENDING_RESUME` / `REVISE_PENDING_RESUME` → terminal `APPROVED` / `REJECTED` / `SUPERSEDED` |
| `pendingDecision` | Durable **complete** decide payload (decision, numeric version, assumptions, feedback, reason, fingerprint) while `*_PENDING_RESUME` |
| `resumeAttemptId` | Durable resume-attempt UUID. Created when entering `*_PENDING_RESUME` (or regenerated only when Nest deliberately supersedes after inspected orphan recovery). Included on every AI-engine resume call. Nest-side idempotency key; AI engine uses the same value for process-local single-flight. |
| `decisionPayloadFingerprint` | Immutable fingerprint of the complete canonical decision payload for this attempt |
| `resumeClaimedAt` | Timestamp when Nest successfully CAS-claimed the run for this attempt |
| `resumeLeaseExpiresAt` | Nest claim lease expiry (`resumeClaimedAt + lease TTL`; recommended default ~2–5 minutes, configurable). Orchestration/recovery hint only — **not** AI-engine exclusivity. |
| `lastResumeErrorClass` | Optional: `DEFINITE` / `AMBIGUOUS` / null for operator visibility |
| `lastCheckpointReconcileAt` | Optional: last time Nest inspected checkpoint for recovery |

Optional denormalized on `AgentRun` for fast CAS: `specResumeAttemptId`, `specResumeClaimedAt`, `specResumeLeaseExpiresAt` (same values as the pending version).

#### AI-engine exclusivity (v1 deployment decision — required)

**v1 deployment constraint (explicit):** Exactly **ONE** active AI-engine process/instance handles graph execution and resume requests.

- No multiple replicas.
- No Node `cluster` workers sharing the same logical AI-engine role.
- No overlapping old/new AI-engine processes.
- No overlapping rolling deployment or failover instances.
- Deployment **must stop the old process before starting the replacement**.
- Sticky routing alone is **NOT** sufficient (two live processes can still race).
- Multi-instance support is **future work** and requires a genuine distributed per-thread lock or atomic fencing/CAS **before** it can be enabled. Do **not** introduce Redis or another infrastructure dependency for v1.

**What provides v1 concurrent-request exclusivity:** the **process-local** per-thread mutex keyed by `executionId` (`thread_id === executionId`).

**What checkpoint owner/in-flight/consumed fields provide:** durable **recovery evidence** and **stale-attempt detection** after crashes — **not** distributed locking. Ordinary LangGraph checkpoint reads/writes are **not** a distributed atomic compare-and-set lock and **must not** be claimed to prevent double consumption across processes.

**Nest lease:** Nest claim recovery only — never AI-engine exclusivity.

##### Per-thread single-flight (process-local)

- Maintain an in-process lock map: `executionId → { attemptId, decisionPayloadFingerprint, startedAt }` (or equivalent async mutex). Shared by specification resume **and** cancel-wait (§14.1).
- Spec-resume / cancel-wait HTTP handlers for a thread **must** enter this single-flight before loading/mutating graph state for consume/cancel.
- Concurrent HTTP requests for the same `executionId`:
  - **Same** `resumeAttemptId` + **identical** complete payload while original is processing → do **not** start a second `Command({ resume })`; return explicit **`409`** with code **`RESUME_IN_PROGRESS`** and the same `resumeAttemptId` (plus inspect snapshot). Never dual-invoke.
  - **Same** `resumeAttemptId` + **changed** payload → **`409`** `RESUME_ATTEMPT_PAYLOAD_MISMATCH`; do not advance.
  - **Different** `resumeAttemptId` while original owns active single-flight → **reject** (`409`); do not steal ownership; do not advance the graph.

##### Nest interpretation of `RESUME_IN_PROGRESS` (required)

When AI engine returns `409` / `RESUME_IN_PROGRESS` for the Nest-owned attempt:

- Treat as an **ACTIVE** attempt — **not** a definite failure.
- Keep AgentRun **`RUNNING`**.
- Preserve the same `resumeAttemptId` and complete decision payload.
- Do **not** restore `WAITING_SPEC_APPROVAL`.
- Continue inspect/reconciliation until the attempt is consumed, proven orphaned, or definitively failed.

##### `resumeAttemptId` + complete payload as AI-engine idempotency key

On every `continue_after_specification_decision` request, AI engine evaluates **in order**:

1. **Already consumed (idempotent success):** `specResumeConsumedAttemptId === resumeAttemptId` **and** `specResumeConsumedDecision` matches the **complete** decision identity (including `decisionPayloadFingerprint` and canonical payload fields) → return current workflow snapshot; **no** second decision apply; **no** second graph side effects.
2. **Same attempt id, payload mismatch vs consumed or Nest-bound fingerprint:** **reject** (`409` `RESUME_ATTEMPT_PAYLOAD_MISMATCH`). Never silently change the original human decision.
3. **Consumed by a different attempt:** `specResumeConsumedAttemptId` set and ≠ request → **reject stale** (definite 409). Graph must not advance again for this wait cycle.
4. **Graph advanced past wait without matching consume identity:** `graphAdvancedPastSpecWait === true` but consume identity missing/inconsistent → return inspect evidence as **ambiguous/inconsistent**; **do not** re-apply decision; **do not** invent which decision was consumed. Nest uses safe recovery (§14.1 / operator inspect) — never guess APPROVED/REJECTED/SUPERSEDED from advancement alone.
5. **Active single-flight for same attempt + identical payload:** return `409` `RESUME_IN_PROGRESS`; do not double-invoke.
6. **Active single-flight for different attempt (or payload conflict):** reject; do not steal ownership while holder is alive.
7. **Idle + open interrupt:** record owner/in-flight evidence (below), then invoke resume once under single-flight.

##### Owner / in-flight evidence (recovery — not distributed lock)

Before `Command({ resume })` / interrupt consume, under process-local single-flight:

1. Read checkpoint.
2. If interrupt open and unconsumed, and no conflicting active single-flight holder: set `specResumeOwnerAttemptId` / `specResumeInFlightAttemptId` as durable **evidence** of the attempt being processed (best-effort checkpoint write before/at consume). These fields help Nest detect orphans after crash; they do **not** authorize multi-process exclusivity.
3. If a different attempt owns active single-flight → reject newcomer.
4. If **not** `singleFlightActive` (orphaned in-flight after crash) **and** interrupt still open **and** `specResumeConsumedAttemptId` is null → Nest-driven **supersede** is allowed under documented recovery rules: set owner+inFlight evidence to the **new** `resumeAttemptId` with its complete payload fingerprint. Only an inspected, unconsumed orphan may be retried or superseded.
5. Stale attempt after supersede: definite rejection; never apply decision; never restart from START.

##### Durable consume record (checkpoint)

When the wait-node resume path successfully validates and applies a decision:

- Set `specResumeConsumedAttemptId = resumeAttemptId`.
- Set `specResumeConsumedDecision` to the **complete** decision identity including `decisionPayloadFingerprint` and canonical payload fields.
- Apply approved/rejected/revise channel updates in the **same** state update / checkpointed step.
- Clear `specResumeInFlightAttemptId` on successful completion of the handler (or leave until next wait entry clears all attempt channels).
- Entering a **new** `waitForSpecificationApprovalNode` interrupt clears owner/inFlight/consumed channels for the next cycle.

**Authoritative consumption proof for Nest:** `specResumeConsumedAttemptId` **plus** matching complete decision identity/fingerprint. `graphAdvancedPastSpecWait` alone must **never** authorize Nest to mark a version `APPROVED`, `REJECTED`, or `SUPERSEDED`.

##### Duplicate REVISE after new wait started

A successful REVISE starts a new specification version and a new wait cycle. The new wait **clears** previous checkpoint attempt channels. Therefore a repeated request for the **original** REVISE must be idempotently acknowledged from Nest’s durable version/decision/attempt history (`REVISE_PENDING_RESUME` → `SUPERSEDED` + new draft version), **not** exclusively from the current checkpoint still containing the old consumed attempt id.

Same rule for duplicate APPROVE/REJECT after Nest has already terminal-reconciled that attempt from durable history + matching consume evidence when still present.

##### AI-engine crash while processing an attempt

| Moment of crash | Checkpoint evidence | Recovery |
| --------------- | ------------------- | -------- |
| After HTTP accept, before owner/inFlight durable write | Still `WAITING_SPEC_APPROVAL`; consumed null; owner null; `singleFlightActive=false` after restart | Treat as never started; Nest may retry **same** `resumeAttemptId` + identical payload. |
| After owner/inFlight written, before consume | Still waiting; `specResumeInFlightAttemptId` set; consumed null; `singleFlightActive=false` (orphaned) | Inspect reports orphaned in-flight. Nest may retry **same** attempt (reclaim) or supersede with new attempt id after inspected-orphan rules. |
| After consume checkpointed, before HTTP response to Nest | Consumed attempt + complete decision identity present (and/or past wait) | Nest ambiguous timeout → reconcile from **consume identity**; **do not** restore wait; commit Prisma. Duplicate same attempt+payload → idempotent ack. |
| Past wait **without** matching consume identity | `graphAdvancedPastSpecWait` but consume missing/inconsistent | **Ambiguous/inconsistent** — safe recovery only; never guess decision; do not restore wait or re-resume until reconciled |

Never START over. Never premature Nest `APPROVED` / run `SUCCEEDED` / proposal `COMPLETE`.

##### Checkpoint inspection contract (required)

AI engine exposes a **read-only** inspect for `executionId` (no graph restart). Response **must** include:

```
{
  executionId,
  executionStatus,                    // graph channel
  specificationStatus,
  specificationVersion,               // numeric current draft version in graph
  interruptOpen: boolean,             // true if spec-wait interrupt still pending
  interruptType?: 'WAITING_FOR_SPECIFICATION_APPROVAL',
  specResumeOwnerAttemptId: string | null,
  specResumeInFlightAttemptId: string | null,
  specResumeConsumedAttemptId: string | null,
  specResumeConsumedDecision: {
    resumeAttemptId,
    decision,
    specificationVersion,             // numeric
    decisionPayloadFingerprint,
    acceptedAssumptionIds?,
    feedback?,
    reason?
  } | null,
  singleFlightActive: boolean,        // process-local; false after crash/restart
  graphAdvancedPastSpecWait: boolean  // derived evidence only — NOT proof of which decision
}
```

**Reconcile classification (Nest):**

| Evidence | Meaning | Nest action |
| -------- | ------- | ----------- |
| `interruptOpen` + consumed null + `!singleFlightActive` + (inFlight null **or** orphaned) | **Unconsumed** idle/orphan | Safe to retry same attempt+payload or supersede per orphan rules; may release Nest lease to `WAITING_SPEC_APPROVAL` if Nest claim was ambiguous |
| `interruptOpen` + `singleFlightActive` | **Unconsumed but in flight** | **Do not** start a competing resume; treat as ACTIVE (`RESUME_IN_PROGRESS` semantics); keep RUNNING; do not restore wait |
| `specResumeConsumedAttemptId` set **and** complete decision identity matches Nest attempt | **Already consumed** (authoritative) | Reconcile Prisma from that identity; never restore wait; never re-resume |
| `graphAdvancedPastSpecWait` **without** matching consume identity | **Ambiguous / inconsistent** | Safe recovery only; **never** mark APPROVED/REJECTED/SUPERSEDED from advancement alone; do not restore wait or send another resume until safe state established |
| Missing checkpoint | Definite recoverable failure | Nest-only cancel-wait only if AI-engine process confirmed stopped/unavailable (§14.1); never START |

#### Failure classes

| Class | Examples | Nest restore rule |
| ----- | -------- | ----------------- |
| **Active in progress** | HTTP `409` `RESUME_IN_PROGRESS` | **Not** a failure. Keep `RUNNING`; keep same attempt+payload; continue inspect until consumed/orphaned/definite failure. |
| **Definite failure** | AI engine HTTP 4xx validation / wrong action / confirmed missing checkpoint / rejected resume payload / stale attempt / `RESUME_ATTEMPT_PAYLOAD_MISMATCH` | Safe to release claim: CAS `RUNNING → WAITING_SPEC_APPROVAL` **only if** this `resumeAttemptId` still owns the Nest claim; keep version `*_PENDING_RESUME`; surface recoverable error. Retry allowed when inspect shows unconsumed idle/orphan **and** payload unchanged (or new superseding attempt after orphan rules). |
| **Ambiguous transport failure** | Timeout, connection reset, network error, HTTP 5xx, process crash after claim, “no response” | LangGraph **may** already have advanced **or** still be mid single-flight. **Must not** blindly restore `WAITING_SPEC_APPROVAL`. First **reconcile via inspect** (table above). Only restore wait if inspect proves **unconsumed idle/orphan** (not in-flight, not ambiguous advancement). |

#### Protocol steps

1. **Validate** Nest run is `WAITING_SPEC_APPROVAL` **or** recoverable stale `RUNNING` under lease recovery; version is `PENDING_APPROVAL` **or** `*_PENDING_RESUME` with **identical complete decision payload** for retry; draft content valid for the decision.
2. **Record decision** (CAS): transition version to the matching `*_PENDING_RESUME`; persist **complete** decision payload, numeric `specificationVersion`, fingerprint, notes, `decidedAt`, and a new or reused `resumeAttemptId`. Do **not** yet flip AgentRun to a terminal status. Do **not** set proposal lifecycle COMPLETE. Do **not** write filesystem.
3. **Claim run with lease** (CAS):
   - Prefer: `AgentRun.status` `WAITING_SPEC_APPROVAL → RUNNING` **and** set `resumeClaimedAt=now`, `resumeLeaseExpiresAt=now+TTL`, bind `resumeAttemptId`.
   - Concurrent second Nest claim while lease is **valid** → reject as in-progress (fold identical `resumeAttemptId`+payload into ACTIVE ack; do not start a second AI resume).
   - If status is already `RUNNING` with **expired** lease → enter **stale-claim recovery** before any new claim. Do **not** require `WAITING_SPEC_APPROVAL` blindly when a stale RUNNING claim exists.
4. **Pre-flight checkpoint inspect (required on retry / stale recovery / before superseding attempt id; recommended whenever Nest is unsure):** use §5.6 inspect contract. Classify unconsumed idle/orphan vs in-flight vs already-consumed vs ambiguous advancement. **Never** treat `WAITING_SPEC_APPROVAL` alone as proof of idle.
5. **Resume AI engine** with `continue_after_specification_decision` + complete decision payload + numeric `specificationVersion` + **`resumeAttemptId`** + fingerprint. Concurrent exclusivity is enforced by process-local single-flight under single-instance deployment — **not** by Nest lease and **not** by checkpoint fields alone.
6. **On engine success:** reconcile Nest from the workflow response (**successful graph advancement → Prisma** only when consume identity matches):
   - Approve → planning (or analyze-only finalize): mark version `APPROVED`; set AgentRun approved-version pointers (**numeric**); clear claim/lease fields; AgentRun stays `RUNNING` or becomes `SUCCEEDED` / later waits per workflow.
   - Reject finalized: mark version `REJECTED`; AgentRun **`CANCELLED`** (§21.4); clear claim fields; never SUCCEEDED.
   - Revise re-entering wait: mark prior version `SUPERSEDED` when new draft persisted; AgentRun → `WAITING_SPEC_APPROVAL` with new `awaiting_specification` snapshot; clear claim fields (new wait cycle clears graph attempt channels).
7. **On `RESUME_IN_PROGRESS`:** keep RUNNING; keep attempt; continue inspect (§ above).
8. **On definite engine failure:** release claim (`RUNNING → WAITING_SPEC_APPROVAL` CAS gated by `resumeAttemptId` / RUNNING); leave version `*_PENDING_RESUME`; record `DEFINITE` error; never SUCCEEDED/COMPLETE; never regenerate specification; never START over.
9. **On ambiguous transport failure / Nest crash after claim:** **do not** auto-restore wait. Leave `RUNNING` + lease metadata (or mark error class `AMBIGUOUS`). Recovery path must run inspect reconcile. Operator/API retry uses the same rules.
10. **Idempotent duplicate requests:**
    - Same complete payload + same `resumeAttemptId` → Nest does not rewrite decision; AI engine returns `RESUME_IN_PROGRESS` or idempotent consumed ack per §5.6.
    - Same attempt after Nest already terminal-reconciled (`APPROVED`/`REJECTED`/`SUPERSEDED`) from durable Nest history (+ consume identity when still present) → return current run snapshot (ack); **no** second resume. Duplicate REVISE after new wait started is acked from Nest history (§ above).
    - Same `resumeAttemptId` with altered payload → `409` conflict.
    - Different decision / different attempt against active `*_PENDING_RESUME` → 409 until reconciled, superseded under orphan rules, or cancelled via §14.1.
11. **Stale RUNNING claim recovery (lease expiry):** when Nest `status=RUNNING`, version `*_PENDING_RESUME`, and `now >= resumeLeaseExpiresAt` (or Nest crashed with claim fields set):
    1. Inspect checkpoint (mandatory) — include `singleFlightActive` / owner / inFlight / consumed / complete decision identity / `graphAdvancedPastSpecWait`.
    2. If **already consumed** with matching complete identity → reconcile Prisma (step 12); clear Nest claim; **do not** restore wait; **do not** issue a new competing resume.
    3. If **in-flight** (`singleFlightActive`) even though still `WAITING_SPEC_APPROVAL` → **do not** start another resume; treat as ACTIVE; keep or refresh Nest lease without rotating `resumeAttemptId`.
    4. If **ambiguous advancement** (past wait without matching consume identity) → safe recovery only; never guess decision.
    5. If **unconsumed idle/orphan** → CAS release to `WAITING_SPEC_APPROVAL` **or** re-claim with **same** `resumeAttemptId`+payload and retry. Rotate to a **new** `resumeAttemptId` only when superseding an inspected orphan; never rotate while `singleFlightActive`.
    6. If checkpoint missing → definite failure; Nest-only cancel-wait only if AI engine confirmed stopped/unavailable (§14.1); never START.
12. **Reconcile Nest from checkpoint / workflow (successful advancement):** when inspect proves consume via `specResumeConsumedAttemptId` **plus** matching complete decision identity:
    - Approve path: version → `APPROVED`; copy approved snapshot pointers; persist running/wait/final snapshot as appropriate from workflow/steps; clear `*_PENDING_RESUME` + claim fields.
    - Reject path: version → `REJECTED`; AgentRun → `CANCELLED`.
    - Revise path: prior → `SUPERSEDED`; AgentRun → `WAITING_SPEC_APPROVAL` with new draft snapshot when present.
    - Never re-interrupt, never regenerate a new draft as a side effect of reconcile, never mark proposal `COMPLETE`.
    - **Never** reconcile terminal status from `graphAdvancedPastSpecWait` alone.

**Crash / concurrency windows closed (under single-instance AI engine):** Nest claim then die before AI call → lease expiry + inspect unconsumed idle → retry same attempt+payload. Ambiguous timeout after consume → inspect shows matching consume identity → Prisma reconcile, no wait restore. Lease expiry while AI still processing → inspect `singleFlightActive` / `RESUME_IN_PROGRESS` blocks competing resume. Process-local single-flight prevents double `Command({ resume })` for concurrent HTTP requests on one process. Checkpoint fields aid orphan/stale detection after crash — they do **not** authorize multi-process deployment.

**Ordering note:** Prefer “decision pending → Nest lease claim → (inspect if retry) → AI single-flight resume → commit terminal from matching consume identity” over “mark APPROVED in Prisma then hope resume works.”

### 5.7 Specification reopen after approval — **OUT OF SCOPE for v1**

v1 supports **revise-before-first-approval** only (REVISE while draft/`PENDING_APPROVAL` / before a version is `APPROVED`).

- Do **not** ship a reopen endpoint, UI affordance, or partially specified reopen workflow in v1.
- Do **not** clear `approvedFeatureSpecification` / `approvedSpecificationVersion` via an implied revise after approval.
- Future reopen (if ever added) would require its own explicit design, audit rules, and approval — outside this plan’s v1 scope.

### 5.8 Snapshot / polling implication (Nest — required Phase 2)

When the graph pauses for specification approval, Nest must:

1. Add Prisma/`AgentRunStatus` value `WAITING_SPEC_APPROVAL`.
2. Update `mapWorkflowStatusToDb` to map workflow `WAITING_SPEC_APPROVAL` → DB `WAITING_SPEC_APPROVAL` (today’s default branch would incorrectly map unknown statuses to `FAILED`).
3. Persist a workflow snapshot on step type `awaiting_specification` (parallel to `awaiting_human` / `final`).
4. Update `getRun` snapshot discovery in `agent-runs.service.ts` to find `final` **or** `awaiting_human` **or** `awaiting_specification`.
5. Ensure specification-waiting runs are **not** left as ordinary `RUNNING` (which nulls analysis/plan fields in `getRun`).
6. Preserve existing final and awaiting-human snapshot behavior for non-SDD and file-wait paths.
7. `persistWorkflowResult` must accept `WAITING_SPEC_APPROVAL` **without** requiring proposal batch `COMPLETE`.

Activity upserts today accept steps only while `RUNNING`/`PENDING`; after transition to wait status, further live upserts stop—acceptable if the interrupt response already persisted the snapshot (same as file wait).

---

## 6. Persistence strategy for specification versions and approval status

### 6.1 Persistence approach (**D4** — selected)

Approaches considered (`spec.md` §18.1):

| Approach | Pros | Cons |
| -------- | ---- | ---- |
| Checkpoint only | No Prisma migration | Weak business SoT; UI/recovery harder; contradicts “Nest owns business data” |
| **Nest/Prisma dedicated model + checkpoint working copy** (**selected**) | Auditability; `getRun` without reading LangGraph; constitution alignment; revise history | Schema/API work |
| AgentStep.output only | Minimal schema | Versioning/query awkward; easy to lose authority vs checkpoint race |
| JSON columns only on `AgentRun` | Smaller migration | Weak version history; rejected for v1 |

**Selected plan decision (D4):** dedicated `FeatureSpecificationVersion` Prisma model + LangGraph working copy. No JSON-only alternative in v1. Pending statuses are exactly `APPROVED_PENDING_RESUME`, `REJECTED_PENDING_RESUME`, `REVISE_PENDING_RESUME`.

### 6.2 Prisma shape (selected)

```
FeatureSpecificationVersion
  id
  agentRunId
  version            Int
  status             DRAFT | PENDING_APPROVAL
                     | APPROVED_PENDING_RESUME | REJECTED_PENDING_RESUME | REVISE_PENDING_RESUME
                     | APPROVED | REJECTED | SUPERSEDED
  content            Json      // FeatureSpecification (immutable once APPROVED/SUPERSEDED)
  ambiguitiesOpen    Boolean
  assumptionsAccepted Json?    // ids accepted by human
  pendingDecision    Json?     // complete durable decide payload while *_PENDING_RESUME
  resumeAttemptId    String?   // durable resume-attempt UUID (§5.6)
  decisionPayloadFingerprint String?  // complete payload fingerprint
  resumeClaimedAt    DateTime?
  resumeLeaseExpiresAt DateTime?
  lastResumeErrorClass String? // DEFINITE | AMBIGUOUS | null
  lastCheckpointReconcileAt DateTime?
  decisionReason     String?
  decidedAt          DateTime?
  createdAt / updatedAt
  @@unique([agentRunId, version])
```

**Immutability:** An `APPROVED` (or `SUPERSEDED` after having been approved) row’s `content` is never updated in place. Draft revisions insert a new numeric `version`. v1 does not reopen after approval (§5.7).

Optional denormalized pointers on `AgentRun` (all versions numeric):

- `currentSpecificationVersion Int?`
- `approvedSpecificationVersion Int?` (pinned approved **numeric** version; null until successfully approved)
- `specificationStatus` (or derive from latest / approved version)
- `specResumeAttemptId` / `specResumeClaimedAt` / `specResumeLeaseExpiresAt` (lease CAS helpers; §5.6)
- (and new run status `WAITING_SPEC_APPROVAL` as above)

AI engine persistence path (proposed): Nest internal/public endpoint analogous to file propose / activity:

- `PUT/POST .../agent-runs/:executionId/specification` — upsert **draft** from AI engine during `specificationNode` / after regenerate (never writes approved snapshot columns).
- Human decide endpoints follow §5.6 (pending-resume → claim → resume → commit); they do not mark terminal APPROVED before resume succeeds / consume identity is reconciled.

### 6.3 What remains checkpoint-only

Graph-local revision counters, review feedback, ephemeral LLM notes, interrupt payloads—same as today. Approved specification **content** must also exist in Prisma once approved (and preferably while pending approval for UI).

---

## 7. Shared-types changes

### 7.1 New contracts (proposed)

- `FeatureSpecification` + section item types + `parseFeatureSpecification`
- `SpecificationStatus`, `SpecificationDecision` types (include durable `*_PENDING_RESUME` if exposed to API)
- Extend `AgentExecutionStatus` / workflow status unions with `WAITING_SPEC_APPROVAL`
- Extend `StartAgentRunRequest` / `AgentWorkflowRequest` with `sddEnabled?: boolean` (default false during rollout)
- Extend `AgentWorkflowResponse` / `AgentRunResult` with:
  - `sddEnabled`
  - `featureSpecification` (draft)
  - `approvedFeatureSpecification` / `approvedSpecificationVersion` (immutable pin; null until approved)
  - `specificationStatus`
  - `specificationVersion` (current draft version)
- New resume request for spec decision (separate from `AgentWorkflowResumeRequest`; action `continue_after_specification_decision`; required `resumeAttemptId`)
- `SpecResumeDecisionIdentity` / checkpoint inspect response types for Nest reconcile (`singleFlightActive`, owner/inFlight/consumed attempt fields)
- `TaskExecutionIntent` / `executionIntent` field on workflow/result when useful for UI (`ANALYZE_ONLY` \| `IMPLEMENTATION_ALLOWED`)
- Extend `AgentImplementationPlan` (optional fields): `requirementIds` / per-step requirement refs
- Extend `AgentActionableTask` with `requirementIds: string[]` (**required non-empty when SDD implementation path** at Gate A). **Existing contract already provides stable `id: string`** on `AgentActionableTask` — verified in `packages/shared-types`; do not invent a parallel task identity scheme; ensure generators always populate `id`.
- Extend proposal draft/summary with `requirementIds` / `taskIds` (**required for in-scope proposals when SDD on**; must resolve per Gate B / §12.2)
- `SpecResumeDecisionIdentity` including `decisionPayloadFingerprint` and complete payload fields
- Verification summary type (v1 honest outcomes): per-AC `{ id, outcome: 'VERIFIED' | 'NOT_RUN' | 'NEEDS_HUMAN_REVIEW' | 'FAILED', evidence?: ... }` — see §18 Phase 5 / verification rules below

### 7.2 Existing parsers to keep

- `parseAgentFileChangeProposalDraft` (CREATE/MODIFY only, path safety)
- Proposal persistence / batch readiness helpers in `file-approval.ts`
- Do not weaken path absolute/`..` rejection rules

### 7.3 Out of scope types

- Conversation/Message APIs
- DELETE/RENAME apply contracts
- Auth/JWT types

---

## 8. NestJS API changes

### 8.1 Existing endpoints (preserve)

| Endpoint family | Change |
| --------------- | ------ |
| `POST .../agent-runs` | Accept optional `sddEnabled`; pass through to AI workflow request |
| `GET .../agent-runs/:executionId` | Include specification fields when present; handle `WAITING_SPEC_APPROVAL` snapshots |
| `POST .../activity-steps` | Allow new step types; keep RUNNING/PENDING gate unless explicitly extended |
| File propose / pending / approve / reject / apply / resume / rollback / recover | **No semantic change**; must reject actions while `WAITING_SPEC_APPROVAL` |

### 8.2 New endpoints (proposed)

| Method | Path (conceptual) | Purpose |
| ------ | ----------------- | ------- |
| `POST` | `.../agent-runs/:executionId/specification` | AI engine upsert draft/pending spec (internal or guarded); never writes approved snapshot fields |
| `GET` | `.../agent-runs/:executionId/specification` | UI fetch current + version history |
| `POST` | `.../agent-runs/:executionId/specification/approve` | Human approve (+ optional accepted assumptions) via §5.6 protocol |
| `POST` | `.../agent-runs/:executionId/specification/reject` | Human reject via §5.6 → finalize policy |
| `POST` | `.../agent-runs/:executionId/specification/revise` | Request regeneration with feedback via §5.6 |
| `POST` | `.../agent-runs/:executionId/specification/cancel-wait` | Operator-guarded spec-wait recovery (§14.1 / **D8**); distinct from proposal-batch recover |

**v1 does not include** `POST .../specification/reopen` (out of scope — §5.7).

Exact path naming should follow existing Nest controller style under `agent-runs`.

### 8.3 Service rules

- Only API writes Prisma specification rows.
- Approve/reject/revise must verify workspace scoping (same as today’s run scoping).
- Approve must fail if draft missing / invalid / ambiguities unresolved without accepted assumptions.
- Approve must **not** create `FileChange` / `Approval` rows.
- Decide endpoints follow §5.6 (durable `*_PENDING_RESUME`, `resumeAttemptId`, complete payload fingerprint, lease claim, checkpoint reconcile, `RESUME_IN_PROGRESS` as ACTIVE, definite vs ambiguous failure, idempotent retry). Never mark proposal lifecycle COMPLETE and never mark AgentRun SUCCEEDED solely because decide/resume failed. Human reject and cancel-wait persist **`CANCELLED`**.
- While `WAITING_SPEC_APPROVAL` (or `*_PENDING_RESUME` with run still waiting), file approval actions return 4xx with clear message.
- While `WAITING_APPROVAL` (files), specification decide endpoints return 4xx.
- Background workflow persistence (`persistWorkflowResult`) must map `WAITING_SPEC_APPROVAL` without requiring proposal `COMPLETE`; must persist `awaiting_specification` snapshots; `getRun` must discover them (§5.8).
- Do not assume full user authentication exists; follow current open local API posture; **proposal-batch** operator recovery remains shared-secret gated and file-batch-specific; **spec-wait** cancel-wait uses the **same** existing operator shared-secret guard (`OperatorRecoveryGuard` / `x-devpilot-operator-token` / `OPERATOR_RECOVERY_TOKEN`) and is **not** exposed in ordinary browser UI (**D8**).

### 8.4 AI engine HTTP

- Extend workflow request parsing for `sddEnabled`.
- Add resume handler (or generalize resume) for specification decision actions—**without** changing `continue_after_apply` validation rules.
- Implement process-local per-`executionId` single-flight (shared with cancel-wait), durable consume/owner/in-flight **evidence** channels, complete decision identity (§5.6); expose read-only checkpoint inspect for Nest reconcile.
- Return `409 RESUME_IN_PROGRESS` / `RESUME_ATTEMPT_PAYLOAD_MISMATCH` as specified.
- Distinguish interrupt response mapping in `runAgentWorkflow`.
- v1 assumes single AI-engine process (§5.6).

---

## 9. Frontend changes (Agent Tasks — no redesign)

### 9.1 Existing UI to reuse

- `AgentTasksPanel` shell, polling, session restore
- `AgentActivityTimeline` for new stages (`Specification`, `Waiting for Specification Approval`, `Validation`, `Verification`)
- Analysis / plan / tasks readouts already render from `AgentRunResult`
- `ApprovalBatchPanel` remains **file-change only**

### 9.2 Proposed UI additions

| Component | Role |
| --------- | ---- |
| `SpecificationReviewPanel` (new) | Render structured sections; show allow/forbid lists, ambiguities, assumptions; Approve / Reject / Request revision actions |
| Optional derived Markdown view | Read-only rendering from JSON for readability |
| Status badge | Surface `WAITING_SPEC_APPROVAL` distinctly from `WAITING_APPROVAL` |
| Start form | Checkbox or toggle: “Require specification approval (SDD)” bound to `sddEnabled` during rollout |

### 9.3 UX rules

- Spec panel visible when status is `WAITING_SPEC_APPROVAL` (and read-only after approve for audit).
- File diff / approve / apply / resume controls remain hidden/disabled until file wait.
- Do not place file diffs inside the specification panel.
- Hint text update: analysis → **specification approval** → plan → … → file approval → apply → resume.
- No broader visual redesign; match existing panel/CSS patterns.

**Selected plan decision (D5):** `SpecificationReviewPanel` inside existing Agent Tasks (minimal change; no product redesign).

---

## 10. Planning and Review integration with approved specification

### 10.1 Planning

When SDD enabled:

1. Hard precondition: `specificationStatus === 'APPROVED'` **and** non-null `approvedFeatureSpecification` **and** non-null `approvedSpecificationVersion`; otherwise FAIL (do not plan). Reading `featureSpecification` draft is insufficient.
2. Prompt authority order: `approvedFeatureSpecification` (pinned version) → inventory/evidence → original task (provenance).
3. Plan must stay within approved requirements, non-goals, and file scope from the approved snapshot.
4. Keep current behavior: record full `filesLikelyToChange` even if invalid; deterministic gate rejects without silently filtering paths away.

When SDD disabled: current planning prompts/gates unchanged (task allowlist from 7.1.3F only).

### 10.2 Review

1. Deterministic scope validation **first** against effective allow/deny lists from **`approvedFeatureSpecification`** (reuse `validatePathsAgainstAllowlist` + new denylist helper).
2. On deterministic fail: `reviewApproved=false` with structured feedback; **no LLM override** (AC-004).
3. On pass: LLM review judges correctness vs approved FR/NFR/AC, architecture/non-goals, security, completeness—not merely allowlist satisfaction (existing prompt already states this; extend with spec references).

### 10.3 Revisions after review rejection

Preserve `approvedFeatureSpecification` / `approvedSpecificationVersion` and constraints; preserve `retrievedFileInventory` / chunks (existing revision planning already avoids resending excerpts incorrectly—keep evidence channels). Review-driven planning revision must not widen allowlist or drop denylist vs the approved snapshot. Max-revision finalize without plan approval must not weaken stored approved specification constraints on the run record (AC-006).

---

## 11. Deterministic constraint validation and proposal enforcement

### 11.1 Effective scope and allowlist authority

**Authority rule (clarified):**

1. The existing **7.1.3F analysis allowlist** is the **starting scope** for automatically generated specification drafts (`specificationNode` seeds/overwrites draft `allowedFiles` from analysis when a non-empty allowlist was resolved).
2. **Human-approved scope changes** (widen, narrow, or add `forbiddenFiles`) must be explicit in a specification version and require approval of that **new** version. The model must not silently widen beyond the analysis floor in auto-generation; a human may intentionally change scope only by approving a version that records that change.
3. **After approval**, the immutable `approvedFeatureSpecification` (pinned by `approvedSpecificationVersion`) is the **source of truth** for effective scope for planning/review/propose/validation.
4. Existing path normalization, traversal rejection (`..`), absolute-path rejection, workspace containment, and filesystem safety checks remain **mandatory** on every path.
5. `forbiddenFiles` is an **additional** deterministic restriction layered on top of allowlist + path safety — **not** a replacement for existing path safety.

Define pure helpers (extend `task-constraints.ts`, do not replace):

- `effectiveAllowedFiles(approvedSpec | null, analysisAllowlist, sddApproved)` — when SDD approved, use approved snapshot only; else 7.1.3F analysis allowlist.
- `validatePathsAgainstForbidden(paths, forbiddenFiles)` — new.
- Combined: path must be allowed (if allowlist present) **and** not forbidden **and** pass path-safety.

### 11.2 `forbiddenFiles` syntax (**D6** — selected)

| Syntax | Pros | Cons |
| ------ | ---- | ---- |
| **Exact path + directory prefix** (**selected v1**) | Deterministic; aligns with normalize helpers | No fancy globs |
| Glob (`**/*.service.ts`) | Expressive | Escape/edge cases; easy false confidence |
| Soft prose only | No schema work | Violates AC-003 |

**Selected plan decision (D6):** workspace-relative exact paths and directory prefixes (`src/foo/` forbids anything under that prefix). No glob support in v1.

### 11.3 Enforcement points (reuse + extend)

| Stage | Existing | SDD change |
| ----- | -------- | ---------- |
| Analysis extraction | 7.1.3F regex allowlist | Still runs; feeds draft spec; does not invent denylist from soft negatives unless later explicitly added |
| Spec parse | — | Normalize/reject bad paths; copy ambiguities; intent-aware completeness |
| Planning visibility | Validate + note violations | Use effective scope |
| Review gate | Allowlist before LLM | Allow + forbid |
| **Gate A** (`taskTraceabilityValidationNode`) | — | After breakdown / before Stage A: task ids + `requirementIds` vs approved FR/NFR/AC; refuse ANALYZE_ONLY |
| Propose Stage A/B | Allowlist; reject whole batch | Effective scope; still no partial Nest persistence of violating batch |
| **Gate B** (before Nest persist) | — | After drafts exist: path allow/deny + proposal `requirementIds`/`taskIds` resolution; blocking |

### 11.4 Path safety (unchanged, non-negotiable)

- Relative only; reject absolute POSIX/Windows paths (no silent strip).
- Reject `..`.
- Normalize `\` → `/`; Windows case-insensitive equality.
- Workspace FS ops continue root containment / symlink guards under `rootPath`.
- CREATE/MODIFY only for proposable/applyable types.

### 11.5 No silent scope mutation (AC-013)

Never silently add/drop allowlist entries, filter violating plans into success, or convert failed extraction into unconstrained when a restriction was clearly intended but unresolvable.

---

## 12. Requirements → plan → task → file-change traceability

### 12.1 Required links (AC-007)

| Artifact | Trace field (proposed) |
| -------- | ---------------------- |
| Specification | `FR-###`, `NFR-###`, `AC-###` |
| Plan | Optional per-step `requirementIds` or structured `steps: { text, requirementIds }[]` (prefer additive optional field to avoid breaking current `steps: string[]` without migration plan—see note) |
| Actionable tasks | `requirementIds: string[]` |
| Proposed file changes | `requirementIds` and/or `taskIds` |
| Verification | Map each `AC-###` to evaluated/pending |

**Note on plan `steps`:** today `AgentImplementationPlan.steps` is `string[]`. Options: (a) keep strings and require ID tokens in text; (b) additive parallel `stepTrace: { index, requirementIds }[]`; (c) breaking change to structured steps. **Recommendation:** (b) additive `stepTraces` to avoid breaking existing UI/parsers; mark (c) as future.

### 12.2 Blocking traceability (v1) — **D7** selected; two gates

**Selected plan decision (D7):** blocking deterministic traceability; **no** warn-only path; **no** human override in v1.

Proposal `requirementIds` / `taskIds` do **not** exist before Stage A. Therefore validation is split into two deterministic gates that reuse existing Stage A/B behavior — no parallel proposal system.

#### Gate A — before proposal generation (`taskTraceabilityValidationNode`)

After breakdown and **before** Stage A:

| Check | v1 policy |
| ----- | --------- |
| Every implementation task | Must have stable `id` (existing `AgentActionableTask.id`) |
| Every implementation task | Must have non-empty `requirementIds` |
| Every task requirement id | Must resolve against approved specification FR/NFR/AC IDs |
| Missing / duplicate / unknown / unresolved task or requirement links | **Reject** → finalize **`FAILED`** |
| Approved scope + required specification fields | Validate; refuse `ANALYZE_ONLY` (ANALYZE_ONLY never reaches this node on correct routing) |
| Empty FR/AC on **implementation** approved specs | Already blocked at approve; Gate A assumes approved implementation snapshot |

Gate A does **not** validate proposal path fields or proposal `requirementIds`/`taskIds` — those drafts do not exist yet.

#### Gate B — after proposal draft generation, before Nest persistence

After Stage A (and Stage B content generation as today) produces proposal drafts, **before any Nest proposal HTTP**:

| Check | v1 policy |
| ----- | --------- |
| Every proposal path | Against approved allowlist, denylist, and mandatory path-safety rules |
| Proposal `requirementIds` | Every id must exist on approved FR/NFR/AC; unknown → **reject** |
| Proposal `taskIds` | Resolve against actual tasks from this run; each task’s `requirementIds` must resolve to approved FR/NFR/AC |
| Both `requirementIds` and `taskIds` supplied | Validate **both**; effective set is the union; any failure → **reject** |
| Unknown / missing / dangling / unresolved links | **Reject** |
| Non-empty array theater | A non-empty array alone never satisfies — every id must resolve |
| ANALYZE_ONLY | Hard-refuse (defense in depth) |

```
proposal.taskIds[]
  → existing AgentActionableTask(s) in this run (by stable id)
  → each task.requirementIds[]
  → must exist on approvedFeatureSpecification FR/NFR/AC sets
```

**No actionable proposal batch may reach Nest before Gate B succeeds.** Failures route to finalize **`FAILED`** (§21.4). Existing Stage A/B allowlist fail-closed behavior remains; Gate B adds SDD traceability + approved-scope checks at the Nest-persistence boundary.

**Human override:** **Out of v1.**

---

## 13. Revision and ambiguity handling

### 13.1 Plan revisions

- Approved specification immutable for the rest of the run in v1 (no reopen — §5.7).
- Review reject → planning revision with same approved spec + retained inventory.
- Do not discard evidence channels to “make room” for a broader plan.

### 13.2 Specification revisions

- Human “Request revision” (**before first approval**) supplies feedback → `routeAfterSpecificationDecision` → `specificationNode` regenerates → **new** numeric version++ → prior PENDING/DRAFT (or `REVISE_PENDING_RESUME`) marked SUPERSEDED in Prisma → wait again.
- Must **not** mutate JSON of an already `APPROVED` version row.
- Reopen-after-approval is **out of scope for v1** (§5.7).
- Regenerated draft still cannot silently widen beyond analysis floor without human-visible change + re-approval of the new version.
- Duplicate REVISE after the new wait started is acked from Nest durable history (§5.6), not solely from cleared checkpoint attempt channels.

### 13.3 Ambiguity

- Surface in `ambiguitiesRequiringClarification` and constraint notes.
- Do not invent allowlist from multiple inventory matches (already 7.1.3F behavior).
- Approve blocked unless clarification revision or explicit assumption acceptance (D3).

---

## 14. Failure handling and recovery

| Failure | Behavior |
| ------- | -------- |
| Spec JSON parse/validation fail | Specification step FAILED; AgentRun **`FAILED`** (technical); no planning |
| Spec reject (human) | `finalizeNode` → AgentRun **`CANCELLED`** (§21.4); no proposals; approved channels unset |
| Analyze-only path | Finalize with analysis (and optional approved analysis-spec); AgentRun **`SUCCEEDED`**; **no** FileChange/Approval (§3.6) |
| Deterministic plan/review scope fail | Review reject → revision loop; then finalize if max revisions exceeded—**without** weakening stored **approved** spec → technical **`FAILED`** if exhausted without plan |
| Gate A / Gate B validation fail (scope **or** missing/unresolved required traceability) | **`FAILED`** before Nest propose; no approval batch started; no warn-and-continue |
| Propose allowlist/denylist fail | Existing fail-closed; `executionStatus FAILED`; no actionable WAITING_APPROVAL |
| Mid-batch Nest propose transport failure | Existing `INCOMPLETE` + **proposal-batch** operator recovery; unchanged |
| Spec decide recorded + AI returns `RESUME_IN_PROGRESS` | Keep `RUNNING`; keep same attempt+payload; continue inspect — **not** a failure |
| Spec decide recorded + **definite** AI resume failure | Release claim → `WAITING_SPEC_APPROVAL`; keep `*_PENDING_RESUME`; retry per §5.6; never SUCCEEDED/COMPLETE |
| Spec resume **ambiguous** timeout / Nest crash after claim | **Do not** blind-restore wait; inspect (§5.6) for in-flight vs consumed vs orphan vs ambiguous advancement; never competing-resume while `singleFlightActive` |
| Spec resume succeeds but Nest persist fails | Reconcile from matching consume identity on retry (§5.6); do not regenerate spec |
| Spec resume with missing checkpoint | Definite recoverable error; do not START over; §14.1 cancel only if AI engine confirmed stopped/unavailable → **`CANCELLED`** |
| Graph advanced without matching consume identity | Ambiguous/inconsistent — safe recovery only; never guess decision |
| File apply/resume failures | Existing recoverable WAITING_APPROVAL restore; unchanged |
| Provider misconfiguration | Existing fail-closed provider errors → **`FAILED`** |

**Proposal-batch operator recovery** (`recover-incomplete` + `OperatorRecoveryPanel`) remains for proposal incompleteness **only**. Do not overload it to approve/cancel specifications.

### 14.1 Spec-wait recovery (**D8** — required; race-safe; separate from proposal recovery)

Safe recovery for a stuck `WAITING_SPEC_APPROVAL` run (including `*_PENDING_RESUME` with engine/checkpoint failure). Cancel-wait **must not race** with APPROVE / REJECT / REVISE.

| Requirement | Behavior |
| ----------- | -------- |
| Authorization (**selected**) | Existing operator shared-secret recovery guard (`OperatorRecoveryGuard`, header `x-devpilot-operator-token`, env `OPERATOR_RECOVERY_TOKEN`). **Not** exposed in ordinary browser UI. Recovery operation — not normal specification approval. |
| Coordination | Cancel-wait uses the **same** AI-engine per-`executionId` process-local single-flight as specification resume. |
| Active resume in progress | **Must not** cancel while a resume owns active single-flight / Nest treats attempt as ACTIVE (`RESUME_IN_PROGRESS`). Retry inspect until idle, consumed, or definite failure. |
| Attempt already consumed | **Do not** cancel the old wait. Reconcile the **actual** outcome from matching complete consume identity (§5.6). |
| Interrupt open and unconsumed | Cancellation may proceed only after the AI engine has acquired exclusive single-flight ownership of that thread and safely fenced/cancelled the pending wait (no second resume; no START). |
| Checkpoint missing | Nest-only cancellation permitted **only** when the AI-engine process is confirmed stopped/unavailable such that no graph execution can still advance. |
| Pending decision | Expire/invalidate `PENDING_APPROVAL` / `*_PENDING_RESUME` → `REJECTED` (preferred) or `SUPERSEDED` with audit reason `spec_wait_cancelled`. |
| Audit | Preserve full version history + decision/pending payloads + AgentStep history + `resumeAttemptId`/fingerprint/lease fields; append recovery audit (do not delete rows). |
| Filesystem | **No** workspace writes. |
| Proposals | **No** proposal completion; do not invent `proposalPersistenceStatus = COMPLETE`. |
| Run status | Final AgentRun status **`CANCELLED`** (§21.4) — **never** `SUCCEEDED` / COMPLETE / `FAILED` for authorized cancel-wait. |
| Graph | **Never** restart from START. Clear stale RUNNING claim/lease fields after successful cancel. |
| Separation | Distinct endpoint from proposal-batch `recover-incomplete`; operator-only affordance. |

---

## 15. Security and path-safety considerations

- Retrieved code remains untrusted prompt context (existing RAG delimiters/instructions).
- Do not weaken rootPath containment, stale-content apply/rollback checks, or symlink guards.
- Spec and proposal paths share the same normalization/rejection rules.
- Do not expose operator recovery tokens in default browser UX.
- Spec approve endpoints must not accept arbitrary disk paths for write; they only mutate business rows + resume graph.
- No secrets in specification content committed to repo; local env only.
- SDD must not introduce auto-apply/auto-resume shortcuts.

---

## 16. Testing strategy (including real Agent Tasks UI)

Planned test names below are **proposed / planned** — do not treat them as existing tests.

### 16.1 Unit / package tests (extend existing suites)

| Area | Planned coverage |
| ---- | ---------------- |
| shared-types | `parseFeatureSpecification` (implementation + analysis-oriented); start-run `sddEnabled`; `WAITING_SPEC_APPROVAL` unions; spec decision resume parser incl. `resumeAttemptId` + payload fingerprint; verification outcome enums |
| task-constraints | denylist helper; effective scope from approved snapshot; no silent mutation; Windows separators; absolute/`..` rejection; **`extractTaskExecutionIntent`** positive / negative / conflicting-pattern tests |
| specification node | structured output validation; allowlist seed as draft-only; never writes approved channels; ambiguity blocking; analysis-oriented N/A rules |
| graph routing | `routeAfterAnalysis` ANALYZE_ONLY; `routeAfterSpecificationDecision` APPROVE/REVISE/REJECT (+ ANALYZE_ONLY approve→finalize); SDD on/off edges; planning blocked without approved snapshot |
| Gate A / Gate B / propose | Gate A task id + requirementIds; Gate B paths + proposal links; blocking missing/unresolved; propose hard-refuses ANALYZE_ONLY; batch integrity; no Nest persist before Gate B |
| Nest agent-runs | `mapWorkflowStatusToDb`; `getRun` `awaiting_specification`; decide/resume lease + idempotency; `RESUME_IN_PROGRESS` keeps RUNNING; payload mismatch 409; stale RUNNING recovery; ambiguous vs definite; cancel-wait race rules → CANCELLED |
| Web | SpecificationReviewPanel actions; distinct status badges; file panel not shown during spec wait; `sddEnabled=false` path; no operator token in ordinary UI |

### 16.2 Regression requirements (AC-010)

Keep and extend OverviewController-style coverage (existing suites remain; add SDD variants as planned tests):

- Deterministic allowlist extraction
- Contradictory analysis vs inventory (grounded composition)
- Overscoped plan proposing module/service/unrelated controllers → deterministic reject
- Proposal allowlist rejection

Add SDD variants with **`approvedFeatureSpecification`** as the scope authority.

**ProductController analyze-only → invented implementation work:** planned **dedicated** regressions (not a dedicated existing test today). Enforcement is §3.6 deterministic `executionIntent`, not prompt-only non-goals.

| Planned test | Mode | Assertions |
| ------------ | ---- | ---------- |
| ProductController analyze-only (non-SDD) | `sddEnabled=false` | Deterministic `ANALYZE_ONLY`; analysis present; **no** planning/propose entry; **zero** FileChange/Approval; run `SUCCEEDED` |
| ProductController analyze-only (SDD) | `sddEnabled=true` | Analysis-oriented spec; approve → finalize **without** planning/propose/Gate A; **zero** FileChange/Approval; reject → `CANCELLED`; no invented FR/AC required |
| Defense in depth | either | If propose / Gate A/B reached with `ANALYZE_ONLY`, hard-refuse with no Nest persistence |
| Negative: file-scope constraint only | either | “do not create a controller” / “do not modify this file” alone → **not** `ANALYZE_ONLY` |
| Negative: explicit implementation | either | Implementation instructions present → `IMPLEMENTATION_ALLOWED` |
| Conflicting cues | either | Analyze-only + implement cues → **not** silently `ANALYZE_ONLY`; stay `IMPLEMENTATION_ALLOWED` |

### 16.3 Checkpoint / resume tests

Extend patterns from existing `checkpoint-resume.test.ts` (planned additions):

- Spec interrupt sets `executionStatus=WAITING_SPEC_APPROVAL` before `interrupt()`.
- Spec interrupt survives MemorySaver in tests; PostgresSaver path remains production assumption.
- Wrong resume action rejected (`continue_after_apply` vs `continue_after_specification_decision`).
- APPROVE → planning without file proposals; APPROVE+ANALYZE_ONLY → finalize; REVISE → specificationNode (no planning); REJECT → finalize `CANCELLED`.
- Definite resume failure restores wait + keeps `*_PENDING_RESUME` + same/rotated `resumeAttemptId` rules; retry does not regenerate specification.
- Ambiguous timeout: inspect matching consume identity → Nest reconciles without restoring wait; `singleFlightActive` / `RESUME_IN_PROGRESS` → no competing resume; keep RUNNING; unconsumed orphan → restore/retry.
- Stale RUNNING lease expiry uses inspect (not lease-alone); never competing-resume while AI single-flight active.
- Same attempt while processing → `409 RESUME_IN_PROGRESS`; Nest keeps RUNNING / same attempt+payload.
- Same attempt + altered payload → `409 RESUME_ATTEMPT_PAYLOAD_MISMATCH`.
- Different attempt while single-flight active → reject; no ownership steal.
- Duplicate APPROVE; duplicate REJECT; duplicate REVISE after new wait started (Nest history ack).
- Graph advanced without matching consume identity → ambiguous/inconsistent; never mark APPROVED/REJECTED/SUPERSEDED from `graphAdvancedPastSpecWait` alone.
- Stale attempt after supersede cannot advance graph; complete consume identity + fingerprint persisted in checkpoint.
- Cancel-wait blocked while resume in flight; cancel after exclusive single-flight when unconsumed; Nest-only cancel only if engine stopped/unavailable.
- Approved version immutability; numeric version identity (not Prisma row id).

### 16.4 Real Agent Tasks UI testing

Manual / Playwright-or-equivalent (use whatever the repo already supports; do not invent Docker-based e2e harness):

1. Start run with SDD enabled on a real workspace.
2. Confirm timeline shows Specification → Waiting for Specification Approval (`WAITING_SPEC_APPROVAL`).
3. Refresh browser; session restore still shows draft spec (`awaiting_specification` snapshot durability).
4. Approve spec; confirm planning/review proceeds; file panel still absent until proposals.
5. Reject out-of-scope plan path via deterministic gate (fixture task).
6. Complete file approve → apply → resume; confirm verification step appears with honest outcomes (not false VERIFIED); no auto-resume after apply.
7. Start run with SDD disabled; confirm today’s path (no spec wait).
8. Manual: simulate approve with AI engine down → retry succeeds without new draft version.

### 16.5 Acceptance criteria coverage matrix (AC-001–AC-013)

| Acceptance criterion | Implementation phase(s) | Relevant components | Concrete test coverage |
| -------------------- | ----------------------- | ------------------- | ---------------------- |
| **AC-001** Approved spec before planning when SDD on | Phase 0, 2, 3 | `specificationNode`, `waitForSpecificationApprovalNode`, `routeAfterSpecificationDecision`, Nest status, planning precondition | **Planned:** unit `routeAfterSpecificationDecision` APPROVE→plan / unapproved blocked; graph/checkpoint interrupt+approve; Nest integration status `WAITING_SPEC_APPROVAL`; manual Agent Tasks approve-then-plan |
| **AC-002** Planning consumes approved spec | Phase 3 | `planningNode` reads `approvedFeatureSpecification` + version | **Planned:** unit planning inputs ignore draft after approve; graph test plan prompt/authority uses pinned snapshot |
| **AC-003** Structural file constraints | Phase 1, 0, 3 | `FeatureSpecification.allowedFiles`/`forbiddenFiles`; `task-constraints` helpers; state channels | **Planned:** unit denylist + effective scope; shared-types parse normalize; graph constraints seeded from approved snapshot |
| **AC-004** Out-of-scope plan files rejected before LLM approve | Phase 1, 3 | `reviewNode` deterministic gate | **Planned:** extend OverviewController-style graph tests with approved-spec scope; unit review gate deny |
| **AC-005** Out-of-scope proposals rejected; no partial actionable batch | Phase 1, 4 | Gate A + Gate B + propose Stage A/B | **Planned:** propose allowlist/denylist fail-closed; Gate B before Nest; no partial COMPLETE |
| **AC-006** Revisions preserve approved spec + evidence | Phase 3, 2 | immutable approved channels/version rows; inventory retained; revise-before-first-approval | **Planned:** graph revision keeps approved snapshot; Nest version immutability (no in-place APPROVED content mutate); revise routes to `specificationNode` not planning |
| **AC-007** Requirements traceability | Phase 0, 4, 5 | task/proposal `requirementIds`/`taskIds`; Gate A then Gate B; honest verification outcomes | **Planned:** Gate A task links; Gate B proposal links; no FileChange when Gate B fails; verification outcomes never invent VERIFIED without evidence |
| **AC-008** Preserve file HITL + recovery; no auto-apply/resume | Phase 2–4 (guards only) | existing file approve/apply/resume/recover; distinct spec actions | **Existing** file HITL tests remain; **Planned:** Nest guards reject file actions during `WAITING_SPEC_APPROVAL`; spec actions rejected during `WAITING_APPROVAL`; no auto-resume after apply |
| **AC-009** No silent invention of requirements/scope | Phase 1, 3, 2 | ambiguity fields; approve gate; 7.1.3F + §3.6 execution intent | **Planned:** ProductController analyze-only regressions (SDD + non-SDD); ambiguity blocks approve without assumptions |
| **AC-010** OverviewController regressions + ProductController analyze-only | Phase 7 (+1,3,4) | `task-constraints` / graph / propose; ProductController fixture | **Existing** OverviewController-oriented suites kept; **Planned:** SDD Overview variants; **Planned:** ProductController analyze-only **both modes** |
| **AC-011** Inventory ≠ model authority | Phase 3 (reuse) | `retrievedFileInventory`, `composeGroundedAnalysis`, `evidenceRefs` | **Existing** grounded-analysis / inventory tests kept; **Planned:** spec evidenceRefs seeded from inventory |
| **AC-012** Spec approval ≠ file-change approval | Phase 2, 3, 6 | distinct status, endpoints, UI, interrupt, resume actions | **Planned:** both interrupts in one SDD run; wrong resume action rejected; frontend distinct panels/badges; Nest 4xx cross-status |
| **AC-013** No silent allowlist expansion/filter | Phase 1, 3 | normalize/validate; parser reject; notes instead of invent | **Planned:** unit no silent mutation; absolute/`..` rejection; human scope change only via new approved version |
| **Extra:** resume failure / retry (§5.6) | Phase 2, 3 | Nest lease + process-local single-flight; inspect | **Planned:** `RESUME_IN_PROGRESS` keeps RUNNING; payload mismatch 409; duplicate APPROVE/REJECT/REVISE; ambiguous advancement without consume identity; orphan retry; never SUCCEEDED from failed resume |
| **Extra:** analyze-only (§3.6) | Phase 1, 3, 7 | `extractTaskExecutionIntent`; routers; Gate A/B + propose hard gates | **Planned:** ProductController both modes; positive/negative/conflict intent tests; zero FileChange/Approval |
| **Extra:** `sddEnabled=false` compatibility | Phase 3, 6, 7 | conditional edges; UI toggle default off | **Planned:** graph edge analysis→planning (when not ANALYZE_ONLY); Nest/API default false; manual UI without spec wait |
| **Extra:** Nest snapshot / `getRun` | Phase 2 | `mapWorkflowStatusToDb`, `awaiting_specification`, `getRun` | **Planned:** Nest integration `getRun` returns analysis+draft while `WAITING_SPEC_APPROVAL`; unknown status not mapped to FAILED incorrectly |
| **Extra:** Spec-wait recovery (§14.1) | Phase 2 | operator-guarded cancel-wait | **Planned:** race with active resume blocked; cancel → **CANCELLED**; audit preserved; no FS; no COMPLETE; no START |
| **Extra:** terminal status mapping (§21.4) | Phase 0, 2 | shared-types + Prisma enums | **Planned:** reject/cancel-wait → CANCELLED; validation/generation → FAILED; confirm CANCELLED already exists |
| **Extra:** verification honesty (§18 Phase 5) | Phase 5 | `verificationNode` outcomes | **Planned:** v1 coverage assessment uses `NOT_RUN`/`NEEDS_HUMAN_REVIEW` when no checks executed; never invent `VERIFIED` from LLM checklist alone |

### 16.6 Commands (verify from `package.json` at implementation time)

Typical expected gates after implementation (do not run for this docs-only task):

- `npm run test -w @devpilot/shared-types`
- `npm run test -w @devpilot/ai-engine`
- `npm run test -w @devpilot/api`
- `npm run test -w @devpilot/web`
- `npm run typecheck`

---

## 17. Migration and rollout strategy

### 17.1 Enablement (**D9** — selected)

| Mode | Decision |
| ---- | -------- |
| Rollout | **Opt-in** `sddEnabled` on start-run (UI toggle); default **`false`** |
| Later | Flip default to `true` once stable; keep escape hatch if needed |

**Selected plan decision (D9):** opt-in `sddEnabled`, default false.

### 17.2 Schema migration

1. Add `WAITING_SPEC_APPROVAL` to `AgentRunStatus` (**D1**).
2. Add dedicated `FeatureSpecificationVersion` model with exact `*_PENDING_RESUME` statuses (**D4**). No JSON-only alternative.
3. Deploy API before AI engine starts writing spec upserts.
4. Backfill: legacy runs → no specification rows; `getRun` returns null spec fields.
5. Deploy AI engine with **single-instance** constraint documented in ops/README notes for the SDD resume path.

### 17.3 Compatibility

- Old AI engines without SDD nodes: Nest should only set `sddEnabled` when engine build supports it (version negotiation optional; initially ship monorepo in lockstep).
- Non-SDD runs must keep current interrupt → `WAITING_APPROVAL` behavior bit-compatible.
- Do not migrate Conversation/Message or introduce auth as part of SDD.

### 17.4 Feature flag alternative

If preferred over request field: env `SDD_ENABLED_DEFAULT` on API—still allow per-run override. Request field remains clearer for UI testing.

---

## 18. Dependencies and implementation order

Ordered phases (no `tasks.md` expansion here—phase list only):

### Phase 0 — Contracts

- D1–D9 are **selected plan decisions** (this document); implement them consistently — do not re-open as alternatives mid-implementation without an explicit product change.
- Land shared-types: `FeatureSpecification` (implementation + analysis-oriented), statuses, parsers, request/response extensions, complete decision identity + fingerprint, verification outcomes.
- Docs remain source of truth until code starts.

### Phase 1 — Constraint helpers

- Extend `task-constraints` for forbidden/effective scope without changing default non-SDD behavior.
- Add `extractTaskExecutionIntent` (§3.6) with unit tests: positive ANALYZE_ONLY, negative file-scope-only, explicit implementation, conflicting cues → IMPLEMENTATION_ALLOWED.
- Unit tests for path rules + denylist.

### Phase 2 — Prisma + Nest persistence API

- Migration for `WAITING_SPEC_APPROVAL` enum + dedicated `FeatureSpecificationVersion` (exact `APPROVED_PENDING_RESUME` / `REJECTED_PENDING_RESUME` / `REVISE_PENDING_RESUME` + `resumeAttemptId` / fingerprint / lease fields).
- Confirm `CANCELLED` already exists on `AgentRunStatus`; wire reject + cancel-wait to it (§21.4). Add `WAITING_SPEC_APPROVAL` only as the new status value.
- Spec upsert/get/approve/reject/revise/cancel-wait services implementing crash-safe §5.6 / §14.1 (Nest lease, inspect-driven reconcile, `RESUME_IN_PROGRESS` ACTIVE semantics, honor `singleFlightActive`, definite vs ambiguous, operator-guarded cancel-wait). **No reopen endpoint in v1.**
- **Required:** update `mapWorkflowStatusToDb`; persist `awaiting_specification` snapshots; update `getRun` snapshot discovery; `persistWorkflowResult` accepts spec-wait without proposal `COMPLETE`.
- Guard file HITL endpoints against wrong status; guard spec decide against file-wait status.

### Phase 3 — LangGraph SDD nodes

- State channels including `approvedFeatureSpecification` + **numeric** `approvedSpecificationVersion` + `executionIntent` + complete consume identity channels.
- `specificationNode` + `waitForSpecificationApprovalNode` (`executionStatus=WAITING_SPEC_APPROVAL` before `interrupt()`).
- Conditional edges for `sddEnabled` + **`routeAfterAnalysis`** + **`routeAfterSpecificationDecision`** (including ANALYZE_ONLY).
- `run.ts` interrupt discrimination + spec resume action (distinct from file resume; accept `resumeAttemptId` + fingerprint; process-local single-flight; inspect endpoint/helper; `409 RESUME_IN_PROGRESS`).
- Persist owner/inFlight/consumed attempt + **complete** decision identity channels (§5.1 / §5.6).
- Gate planning/review on **approved** snapshot only; ANALYZE_ONLY never reaches Gate A/propose.
- Wire planning/review prompts to approved snapshot.
- Document/enforce single-instance AI-engine deployment for v1.

### Phase 4 — Validation + proposal/trace integration

- `taskTraceabilityValidationNode` (**Gate A**) after breakdown / before Stage A (§12.2).
- Propose Stage A/B reuse + **Gate B** before Nest persistence (paths + proposal `requirementIds`/`taskIds`).
- Propose hard-refuses `ANALYZE_ONLY`.
- Reuse proposal gates with effective scope from approved snapshot.

### Phase 5 — Verification (lightweight, honest)

- `verificationNode` after post-approval / file resume.
- Emit per-acceptance-criterion outcomes:
  - `VERIFIED` — supported by actual test/check evidence executed for this run.
  - `NOT_RUN` — no verification command or check was executed.
  - `NEEDS_HUMAN_REVIEW` — evidence requires human judgement.
  - `FAILED` — an executed check failed.
- Include evidence/provenance where available.
- **v1 scope:** coverage assessment / checklist generation only — **does not** claim tests passed or criteria verified merely because the model generated a positive checklist. If no checks ran, label criteria `NOT_RUN` or `NEEDS_HUMAN_REVIEW`, never invent `VERIFIED`.
- Do not introduce an unrelated test-execution platform in v1.

### Phase 6 — Web Agent Tasks UI

- Toggle + `SpecificationReviewPanel`.
- Timeline labels; polling/restore for new status.
- Keep `ApprovalBatchPanel` unchanged in meaning.

### Phase 7 — Hardening & regressions

- OverviewController SDD regressions; ProductController analyze-only regressions in **both** SDD-enabled and non-SDD modes (§3.6 / §16.2).
- Manual Agent Tasks UI checklist.
- Typecheck/test all workspaces.

**Dependency notes:** Phase 3 needs Phase 0–2. Phase 6 needs Phase 2–3 for real polling. Phase 5 can soft-land after Phase 3 if verification is minimal.

**Explicit non-dependencies:** Git, Docker, Redis/BullMQ, full auth, Conversation APIs, DELETE/RENAME.

---

## 19. Risks and selected decisions

### 19.1 Risks

| Risk | Mitigation |
| ---- | ---------- |
| Confusing two wait states in UI/API | Distinct status + distinct panels; hard API guards |
| Breaking non-SDD runs | Default `sddEnabled=false`; conditional graph edges |
| Spec stored only in checkpoint → UI loss on RUNNING null snapshot | Persist Nest `awaiting_specification` snapshot on spec wait (mandatory §5.8) |
| LLM invents requirements/files | Deterministic post-process + inventory authority + approve gate |
| Traceability theater (IDs without enforcement) | **D7** Gate A + Gate B blocking; no warn-only |
| Nest approve vs LangGraph checkpoint desync | §5.6 durable `*_PENDING_RESUME` + lease claim + inspect reconcile from **matching consume identity**; never assume dual atomic commit; never blind-restore after ambiguous timeout; never reconcile from `graphAdvancedPastSpecWait` alone |
| Stale RUNNING after Nest crash mid-resume | Nest lease + inspect; process-local single-flight; do not assume WAITING means idle |
| Concurrent resume after lease expiry while AI still processing | Process-local single-flight under **single-instance** AI engine; Nest honors `singleFlightActive` / `RESUME_IN_PROGRESS` |
| Multi-instance AI engine race | **Out of v1** — stop old process before start; no replicas/cluster/rolling overlap; future work needs real distributed lock |
| Analyze-only invents proposals | Deterministic `executionIntent` (§3.6) + routers + Gate A/B + propose hard gates; ProductController + negative/conflict tests |
| Traceability theater (`taskIds` only) | Deterministic resolve to approved FR/NFR/AC; reject unknowns/unlinked tasks (§12.2) |
| Revise/reject accidentally planning | Mandatory `routeAfterSpecificationDecision` |
| Draft overwriting approved authority | Separate approved snapshot channels; approve-only write; numeric version identity |
| Double-resume / wrong action / payload swap | Separate resume actions; complete decision fingerprint; `RESUME_IN_PROGRESS` / payload-mismatch codes |
| Cancel-wait racing resume | Same single-flight; no cancel while ACTIVE; reconcile if consumed (§14.1) |
| False verification claims | Honest outcomes; no inventing `VERIFIED` without executed evidence |
| Human reject mapped to FAILED | §21.4: reject + cancel-wait → `CANCELLED`; technical → `FAILED` |
| Scope creep into redesign/auth/git | Enforce non-goals in review of implementation PRs |

### 19.2 Decisions D1–D9 (**selected plan decisions** — ready for `tasks.md`)

| ID | Topic | Selected decision |
| -- | ----- | ----------------- |
| **D1** | Spec pause model + Nest status | Second LangGraph interrupt + new `WAITING_SPEC_APPROVAL` on AgentRun / shared-types; `executionStatus` set before `interrupt()`. |
| **D2** | Spec artifact format | JSON authority in shared-types; Markdown derived only (not dual SoT). |
| **D3** | Ambiguity UX | Block approve unless assumptions explicitly accepted or revised. |
| **D4** | Prisma shape | Dedicated `FeatureSpecificationVersion` model (+ optional AgentRun pointers with **numeric** `approvedSpecificationVersion`); exact statuses `APPROVED_PENDING_RESUME`, `REJECTED_PENDING_RESUME`, `REVISE_PENDING_RESUME`. No JSON-only alternative. |
| **D5** | UI integration | `SpecificationReviewPanel` inside Agent Tasks (no redesign). |
| **D6** | `forbiddenFiles` syntax | Exact paths + directory prefixes (no globs in v1). |
| **D7** | Traceability strictness | Blocking Gate A (tasks) + Gate B (proposals) before Nest persistence; deterministic `taskIds` → task → approved FR/NFR/AC; no warn-only; no human override in v1. |
| **D8** | Stuck `WAITING_SPEC_APPROVAL` recovery | Operator-guarded cancel-wait (§14.1) using existing operator shared-secret guard → AgentRun **`CANCELLED`**; race-safe via same single-flight; expire pending decision; preserve audit; no FS; no proposal COMPLETE; never SUCCEEDED; never restart from START. Separate from proposal-batch recovery. |
| **D9** | Enablement | Opt-in `sddEnabled` default false for rollout. |

**Additional v1 scope decisions (locked):**

- Specification **reopen after approval** is **OUT OF SCOPE** for v1 (revise-before-first-approval only).
- AgentRun terminal for human rejection and authorized cancel-wait remains existing **`CANCELLED`**.
- Technical generation/validation failures remain **`FAILED`**.
- Exactly **one** active AI-engine process for graph execution/resume in v1.
- Verification is a lightweight honest coverage assessment — not a false claim of executed verification.

These decisions are **selected and implementation-ready**. They are not awaiting re-confirmation as open alternatives. Creating `tasks.md` next may proceed from this plan.

---

## 20. Data flow (SDD-enabled run)

```
Web: POST /agent-runs { task, sddEnabled: true }
  → Nest creates Task + AgentRun(RUNNING)
  → Nest invokes AI workflow

AI graph:
  analysis → (constraints + inventory)
  specificationNode → Nest upsert draft spec (featureSpecification only)
  waitForSpecificationApprovalNode
      → executionStatus = WAITING_SPEC_APPROVAL
      → interrupt
  → workflow returns WAITING_SPEC_APPROVAL
  → Nest persists awaiting_specification snapshot + status

Web poll: shows SpecificationReviewPanel
Web: POST specification/approve
  → Nest CAS: version PENDING_APPROVAL → APPROVED_PENDING_RESUME
        (+ resumeAttemptId + complete payload fingerprint)
  → Nest CAS: AgentRun WAITING_SPEC_APPROVAL → RUNNING (+ claim/lease timestamps)
  → Nest calls AI resume (continue_after_specification_decision + resumeAttemptId
        + complete payload / fingerprint; numeric specificationVersion)
  → AI engine (single instance): process-local single-flight; on consume persist
        specResumeConsumedAttemptId + complete specResumeConsumedDecision
        (+ approved* channels with numeric approvedSpecificationVersion)
  → on success: Nest commits version APPROVED from matching consume identity; clear lease
  → on 409 RESUME_IN_PROGRESS: Nest keeps RUNNING + same attempt; continue inspect
  → routeAfterSpecificationDecision → planningNode (or finalize if ANALYZE_ONLY)
  → review → breakdown → Gate A (taskTraceabilityValidation)
  → propose Stage A/B → Gate B → Nest FileChange/Approval batch
        (hard-blocked if ANALYZE_ONLY; no Nest persist before Gate B)
  → file interrupt WAITING_APPROVAL
  → human approve → apply → resume continue_after_apply
  → verification (honest outcomes) → finalize SUCCEEDED

On definite resume failure: restore WAITING_SPEC_APPROVAL; keep APPROVED_PENDING_RESUME; retry same payload (no new draft)
On RESUME_IN_PROGRESS / lease expiry while AI still processing: keep RUNNING; singleFlightActive blocks competing resume
On ambiguous timeout: inspect matching consume identity vs orphan vs ambiguous advancement (§5.6)
On human reject / operator cancel-wait: AgentRun CANCELLED (not FAILED)
```

---

## 21. State transitions

### 21.1 AgentRun.status (proposed)

Terminal outcomes are **mutually exclusive branches**, not a linear walk through every status.

```
PENDING → RUNNING
            │
            ├─(technical failure)──────────────────────────────► FAILED
            │
            ├─(SDD)► WAITING_SPEC_APPROVAL
            │            │
            │            ├─(human reject / §14.1 cancel-wait)──► CANCELLED
            │            │
            │            ├─(Nest lease claim for spec resume)──► RUNNING
            │            │     │
            │            │     ├─ definite resume fail / unconsumed idle restore
            │            │     │     └─► WAITING_SPEC_APPROVAL (retryable; keep *_PENDING_RESUME)
            │            │     ├─ RESUME_IN_PROGRESS / in-flight ──► stay RUNNING
            │            │     │     (same attempt+payload; do not restore wait)
            │            │     ├─ ambiguous transport ──► stay RUNNING until inspect
            │            │     │     ├─ matching consume identity ──► reconcile (no wait restore)
            │            │     │     ├─ singleFlightActive ──► ACTIVE; no competing-resume
            │            │     │     ├─ past wait w/o consume identity ──► inconsistent; safe recovery
            │            │     │     └─ unconsumed orphan ──► WAITING_SPEC_APPROVAL or re-claim
            │            │     └─ resume success ──► (continue below)
            │            │
            │            └─(revise re-wait after successful revise resume)
            │                  └─► WAITING_SPEC_APPROVAL (new draft snapshot; attempt channels cleared)
            │
            ├─(analyze-only success)───────────────────────────► SUCCEEDED
            │
            ├─(file proposals COMPLETE)──► WAITING_APPROVAL
            │                                  │
            │                                  ├─(file resume claim)──► RUNNING
            │                                  │                         │
            │                                  │                         ├─► SUCCEEDED
            │                                  │                         ├─► FAILED
            │                                  │                         └─► CANCELLED
            │                                  └─(batch cancel paths)──► CANCELLED
            │
            └─(non-SDD / post-spec implementation success)─────► SUCCEEDED
```

From `RUNNING` after a **successful** spec-approve resume, the run continues the existing pipeline and may later reach `WAITING_APPROVAL` (files), then `RUNNING` (file resume), then a **single** terminal among `SUCCEEDED` / `FAILED` / `CANCELLED`. It does **not** pass through `CANCELLED` then `FAILED` then `SUCCEEDED` then `WAITING_APPROVAL` as a sequence.

**Crash/retry claim path (spec) — Nest view; AI exclusivity in §5.6:**

```
WAITING_SPEC_APPROVAL
  → (record *_PENDING_RESUME + resumeAttemptId + payload fingerprint)
  → RUNNING (+ resumeClaimedAt / resumeLeaseExpiresAt)
      ├─ engine success → reconcile from matching consume identity; clear lease
      │     └─ next: RUNNING | WAITING_SPEC_APPROVAL (revise) | WAITING_APPROVAL | SUCCEEDED | CANCELLED
      ├─ 409 RESUME_IN_PROGRESS → stay RUNNING (ACTIVE; same attempt+payload)
      ├─ definite failure → WAITING_SPEC_APPROVAL (keep *_PENDING_RESUME); retryable
      ├─ ambiguous failure → stay RUNNING until inspect
      │     ├─ matching consume identity → reconcile Prisma; do not restore wait
      │     ├─ singleFlightActive (may still show WAITING_SPEC_APPROVAL) → ACTIVE; no competing-resume
      │     ├─ past wait without consume identity → inconsistent; safe recovery only
      │     └─ unconsumed orphan → release or re-claim same/superseding attempt per §5.6
      └─ Nest crash → lease expires → same inspect-driven recovery (not lease-alone exclusivity)
```

Invalid: `WAITING_SPEC_APPROVAL` → file apply/resume. Invalid: auto transition apply → resume. Invalid: invent SUCCEEDED because decide/resume failed. Invalid: blind `RUNNING → WAITING_SPEC_APPROVAL` after ambiguous timeout without inspect. Invalid: competing Nest resume while inspect reports `singleFlightActive`. Invalid: mark APPROVED/REJECTED/SUPERSEDED from `graphAdvancedPastSpecWait` alone. Invalid: cancel-wait while resume ACTIVE.

### 21.2 Specification version status

```
NONE → DRAFT → PENDING_APPROVAL
  → APPROVED_PENDING_RESUME → APPROVED
  → REJECTED_PENDING_RESUME → REJECTED
  → REVISE_PENDING_RESUME   → SUPERSEDED (prior) + new DRAFT/PENDING_APPROVAL
  → (§14.1 cancel-wait) REJECTED/SUPERSEDED with audit
```

v1 has **no** APPROVED → SUPERSEDED reopen path (§5.7 out of scope).

Graph `specificationStatus` mirrors the business outcome (`APPROVED` / `REJECTED` / draft pending). Approved JSON lives only in `approvedFeatureSpecification` after successful approve resume/reconcile. `approvedSpecificationVersion` / resume `specificationVersion` are **numeric**. `resumeAttemptId` + fingerprint + lease fields are meaningful while `*_PENDING_RESUME` / claim active.

### 21.3 File proposal persistence (unchanged)

`NONE → IN_PROGRESS → COMPLETE | INCOMPLETE` with existing approve/apply/resume gates.

### 21.4 Terminal outcome standardization (required)

Inspected **existing** status model (do not assume inventing `CANCELLED`):

| Surface | Current values (existing) | SDD addition |
| ------- | ------------------------- | ------------ |
| Prisma `AgentRunStatus` | `PENDING`, `RUNNING`, `WAITING_APPROVAL`, `SUCCEEDED`, `FAILED`, **`CANCELLED`** | Add **`WAITING_SPEC_APPROVAL`** only |
| shared-types `AgentExecutionStatus` | same as above + `DEPENDENCY_UNAVAILABLE` | Add **`WAITING_SPEC_APPROVAL`** only |
| Workflow / `mapWorkflowStatusToDb` | maps known statuses; unknown → incorrectly `FAILED` today | Map `WAITING_SPEC_APPROVAL`; keep `CANCELLED`→`CANCELLED`, `FAILED`→`FAILED` |

**Standard mapping for SDD terminals:**

| Outcome | AgentRun / workflow status | Notes |
| ------- | -------------------------- | ----- |
| Human specification **rejection** | **`CANCELLED`** | Via reject decide + successful/reconciled reject finalize. Version → `REJECTED`. |
| Authorized specification-wait **cancellation** (§14.1 cancel-wait) | **`CANCELLED`** | Not `FAILED`. Audit reason `spec_wait_cancelled`. |
| Technical generation/validation failure (spec parse, Gate A/B traceability, scope fail-closed after revisions exhausted, provider misconfig, etc.) | **`FAILED`** | Never call these `CANCELLED`. |
| Successful analyze-only completion (§3.6) | **`SUCCEEDED`** | No FileChange/Approval. |
| Successful implementation completion | **`SUCCEEDED`** | Existing meaning. |

**Required status changes:** add `WAITING_SPEC_APPROVAL` to Prisma + shared-types unions + Nest mappers. **`CANCELLED` already exists** — use it; do not introduce a parallel “rejected” AgentRun status. Graph/UI copy may say “rejected,” but persisted AgentRun status for human reject / cancel-wait is `CANCELLED`.

---

## 22. API contract proposals (summary)

### Start run

`StartAgentRunRequest`: `{ task: string; sddEnabled?: boolean }`

### Agent run result additions

- `sddEnabled: boolean`
- `featureSpecification: FeatureSpecification | null`
- `approvedFeatureSpecification` / `approvedSpecificationVersion: number | null` (numeric)
- `specificationStatus: ...`
- `specificationVersion: number | null` (numeric current draft)
- `executionIntent?: 'ANALYZE_ONLY' | 'IMPLEMENTATION_ALLOWED'`
- `verification: VerificationSummary | null` — per-AC outcomes `VERIFIED` | `NOT_RUN` | `NEEDS_HUMAN_REVIEW` | `FAILED` (+ optional evidence)

### Spec decide

`POST .../specification/approve` body: `{ acceptedAssumptionIds?: string[] }`  
`POST .../specification/reject` body: `{ reason?: string }`  
`POST .../specification/revise` body: `{ feedback: string }`  
`POST .../specification/cancel-wait` body: `{ reason: string; operatorId: string }` — operator-guarded (**D8**); not ordinary UI

**v1 does not include** reopen.

Decide endpoints follow §5.6 (durable pending-resume + complete payload fingerprint + lease claim + AI resume + checkpoint reconcile). Idempotent retries allowed only for the same complete decision payload + `resumeAttemptId`.

### AI engine resume (spec)

```
{
  executionId, workspaceId, nestApiBaseUrl,
  action: 'continue_after_specification_decision',
  decision: 'approve' | 'reject' | 'revise',
  specificationVersion: number,          // numeric — not Prisma row id
  resumeAttemptId: string,
  decisionPayloadFingerprint: string,
  acceptedAssumptionIds?, feedback?, reason?
}
```

HTTP contract highlights (§5.6 / §8 / §16 / §20):

| Situation | AI-engine response | Nest behavior |
| --------- | ------------------ | ------------- |
| Same attempt+payload while processing | `409 RESUME_IN_PROGRESS` | ACTIVE: keep RUNNING; keep attempt+payload; continue inspect |
| Same attempt, changed payload | `409 RESUME_ATTEMPT_PAYLOAD_MISMATCH` | Reject; do not alter decision |
| Different attempt while single-flight active | `409` reject | Do not steal; do not advance |
| Matching consume identity | Idempotent success snapshot | Reconcile if needed; no second resume |
| Past wait without matching consume identity | Ambiguous/inconsistent evidence | Safe recovery; never guess decision |

**Checkpoint inspect (spec recovery):** read-only fields in §5.6 including complete `specResumeConsumedDecision` (fingerprint) and `graphAdvancedPastSpecWait` as **non-authoritative** evidence only.

File resume remains `{ action: 'continue_after_apply', approvalId, ... }` and still requires `WAITING_APPROVAL` + apply-before-resume.

---

## 23. Error / recovery behavior (condensed)

Fail closed on: invalid spec JSON, unresolved intended file restrictions, scope violations at review/propose, **Gate A/B missing or unresolved requirement/task links**, analyze-only reaching propose, wrong-status HITL actions, wrong resume action, payload mismatch on same attempt, missing checkpoints on resume, planning without approved snapshot, inventing `VERIFIED` without evidence.

Preserve: incomplete proposal batch operator recovery; applied disk left alone unless explicit rollback; no inventing `COMPLETE` / SUCCEEDED from failed decide/resume; no blind wait-restore after ambiguous resume timeout; treat `RESUME_IN_PROGRESS` as ACTIVE; no competing resume while AI `singleFlightActive`; no multi-instance AI-engine deployment in v1.

Spec-wait stuck runs: §14.1 operator cancel-wait → **`CANCELLED`** only (separate from proposal-batch recovery; race-safe with resume). Human spec reject → **`CANCELLED`**. Technical validation/generation → **`FAILED`**.

---

## 24. Mapping: acceptance criteria → implementation areas

Concise area map (full phase/test matrix is §16.5):

| AC | Meaning | Planned implementation areas |
| -- | ------- | ---------------------------- |
| **AC-001** | Approved spec before planning when SDD on | `specificationNode` + wait interrupt + `routeAfterSpecificationDecision`; planning precondition on approved channels; Nest `WAITING_SPEC_APPROVAL` |
| **AC-002** | Planning consumes approved spec | `planningNode` reads `approvedFeatureSpecification` + `approvedSpecificationVersion` only |
| **AC-003** | Structural file constraints | `allowedFiles`/`forbiddenFiles`; state channels; extend `task-constraints`; allowlist authority §11.1 |
| **AC-004** | Out-of-scope plan files rejected before LLM approve | `reviewNode` deterministic gate vs approved snapshot |
| **AC-005** | Out-of-scope proposals rejected; no partial actionable batch | Gate A + Gate B + propose Stage A/B; Nest propose fail-closed |
| **AC-006** | Revisions preserve spec + evidence | immutable approved version rows + approved channels; inventory retained; revise-before-first-approval (no v1 reopen) |
| **AC-007** | Requirements traceability | IDs in spec; required task/proposal fields; Gate A then Gate B; honest verification outcomes |
| **AC-008** | Preserve file HITL + recovery; no auto-apply/resume | Reuse wait/approve/apply/resume/recover; separate spec actions/status |
| **AC-009** | No silent invention of requirements/scope | ambiguity fields; approve gate; 7.1.3F + §3.6 `executionIntent`; ProductController planned regressions |
| **AC-010** | OverviewController regressions + ProductController analyze-only | Keep/extend existing suites; planned SDD Overview + ProductController **both modes** |
| **AC-011** | Inventory ≠ model authority | Keep `composeGroundedAnalysis` / `retrievedFileInventory`; spec evidenceRefs |
| **AC-012** | Spec approval ≠ file-change approval | Distinct status, endpoints, UI panel, interrupt type, resume action, `executionStatus` |
| **AC-013** | No silent allowlist expansion/filter from bad paths/ambiguity | normalize/validate; parser reject; human scope change only via new approved version |

---

## 25. Architecture overview diagram

```
                    ┌──────────────────────────────┐
                    │  Agent Tasks UI (apps/web)   │
                    │  + SpecificationReviewPanel  │
                    │  + ApprovalBatchPanel (exist)│
                    └──────────────┬───────────────┘
                                   │ REST
                    ┌──────────────▼───────────────┐
                    │ Nest agent-runs (apps/api)   │
                    │ AgentRun / AgentStep         │
                    │ FeatureSpecificationVersion  │
                    │ FileChange / Approval        │
                    └──────────────┬───────────────┘
                                   │ HTTP /internal workflow + resume
                    ┌──────────────▼───────────────┐
                    │ AI engine LangGraph (1 proc) │
                    │ analysis → spec → interrupt  │
                    │ → plan → review → tasks      │
                    │ → Gate A → propose → Gate B  │
                    │ → file interrupt → verify    │
                    │ PostgresSaver (langgraph)    │
                    │ FS propose/apply/rollback    │
                    └──────────────────────────────┘
```

---

## 26. Component-by-component change list

| Component | Existing / Proposed |
| --------- | ------------------- |
| `graph.ts` | **Change** — add nodes/edges (Gate A, verification); activity metadata |
| `state.ts` | **Change** — SDD channels incl. numeric versions + complete consume identity |
| `nodes.ts` | **Change** — planning/review/breakdown; new wait/spec/Gate A/verify helpers |
| `task-constraints.ts` | **Change** — denylist + effective scope + `extractTaskExecutionIntent` |
| `propose-file-change.ts` | **Change** — effective scope + Gate B before Nest + ANALYZE_ONLY hard refuse |
| `run.ts` / `http.ts` | **Change** — interrupt discrimination; spec resume + attempt/fingerprint; process-local single-flight (also cancel-wait); `RESUME_IN_PROGRESS`; inspect |
| `nest-activity` / search / file-propose clients | **Reuse**; add nest-specification client |
| `agent-runs.service/controller` | **Change** — start flag, snapshots, status |
| `file-change-approvals.service` | **Reuse** + status guards |
| Prisma schema | **Change** — status enum + spec storage |
| `packages/shared-types` | **Change** — contracts/parsers |
| `AgentTasksPanel` | **Change** — toggle + embed spec panel |
| `SpecificationReviewPanel` | **New** |
| `ApprovalBatchPanel` | **Reuse** (guards only if needed) |
| Redis/Docker/Git/Auth/Conversations | **Out of scope** |

---

## 27. Non-goals (reaffirmed)

- Git integration
- Docker / Redis / BullMQ
- Full authentication
- Conversation/Message product APIs
- DELETE/RENAME apply/rollback support
- Unrelated UI or database redesign
- Multi-instance / clustered AI-engine deployment for v1
- Specification reopen after approval (v1)
- Automated test-execution platform beyond honest coverage assessment
- Implementing code or creating `tasks.md` as part of this deliverable

---

## 28. Document control

| Item | Value |
| ---- | ----- |
| Plan authoring mode | Documentation only — final architecture correction & approval-readiness audit |
| Spec (`spec.md`) modified? | No |
| Source code modified? | No |
| Prisma / shared-types / LangGraph / Nest / web modified? | No |
| Packages installed? | No |
| `tasks.md` created? | No |
| Only this file modified? | Yes — `docs/specs/001-spec-driven-workflow/plan.md` |

Next expected deliverable (when requested): `docs/specs/001-spec-driven-workflow/tasks.md` broken down from the phases in §18, implementing the selected D1–D9 and v1 scope decisions in this plan.
