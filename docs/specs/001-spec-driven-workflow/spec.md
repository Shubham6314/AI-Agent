# Feature Specification: Spec-Driven Development Workflow

| Field | Value |
| ----- | ----- |
| Spec ID | `001-spec-driven-workflow` |
| Status | Draft (documentation only) |
| Product | DevPilot |
| Related docs | `docs/PRD.md`, `.devpilot/constitution.md`, `AGENTS.md` |
| Implementation status | **Not implemented** as an SDD product workflow. Partial foundations exist in the current agent plan-run (analysis, deterministic file allowlists, HITL propose/approve/apply/resume). See §16. |

This document defines the first Spec-Driven Development (SDD) feature for DevPilot. It is a requirements specification only. It does not authorize schema, API, LangGraph, or UI changes by itself. Follow-on `plan.md` / `tasks.md` (out of scope for this deliverable) would translate this into implementation work.

---

## 1. Problem statement

DevPilot’s agent plan-run today can move from a free-form user task into analysis, planning, review, task breakdown, and file-change proposals with human approval before disk apply. That HITL path is valuable, but several failure modes remain when requirements are not captured as an approved, structured specification:

1. **Misunderstood requirements.** Agent Tasks can reinterpret the user’s intent during analysis or planning without a durable “WHAT to build” artifact that a human has approved.
2. **Evidence vs. model claims.** Analysis can produce prose that contradicts retrieved/indexed codebase evidence (for example, claiming a retrieved module does not exist). LLM output must not replace verified inventory.
3. **Scope expansion.** Planning can propose files, modules, or work beyond explicit user constraints (for example, changing a service/module when the user said “modify only `src/overview/overview.controller.ts`”).
4. **Incomplete review context.** Review can approve or reject plans using incomplete or inconsistent context when requirements, constraints, and evidence are not structured and authoritative.
5. **Proposal scope drift.** File proposals need deterministic enforcement of user-specified (and later specification-approved) file scope before anything reaches human file-change approval.
6. **Authority of LLM output.** LLM-generated analysis, plans, and proposals must not be treated as authoritative when deterministic validation can establish the truth (path allowlists, inventory, structural requirement checks).

Partial foundations already reduce some of these risks (deterministic allowlist extraction from the user task, retrieved file inventory composition, deterministic plan/proposal allowlist gates). They do **not** yet constitute SDD: there is no generated feature specification, no human **specification** approval distinct from file-change approval, and no requirements-traceability model through plan → tasks → proposals → verification.

---

## 2. Goals

- Insert a structured **Specification / Requirements** stage after codebase analysis and before implementation planning.
- Require **human specification approval** (approval of WHAT should be built) before planning proceeds.
- Preserve the existing **file-change** HITL lifecycle (propose → approve → apply → rollback → resume) as approval of WHICH CODE may be applied.
- Represent explicit user constraints (especially file scope) structurally and validate them deterministically at plan, proposal, and related gates.
- Keep retrieved codebase evidence distinguishable from LLM-generated analysis.
- Enable requirements traceability from specification through plan, tasks, proposals, acceptance criteria, and verification.
- Complement—not replace—LangGraph interrupt / `WAITING_APPROVAL`, proposal persistence lifecycle, and operator recovery safeguards.

---

## 3. SDD workflow

### 3.1 Intended end-to-end flow

```
User Task
  → Codebase Analysis
  → Specification / Requirements
  → Human Specification Approval
  → Implementation Plan
  → Implementation Tasks
  → Validation
  → File Change Proposal
  → Human File-Change Approval
  → Apply
  → Resume
  → Verification
```

### 3.2 Mapping to today’s graph (informative)

Current LangGraph plan-run nodes (implemented):

`supervisorNode` → `analysisNode` → `planningNode` → `reviewNode` → (`planningNode` revision \| `breakdownNode`) → `proposeFileChangeNode` → `waitForHumanApprovalNode` → `postApprovalNode` → `finalizeNode`

SDD **extends** this conceptual pipeline. Exact node names, interrupts, and persistence shapes for specification approval are **open** (§16). This specification requires the logical order above; it does not mandate a particular graph topology beyond:

- Specification generation consumes analysis + evidence + user task.
- Planning must not run against an unapproved specification once SDD is enabled for a run.
- File-change human approval remains the existing propose/interrupt/`WAITING_APPROVAL` path (or an equivalent that preserves constitution rules).

### 3.3 Two distinct human approvals

| Approval kind | Approves | Does not approve | Disk effect |
| ------------- | -------- | ---------------- | ----------- |
| **Specification approval** | WHAT should be built: requirements, constraints, file scope, non-goals, acceptance criteria | Concrete code diffs or disk writes | None |
| **File-change approval** | WHICH CODE changes may later be applied (proposed `FileChange` / `Approval` batch) | The product requirements themselves | None until separate **Apply** |

Rules:

- Specification approval ≠ file-change approval.
- File-change approval ≠ apply.
- Apply ≠ resume.
- Rejecting a specification must not invent file proposals. Rejecting file changes must not rewrite the approved specification.
- SDD must not introduce auto-apply or auto-resume shortcuts (constitution §5, §7).

---

## 4. Specification structure

A generated feature specification is a structured artifact (format TBD: JSON and/or Markdown with required sections). When SDD is active, the artifact MUST include the following sections. Empty sections are allowed only when explicitly marked `none` / `n/a` with rationale—not omitted silently when the user stated related constraints.

| Section | Purpose |
| ------- | ------- |
| `objective` | One clear statement of the user-facing outcome. |
| `functionalRequirements` | Discrete, testable requirements (`FR-###`). |
| `nonFunctionalRequirements` | Performance, security, reliability, operability constraints (`NFR-###`) when applicable. |
| `constraints` | Hard limits derived from the user task and analysis (including file-scope constraints). |
| `allowedFiles` | Structured workspace-relative allowlist when the user (or approved clarification) restricts editable paths. Empty/null only when the task is unconstrained (§5.7). |
| `forbiddenFiles` | Structured denylist when the user forbids paths/patterns. Complements `allowedFiles`; does not replace path-safety root containment. |
| `nonGoals` | Explicitly out of scope for this run. |
| `acceptanceCriteria` | Numbered criteria (`AC-###`) that define done for this feature/run. |
| `testingRequirements` | Required tests or regression scenarios (unit/integration/manual). |
| `assumptions` | Explicit assumptions that need human visibility; never silent inventions of scope. |
| `ambiguitiesRequiringClarification` | Unresolved questions. Non-empty implies the specification is not ready for approval without human resolution or accepted assumption. |
| `evidenceRefs` (recommended) | References to retrieved inventory / chunk identities used while drafting the spec—not LLM-invented files. |
| `requirementIds` (recommended) | Stable IDs used for traceability (§10). |

### 4.1 Authority

After human specification approval, the approved specification is the **authoritative** input for planning, breakdown, deterministic scope validation, proposal gates, and verification expectations—superseding free-form reinterpretation of the original task text, while the original `userTask` remains auditable provenance.

---

## 5. Deterministic constraints

### 5.0 Terminology mapping (SDD ↔ current implementation)

| SDD term (this spec) | Current implementation |
| -------------------- | ---------------------- |
| `allowedFiles` | `allowedFilePaths` on agent/graph state (Milestone 7.1.3F) |
| `forbiddenFiles` | **Future SDD capability**; not currently represented as a structured graph state field |
| Specification (approved structured artifact, §4) | **Future** approved structured specification; not implemented yet |
| Current 7.1.3F task constraints | Existing deterministic **file-scope allowlist** mechanism (`task-constraints` → `allowedFilePaths`) |

### 5.1 Principle

Explicit user constraints such as:

> modify only `src/overview/overview.controller.ts`

MUST be represented structurally (`allowedFiles` / related constraint fields) and validated deterministically in code. Prompts may restate constraints for the model, but **must not be the only enforcement mechanism**.

SDD extends this so approved specifications carry the same (or stricter) structural scope into later stages. Current Milestone 7.1.3F behavior is a partial foundation only—not the final SDD constraint design (see §5.1.1 and §5.0).

### 5.1.1 Current 7.1.3F constraint extraction (informative; not final SDD design)

Today’s deterministic file-scope mechanism (`task-constraints`, Milestone 7.1.3F) is **rule/regex based**. It primarily recognizes **explicit modification-scope wording**, for example:

> modify only `src/overview/overview.controller.ts`

Current behavior (as audited):

| Input pattern | Current outcome |
| ------------- | --------------- |
| Explicit modify-only / modify-just path wording | Can become structured `allowedFilePaths` (allowlist) |
| Analyze-only requests (no explicit modify-only scope) | Do **not** currently create an allowlist automatically |
| Soft negative prose (e.g. “do not modify services”) | Does **not** currently create a structured forbidden-file denylist |

This is an existing deterministic allowlist foundation. It is **not** the final SDD design for constraint extraction, denylists, or specification-approved scope.

### 5.2 Path normalization

- Store and compare workspace paths in a stable relative form (forward-slash separators).
- Trim whitespace; drop a single leading `./` when present.
- Path equality is case-insensitive on Windows hosts; case-sensitive otherwise (match current constraint helpers).
- Invalid paths MUST NOT be silently “fixed” into different targets.

### 5.3 Windows path separators

- Accept `\` in user input for constraint extraction.
- Normalize to `/` for storage and comparison.
- Do not treat `src\overview\overview.controller.ts` and `src/overview/overview.controller.ts` as different scopes on Windows.

### 5.4 Absolute paths

- Constraint and proposal paths MUST be workspace-relative.
- Absolute paths (POSIX-rooted or Windows drive-letter) are **invalid** for allowlists/proposals and MUST be rejected with an explicit note—not coerced into relative paths by stripping prefixes.

### 5.5 Traversal paths

- Paths containing `..` segments are **invalid**.
- Workspace filesystem operations continue to enforce root containment / symlink safety under the registered absolute `rootPath` (existing scanner/filesystem guards). SDD constraints do not weaken those guards.

### 5.6 Ambiguous file references

Examples: “only OverviewController” when multiple inventory matches exist; a stated restriction that cannot be resolved to exactly one retrieved path.

Required behavior:

- Do **not** invent an allowlist.
- Record ambiguity in `ambiguitiesRequiringClarification` and/or constraint notes.
- Do **not** silently expand or silently filter the user’s requested scope.
- Prefer blocking specification approval (or requiring an explicit human-accepted assumption) over guessing.

### 5.7 Allowed files, forbidden files, unconstrained tasks

| Mode | Status today | Structural representation | Enforcement |
| ---- | ------------ | ------------------------- | ----------- |
| Explicit allowlist | **Implemented today** via Milestone 7.1.3F (`allowedFilePaths`; SDD name: `allowedFiles`) | Non-empty allowlist | Plans/proposals listing any other path → deterministic reject |
| Explicit denylist | **SDD target / future capability** — `forbiddenFiles` is **not** implemented as a structured graph state field today | Non-empty `forbiddenFiles` (when SDD ships) | Plans/proposals hitting denylist → deterministic reject |
| Both | Future SDD (allowlist exists today; denylist does not) | Allowlist ∩ ¬denylist | Path must be allowed and not forbidden |
| Unconstrained | Current default when no modify-only allowlist is extracted | No resolved allowlist/denylist | No file-scope hard gate from SDD; path safety and product limits (CREATE/MODIFY, max files, size) still apply |

Do **not** treat `forbiddenFiles` as already implemented. Soft negative prose in the user task does not currently produce a denylist (§5.1.1).

### 5.8 No silent scope mutation

The system MUST never:

- silently add files to an approved allowlist,
- silently drop out-of-scope files from a plan/proposal to make it “pass”,
- silently convert a failed constraint extraction into an unconstrained run when the user clearly stated a restriction that could not be applied.

Out-of-scope paths in a generated plan SHOULD remain visible for diagnosis while the plan/proposal is deterministically rejected (consistent with current planning behavior that records violations without filtering paths away).

---

## 6. Codebase evidence

### 6.1 Distinguishability

Retrieved/indexed codebase evidence MUST remain distinguishable from LLM-generated analysis:

- **Verified retrieved file inventory** — derived from search hits / indexed chunks; authoritative for “which paths were retrieved.”
- **Retrieved excerpts** — untrusted context for prompting (prompt-injection aware), but path/line provenance is system-produced.
- **Model analysis** — non-authoritative for file existence and inventory membership.

Existing composition patterns (for example, `composeGroundedAnalysis` + `retrievedFileInventory` in agent state) illustrate the required separation. SDD specifications MUST NOT allow the model to replace verified inventory with unsupported claims.

### 6.2 Rules

- If a path appears in the verified inventory, analysis/spec text MUST NOT be treated as proof that the file does not exist.
- Specifications may cite inventory paths; they MUST NOT introduce editable scope solely from speculative model claims.
- Insufficient retrieval MUST be surfaced (`insufficientContext` / ambiguities)—not filled with invented modules.

---

## 7. Planning

### 7.1 Authoritative input

Planning MUST consume the **approved specification** as authoritative input (plus retained evidence references as needed).

The implementation plan MUST remain within:

- approved functional / non-functional requirements,
- approved constraints,
- approved file scope (`allowedFiles` / `forbiddenFiles`),
- approved non-goals.

### 7.2 Plan content expectations

Plans continue to express summary, steps, likely files, dependencies, and risks (current `AgentImplementationPlan` shape is informative; SDD may extend it later). Any `filesLikelyToChange` (or successor field) is subject to deterministic scope validation before LLM review approval can stand.

### 7.3 Revisions

See §11. Plan revisions after review rejection still consume the same approved specification.

---

## 8. Review

### 8.1 Deterministic validation first

Where deterministic checks can decide a hard failure, they MUST run **before** LLM review.

Example:

- Approved specification `allowedFiles` = [`src/overview/overview.controller.ts`]
- Generated plan proposes `src/overview/overview.module.ts`
- Result: **deterministic reject** (constraint violation). The LLM review turn MUST NOT be able to override this approve.

This matches the spirit of the current review gate on `filesLikelyToChange` vs `allowedFilePaths`.

### 8.2 LLM review responsibilities

When deterministic gates pass, LLM review still evaluates:

- correctness relative to the approved specification,
- architecture fit within stated non-goals/constraints,
- security concerns,
- completeness,
- requirement coverage (traceability to `FR-###` / `AC-###` where IDs exist).

Satisfying the file allowlist alone is **not** sufficient to approve a plan.

### 8.3 Validation stage (workflow)

The workflow’s **Validation** step (after implementation tasks, before file-change proposal) MUST re-check structural scope and required fields against the approved specification. Failures are blocking; they do not silently proceed to proposal persistence.

---

## 9. Proposal enforcement

### 9.1 Pre-persistence gates

File-change proposals MUST be validated against the approved specification (at least file scope and supported change types) **before**:

- Nest proposal persistence, and
- presenting the batch for human **file-change** approval.

### 9.2 Batch integrity for specification violations

- No out-of-scope file may reach the file-change approval stage.
- When a proposal **batch** violates the approved specification, the system MUST reject the batch without treating a filtered subset as success.
- **No partial persistence** of an out-of-scope batch: if any intended proposal fails the specification gate, none of that violating batch may be persisted as an actionable `WAITING_APPROVAL` approval set.

Note on existing Nest behavior: sequential proposal persistence can still fail mid-batch for transport/API reasons, leaving `proposalPersistenceStatus` `INCOMPLETE` and blocking approve/apply/resume. That incomplete-batch lifecycle and operator recovery remain in force (§12). SDD adds an earlier fail-closed gate so **scope violations** never start persisting an actionable approval batch.

### 9.3 Supported change types

Unless product explicitly expands support, proposals remain **CREATE/MODIFY** only (DELETE/RENAME enum values may exist in Prisma but apply/rollback support is CREATE/MODIFY only today). SDD MUST NOT require DELETE/RENAME to ship this workflow.

---

## 10. Requirements traceability

Requirements MUST be connectable across artifacts:

| Stage | Traceability expectation |
| ----- | ------------------------ |
| Specification | Stable IDs: `FR-###`, `NFR-###`, `AC-###` |
| Implementation plan | Steps/files reference requirement IDs they satisfy |
| Implementation tasks | Each actionable task references one or more requirement IDs |
| Proposed file changes | Each proposal references requirement IDs and/or task IDs motivating the change |
| Acceptance criteria | Mapped to verification checks |
| Verification | Post-resume evidence that `AC-###` were evaluated (automated and/or explicit human checklist)—format TBD |

Trace links may be structured fields or disciplined ID references in text in an early iteration, but they MUST be queryable enough to answer: “which requirement justified this proposed file?” Missing trace links for in-scope changes SHOULD be a validation finding (severity TBD—open question whether hard-fail or warn-with-human visibility in v1).

---

## 11. Revisions

When Review rejects a plan (deterministically or via LLM feedback):

1. The **approved specification and its constraints remain unchanged** unless the human explicitly reopens/revises the specification (separate flow; not implied by plan rejection).
2. Revision planning MUST preserve:
   - approved `allowedFiles` / `forbiddenFiles`,
   - approved non-goals and requirements,
   - original codebase evidence channels (`retrievedFileInventory`, relevant chunks) already on the run—do not discard them to “make room” for a broader plan.
3. Revision count / max-revision caps may still finalize without approval when exhausted (existing revision-cap behavior); that outcome MUST NOT weaken stored specification constraints on the run record.
4. A revision MUST NOT silently widen file scope or drop constraint notes.

---

## 12. Ambiguity handling

When the user’s request is ambiguous (unclear requirement, unresolved file reference, conflicting constraints):

- DevPilot MUST NOT invent requirements or file scope.
- Surface the ambiguity in `ambiguitiesRequiringClarification` (and related constraint notes).
- Either:
  - block specification approval until clarified, or
  - record an explicit assumption marked for human review/acceptance before approval.
- Ambiguity MUST NOT be resolved by silently choosing one of several inventory matches or by unconstrained fallback when a restriction was clearly intended but unresolvable.

---

## 13. Existing HITL workflow (must preserve)

SDD complements the existing lifecycle; it does not replace it.

Required preserved behaviors:

| Concern | Rule |
| ------- | ---- |
| Propose | Agents persist proposals only; propose validation must not mutate disk |
| Approve / Reject | Human file-change decision; approve does not write disk |
| Apply | Explicit disk mutation after approval |
| Rollback | Separate from reject/recover |
| Resume | Explicit LangGraph resume after required batch fully applied and proposal persistence `COMPLETE` |
| Interrupt | Durable pause at human file-change wait (`WAITING_APPROVAL`) with checkpointer (`PostgresSaver` in real deployments) |
| Proposal persistence | `NONE` → `IN_PROGRESS` → `COMPLETE` / `INCOMPLETE`; never invent `COMPLETE` via recovery shortcuts |
| Operator recovery | May cancel stuck/incomplete batches and expire pending approvals; must not silently rewrite applied disk state |

Ownership boundaries remain:

- Nest API / Prisma: business data, approvals, proposal persistence.
- AI engine: LangGraph, checkpoints (`langgraph` schema), workspace FS read/propose/apply/rollback.
- Web: talks only to the API.

---

## 14. Non-goals

Unless already implemented and required by the existing system, this specification does **not** include:

- Git integration (commit/PR automation)
- Docker packaging
- Redis / BullMQ job queues
- Full user authentication / multi-tenant auth
- Conversation / Message product APIs
- DELETE / RENAME file operations as supported apply/rollback types
- Unrelated UI redesign
- Unrelated database redesign

Documentation-only delivery of this `spec.md` also does **not** include creating `plan.md` or `tasks.md`.

---

## 15. Acceptance criteria

**AC-001** An approved specification exists before implementation planning (when SDD is enabled for the run).

**AC-002** Planning consumes the approved specification as authoritative input.

**AC-003** Explicit file constraints are represented structurally (`allowedFiles` / `forbiddenFiles` / constraint fields), not only as prompt text.

**AC-004** Out-of-scope plan files are deterministically rejected before LLM review can approve them.

**AC-005** Out-of-scope proposals are deterministically rejected before persistence / file-change approval; violating batches are not partially persisted as actionable approvals.

**AC-006** Plan revisions preserve approved specification constraints and retained codebase evidence.

**AC-007** Requirements can be traced from specification through plan, implementation tasks, proposed file changes, acceptance criteria, and verification.

**AC-008** Existing human approval / apply / resume / rollback behavior (and operator recovery safeguards) remains intact; SDD does not auto-apply or auto-resume.

**AC-009** Ambiguous requirements or file scope are not silently invented; ambiguities are surfaced for clarification or explicit assumption acceptance.

**AC-010** OverviewController-style failure scenarios already exercised today (deterministic allowlist extraction, contradictory analysis vs inventory, overscoped plans proposing module/service/unrelated controllers, proposal allowlist rejection) MUST remain regression-covered and MUST become SDD workflow regression tests when SDD ships. ProductController appears today only in generic proposal/test fixtures; the historical analyze-only task that could lead to invented implementation work is **not** covered by a dedicated regression test today and MUST become a future SDD/future-workflow regression requirement (see §16.1).

Additional criteria:

**AC-011** Verified retrieved file inventory remains distinguishable from LLM analysis; model claims cannot replace inventory as authority for retrieved file existence.

**AC-012** Specification approval and file-change approval are separate human actions with distinct meanings (§3.3).

**AC-013** Absolute paths, traversal paths, and unresolved ambiguous references never silently become an expanded or filtered allowlist.

---

## 16. Current foundations vs. this specification

### 16.1 Already present in the codebase (informative)

These are **not** full SDD; they are reusable foundations. Audit conclusions preserved:

- **SDD is not implemented yet** as a product workflow (see §16.2).
- Agent plan-run graph with analysis → planning → review → breakdown → propose → human wait → post-approval → finalize (`apps/ai-engine/src/agents/graph.ts`).
- **7.1.3F deterministic allowlist enforcement exists** (`task-constraints.ts` → `allowedFilePaths`; rule/regex extraction of explicit modify-only scope—§5.1.1).
- **Retrieved file inventory exists** (`retrievedFileInventory` + grounded analysis composition separating inventory from model prose).
- **Deterministic review validation exists** (rejection for out-of-scope `filesLikelyToChange`).
- **Deterministic proposal validation exists** (proposal-stage allowlist checks before Nest persistence).
- **Existing HITL lifecycle remains** (propose / approve / apply / rollback / resume; proposal persistence lifecycle).
- **Operator recovery exists** (cancel stuck/incomplete batches; expire pending approvals; no silent disk rewrite).
- Regression coverage around OverviewController-only tasks (deterministic allowlist extraction, inventory contradiction, overscoped plan/proposal gates).
- **ProductController regression coverage (current vs missing):** ProductController is currently used in **generic proposal/test fixtures**. The specific historical scenario where an **analyze-only** task could lead to **invented implementation work** is **not** currently covered by a dedicated regression test. That scenario SHOULD become a future regression requirement for the SDD / future workflow (AC-010).

### 16.2 Not implemented yet (this feature)

- Generated structured feature specification artifact with the sections in §4.
- Human **specification** approval interrupt/UI/API distinct from file-change approval.
- Planning gated on approved specification.
- First-class `forbiddenFiles` denylist on an approved specification object (**future SDD capability**; today: allowlist-centric 7.1.3F only—no structured forbidden-file graph state field).
- Formal requirement ID traceability through tasks/proposals/verification.
- Dedicated Verification stage tied to `AC-###` after resume.
- Product-level “SDD enabled” run mode as described in `docs/PRD.md` planned capabilities.

---

## 17. Assumptions

1. SDD will extend the existing agent plan-run rather than introduce a parallel orchestration stack (no Redis/BullMQ requirement).
2. Early SDD may reuse LangGraph state channels and Nest activity steps; durable storage of approved specifications may later need API/Prisma models—**not decided here**.
3. Deterministic path rules will stay aligned with existing `normalizeConstraintFilePath` / workspace path-safety semantics unless a follow-on plan explicitly changes them.
4. CREATE/MODIFY remain the only proposable/applyable change types for SDD v1.
5. Humans remain in the loop for both specification and file-change approvals; full autonomy is out of scope.
6. Indexed semantic search remains the primary evidence source for analysis; SDD does not require a new indexing subsystem.

---

## 18. Open questions

1. **Persistence:** Where is an approved specification stored durably (LangGraph checkpoint only vs Nest/Prisma business tables)?
2. **UI:** How does the web Agent Tasks UI present specification review vs file-change diffs without a broader redesign?
3. **Interrupt model:** Is specification approval a second LangGraph `interrupt`, a Nest-only gate before invoking planning, or another pattern—while still preserving durable resume semantics?
4. **Enablement:** Is SDD always-on for new agent runs, opt-in per task, or phased behind a flag?
5. **Forbidden files syntax:** Exact path vs glob vs directory prefix for `forbiddenFiles`?
6. **Traceability strictness:** Are missing requirement links on proposals hard failures or warnings in v1?
7. **Clarification UX:** Blocking wait for user clarification vs approve-with-assumptions when `ambiguitiesRequiringClarification` is non-empty?
8. **Verification:** What constitutes machine-checkable verification after resume vs human checklist only?
9. **Spec format:** JSON schema in `@devpilot/shared-types` vs Markdown document with enforced sections vs both?
10. **Relationship to free-form tasks:** Behavior when the user wants today’s non-SDD plan-run without specification approval during rollout?

---

## 19. Security and safety notes

- Continue treating retrieved codebase content as untrusted prompt context.
- Do not weaken path containment under `rootPath`, stale-content checks on apply/rollback, or fail-closed provider configuration.
- Operator recovery remains shared-secret gated; SDD must not expose recovery tokens in default browser UX.
- Do not commit secrets; credentials stay in local env configuration.

---

## 20. References

- `docs/PRD.md` — product vision; SDD listed as planned / not implemented
- `.devpilot/constitution.md` — ownership, HITL, path safety, checkpointing
- `AGENTS.md` — agent operating rules; docs-only SDD task class
- `apps/ai-engine/src/agents/graph.ts` — current plan-run topology
- `apps/ai-engine/src/agents/task-constraints.ts` — deterministic constraint foundations
- `apps/ai-engine/src/agents/state.ts` — `retrievedFileInventory`, `allowedFilePaths`
- `apps/ai-engine/src/agents/nodes.ts` — analysis / planning / review gates
- `apps/ai-engine/src/agents/propose-file-change.ts` — proposal allowlist gates
- `packages/shared-types/src/agent-run.ts` — current plan/task/proposal contracts
- Regression fixtures: OverviewController scenarios and generic ProductController proposal/test fixtures in `task-constraints.test.ts`, `graph.test.ts`, `propose-file-change.test.ts` (analyze-only → invented-work ProductController regression: not yet dedicated; see §16.1 / AC-010)
