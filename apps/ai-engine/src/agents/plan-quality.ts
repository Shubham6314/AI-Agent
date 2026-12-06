/**
 * Deterministic implementation-plan quality validation.
 * Complements path-allowlist enforcement — not LLM-based and not OverviewController-specific.
 */

import type { AgentCodeChunkRef, AgentImplementationPlan } from '@devpilot/shared-types';
import {
  isPathWithinAllowlist,
  pathComparisonKey,
  tryNormalizeConstraintFilePath,
  validatePathsAgainstAllowlist,
} from './task-constraints';

export type TaskExecutionIntent = 'ANALYZE_ONLY' | 'IMPLEMENTATION_ALLOWED';

export type PlanQualityKind = 'implementation' | 'analysis_only' | 'honest_blocker';

export type PlanQualityValidation =
  | { ok: true; kind: PlanQualityKind }
  | {
      ok: false;
      reason:
        | 'unresolved_restriction'
        | 'empty_steps'
        | 'incomplete_steps'
        | 'missing_target_files'
        | 'allowlist_violation'
        | 'unsupported_impossibility'
        | 'false_already_complete';
      feedback: string;
      blockingIssues: string[];
    };

/** Nest/HTTP route change requested by the user task (generic; not product-specific). */
export type RequestedRouteChange = {
  method: 'Get' | 'Post' | 'Put' | 'Patch' | 'Delete';
  path: string;
};

const IMPLEMENTATION_CUES =
  /\b(implement|implementation|add(?:\s+a|\s+an|\s+the)?\s+(?:new\s+)?(?:endpoint|route|handler|method|api|controller|service|dto|model|migration)|create\s+(?:a\s+)?(?:new\s+)?(?:file|endpoint|service|module|controller)|propose\s+file|modify\s+(?:the\s+)?(?:code|file)|change\s+the\s+code|write\s+code)\b/i;

const ANALYZE_ONLY_CUES =
  /\b(analysis\s+only|analyze\s+only|read[\s-]?only(?:\s+analysis)?|explanation\s+only|explain\s+only|describe\s+only|review\s+only)\b/i;

const PROHIBIT_IMPLEMENT_CUES =
  /\b(do\s+not\s+(?:modify|change|edit|update|implement|create|propose)(?:\s+any|\s+code|\s+files?|\s+the\s+codebase)?|no\s+(?:code\s+)?changes|without\s+(?:modifying|changing|editing)\s+(?:anything|code|files?)|do\s+not\s+make\s+(?:any\s+)?(?:code\s+)?changes)\b/i;

const IMPOSSIBILITY_CLAIM =
  /\b(impossible|cannot\s+be\s+(?:completed|implemented|done|achieved)|can\s+not\s+be\s+(?:completed|implemented|done)|not\s+(?:possible|feasible|achievable)|unable\s+to\s+(?:implement|complete|add|modify)|cannot\s+(?:implement|complete|add|satisfy)|implementation\s+cannot)\b/i;

const OUT_OF_SCOPE_DEPENDENCY =
  /\b(prisma|schema\.prisma|migration|database\s+model|dto|service\s+layer|new\s+module|package\.json|configuration\s+files?|unrelated\s+controllers?)\b/i;

const MEANINGLESS_STEP = /^(?:n\/?a|none|nil|null|-|—|impossible|cannot(?:\s+be)?(?:\s+done)?)\.?$/i;

const NO_CHANGE_CLAIM =
  /\b(no\s+changes?\s+(?:are\s+)?(?:required|needed|necessary)|already\s+(?:contains|includes|has|meets)|nothing\s+to\s+(?:change|modify|do)|does\s+not\s+require\s+any\s+(?:code\s+)?(?:modifications?|changes?)|file\s+already\s+meets|no\s+steps?\s+(?:are\s+)?required)\b/i;

const INCOMPLETE_STEP =
  /(?:add(?:ing)?\s+the\s+following\s+code|paste\s+the\s+(?:following\s+)?(?:code|snippet)|insert\s+the\s+following)\s*:?\s*$/i;

const HTTP_METHOD_WORD: Record<string, RequestedRouteChange['method']> = {
  get: 'Get',
  post: 'Post',
  put: 'Put',
  patch: 'Patch',
  delete: 'Delete',
};

/**
 * Deterministic whole-task execution intent.
 * Ambiguous / mixed instructions stay IMPLEMENTATION_ALLOWED.
 */
export function extractTaskExecutionIntent(
  userTask: string | null | undefined,
): TaskExecutionIntent {
  const text = (userTask ?? '').trim();
  if (!text) return 'IMPLEMENTATION_ALLOWED';

  if (IMPLEMENTATION_CUES.test(text)) {
    return 'IMPLEMENTATION_ALLOWED';
  }

  const analyze = ANALYZE_ONLY_CUES.test(text);
  const prohibit = PROHIBIT_IMPLEMENT_CUES.test(text);
  if (analyze && prohibit) {
    return 'ANALYZE_ONLY';
  }

  return 'IMPLEMENTATION_ALLOWED';
}

function combinedPlanText(plan: AgentImplementationPlan): string {
  return [plan.summary, ...plan.steps, ...plan.risks, ...plan.dependencies].join('\n');
}

function claimsImpossibility(plan: AgentImplementationPlan): boolean {
  return IMPOSSIBILITY_CLAIM.test(combinedPlanText(plan));
}

function meaningfulSteps(steps: readonly string[]): string[] {
  return steps
    .map((step) => step.trim())
    .filter((step) => step.length > 0 && !MEANINGLESS_STEP.test(step));
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function lastPathSegment(pathValue: string): string {
  const cleaned = pathValue.replace(/^[/\s`]+|[/\s`]+$/g, '');
  const parts = cleaned.split('/').filter(Boolean);
  return parts[parts.length - 1] ?? cleaned;
}

/**
 * Extract concrete HTTP route additions from the user task when present.
 * Supports `@Get('ping')`, `GET /overview/ping`, and `` `/overview/ping` `` styles.
 */
export function extractRequestedRouteChanges(
  userTask: string | null | undefined,
): RequestedRouteChange[] {
  const text = userTask ?? '';
  const out: RequestedRouteChange[] = [];
  const seen = new Set<string>();

  const push = (method: RequestedRouteChange['method'], rawPath: string): void => {
    const path = lastPathSegment(rawPath);
    if (!path || !/^[\w-]+$/.test(path)) return;
    const key = `${method}:${path.toLowerCase()}`;
    if (seen.has(key)) return;
    seen.add(key);
    out.push({ method, path });
  };

  for (const match of text.matchAll(
    /@(Get|Post|Put|Patch|Delete)\(\s*['"`]([^'"`]+)['"`]\s*\)/gi,
  )) {
    const methodWord = match[1]!;
    const mapped = HTTP_METHOD_WORD[methodWord.toLowerCase()];
    if (mapped) push(mapped, match[2]!);
  }

  for (const match of text.matchAll(
    /\b(GET|POST|PUT|PATCH|DELETE)\s+`?\/?([\w\-]+(?:\/[\w\-]+)*)`?/gi,
  )) {
    const mapped = HTTP_METHOD_WORD[match[1]!.toLowerCase()];
    if (mapped) push(mapped, match[2]!);
  }

  for (const match of text.matchAll(
    /\b(?:endpoint|route|path)\s+`?\/?([\w\-]+(?:\/[\w\-]+)*)`?/gi,
  )) {
    push('Get', match[1]!);
  }

  // Bare `/overview/ping` (or `/ping`) often appears without a leading GET verb.
  for (const match of text.matchAll(/`(\/[\w\-]+(?:\/[\w\-]+)*)`/g)) {
    push('Get', match[1]!);
  }

  return out;
}

export function excerptContainsRouteChange(
  excerpt: string,
  route: RequestedRouteChange,
): boolean {
  const path = escapeRegExp(route.path);
  const method = escapeRegExp(route.method);
  const decorator = new RegExp(
    `@${method}\\(\\s*['"\`]${path}['"\`]\\s*\\)`,
    'i',
  );
  return decorator.test(excerpt);
}

export function requestedRoutesMissingFromExcerpts(
  routes: readonly RequestedRouteChange[],
  chunks: ReadonlyArray<Pick<AgentCodeChunkRef, 'filePath' | 'excerpt'>>,
  candidatePaths: readonly string[],
): RequestedRouteChange[] {
  if (routes.length === 0) return [];
  const excerpt = excerptsForPaths(chunks, candidatePaths);
  if (!excerpt.trim()) {
    // Without excerpts we cannot prove absence; do not force a missing-route gate.
    return [];
  }
  return routes.filter((route) => !excerptContainsRouteChange(excerpt, route));
}

export function claimsNoImplementationChange(plan: AgentImplementationPlan): boolean {
  return NO_CHANGE_CLAIM.test(combinedPlanText(plan));
}

function isIncompleteStep(step: string): boolean {
  const trimmed = step.trim();
  if (INCOMPLETE_STEP.test(trimmed)) return true;
  // Trailing colon with no following detail (e.g. "Add the following code to file:")
  if (/:\s*$/.test(trimmed) && !/@[A-Za-z]+\(/.test(trimmed) && !/\breturn\b/i.test(trimmed)) {
    return true;
  }
  return false;
}

/**
 * True when steps name the requested route/decorator (or, if no routes extracted,
 * at least one concrete Nest/handler implementation action).
 */
export function planStepsAddressRequestedChange(
  userTask: string,
  steps: readonly string[],
): boolean {
  const blob = steps.join('\n');
  const routes = extractRequestedRouteChanges(userTask);
  if (routes.length === 0) {
    // Without an extractable route, only reject clearly incomplete placeholders.
    // Generic tasks may use short steps ("Update service") — do not over-constrain them.
    return steps.some((step) => !isIncompleteStep(step));
  }

  return routes.some((route) => {
    const pathHit = new RegExp(`\\b${escapeRegExp(route.path)}\\b`, 'i').test(blob);
    if (!pathHit) return false;
    const decoratorHit = new RegExp(`@${escapeRegExp(route.method)}\\b`, 'i').test(blob);
    const methodWordHit = new RegExp(`\\b${escapeRegExp(route.method)}\\b`, 'i').test(blob);
    const actionHit = /\b(add|create|implement|insert|modify|update)\b/i.test(blob);
    const roleHit = /\b(endpoint|handler|route|method)\b/i.test(blob);
    // Path + (decorator | HTTP verb | implementation action | role noun).
    return decoratorHit || methodWordHit || actionHit || roleHit;
  });
}

function normalizeExistingPaths(paths: readonly string[]): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const item of paths) {
    const normalized = tryNormalizeConstraintFilePath(item);
    if (!normalized.ok) continue;
    const key = pathComparisonKey(normalized.path);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(normalized.path);
  }
  return out;
}

function excerptsForPaths(
  chunks: ReadonlyArray<Pick<AgentCodeChunkRef, 'filePath' | 'excerpt'>>,
  paths: readonly string[],
): string {
  if (paths.length === 0) {
    return chunks.map((chunk) => chunk.excerpt).join('\n');
  }
  return chunks
    .filter((chunk) => {
      const normalized = tryNormalizeConstraintFilePath(chunk.filePath);
      if (!normalized.ok) return false;
      return paths.some((path) => {
        try {
          return pathComparisonKey(path) === pathComparisonKey(normalized.path);
        } catch {
          return false;
        }
      });
    })
    .map((chunk) => chunk.excerpt)
    .join('\n');
}

/**
 * Evidence that an allowlisted / inventory target file looks like an editable Nest-style
 * source unit (generic — not tied to a specific controller name).
 */
function sourceEvidenceSupportsLocalChange(
  chunks: ReadonlyArray<Pick<AgentCodeChunkRef, 'filePath' | 'excerpt'>>,
  candidatePaths: readonly string[],
): boolean {
  const excerpt = excerptsForPaths(chunks, candidatePaths);
  if (!excerpt.trim()) return false;

  const hasClassOrExport = /\b(export\s+class|@Controller|@Injectable|@Module|function\s+\w+|const\s+\w+\s*=)/.test(
    excerpt,
  );
  const hasNestHttpSurface =
    /@Controller\b/.test(excerpt) &&
    (/\bGet\b/.test(excerpt) ||
      /@Get\b/.test(excerpt) ||
      /@Post\b/.test(excerpt) ||
      /@Put\b/.test(excerpt) ||
      /@Patch\b/.test(excerpt) ||
      /@Delete\b/.test(excerpt) ||
      /from\s+['"]@nestjs\/common['"]/.test(excerpt));

  // Controllers with Nest HTTP imports/decorators are strong evidence a local
  // endpoint/handler change is possible inside that file.
  if (hasNestHttpSurface) return true;

  // Non-controller targets: presence of an editable unit is weaker but usable
  // when the plan claims total impossibility without naming an out-of-scope dependency.
  return hasClassOrExport && candidatePaths.length > 0;
}

function citesConcreteOutOfScopeBlocker(
  plan: AgentImplementationPlan,
  allowedFilePaths: string[] | null | undefined,
): boolean {
  const text = combinedPlanText(plan);
  if (!OUT_OF_SCOPE_DEPENDENCY.test(text)) return false;

  // When an allowlist exists, needing work outside it is a concrete blocker.
  if (allowedFilePaths && allowedFilePaths.length > 0) {
    return true;
  }

  // Without an allowlist, still require a concrete dependency mention plus
  // explicit impossibility — used for honest technical blockers.
  return claimsImpossibility(plan);
}

function candidateTargetPaths(options: {
  plan: AgentImplementationPlan;
  allowedFilePaths: string[] | null | undefined;
  retrievedFileInventory: readonly string[];
}): string[] {
  if (options.allowedFilePaths?.length) {
    return [...options.allowedFilePaths];
  }
  const fromPlan = normalizeExistingPaths(options.plan.filesLikelyToChange);
  if (fromPlan.length > 0) return fromPlan;
  return normalizeExistingPaths(options.retrievedFileInventory);
}

/**
 * Validate plan quality for implementation-oriented tasks.
 * Analysis-only tasks are not forced to produce implementation steps.
 */
export function validateImplementationPlanQuality(options: {
  userTask: string;
  plan: AgentImplementationPlan;
  retrievedFileInventory?: readonly string[];
  relevantCodeChunks?: ReadonlyArray<Pick<AgentCodeChunkRef, 'filePath' | 'excerpt'>>;
  allowedFilePaths?: string[] | null;
  hasExplicitFileAllowlist?: boolean;
  hasUnresolvedExplicitRestriction?: boolean;
  executionIntent?: TaskExecutionIntent;
}): PlanQualityValidation {
  const intent = options.executionIntent ?? extractTaskExecutionIntent(options.userTask);
  const inventory = options.retrievedFileInventory ?? [];
  const chunks = options.relevantCodeChunks ?? [];
  const allowed = options.allowedFilePaths ?? null;

  if (intent === 'ANALYZE_ONLY') {
    return { ok: true, kind: 'analysis_only' };
  }

  if (options.hasUnresolvedExplicitRestriction) {
    return {
      ok: false,
      reason: 'unresolved_restriction',
      feedback:
        'Explicit file restriction was stated but could not be parsed into a safe allowlist. ' +
        'Planning must not treat the task as unrestricted. Restate permitted workspace-relative ' +
        'path(s) unambiguously (quoted relative paths, no absolute paths, no ..).',
      blockingIssues: [
        'Unresolved explicit file restriction — task must not proceed as unrestricted',
      ],
    };
  }

  const allowlistCheck = validatePathsAgainstAllowlist(options.plan.filesLikelyToChange, allowed);
  if (!allowlistCheck.ok) {
    const forbidden = allowlistCheck.violations.map((item) => item.path).join(', ');
    return {
      ok: false,
      reason: 'allowlist_violation',
      feedback:
        `Implementation plan includes out-of-allowlist path(s) [${forbidden}]. ` +
        `Revise filesLikelyToChange to stay within [${allowlistCheck.allowedFilePaths.join(', ')}].`,
      blockingIssues: allowlistCheck.violations.map((item) => item.message),
    };
  }

  const impossibility = claimsImpossibility(options.plan);
  const honestBlocker = impossibility && citesConcreteOutOfScopeBlocker(options.plan, allowed);
  const targets = candidateTargetPaths({
    plan: options.plan,
    allowedFilePaths: allowed,
    retrievedFileInventory: inventory,
  });
  const targetsInInventory = targets.filter((path) =>
    inventory.some((item) => {
      const normalized = tryNormalizeConstraintFilePath(item);
      if (!normalized.ok) return false;
      try {
        return pathComparisonKey(normalized.path) === pathComparisonKey(path);
      } catch {
        return false;
      }
    }),
  );
  const evidenceSupportsChange = sourceEvidenceSupportsLocalChange(chunks, targetsInInventory);

  if (honestBlocker) {
    // Preserve honest blockers: do not invent implementation steps or unauthorized files.
    return { ok: true, kind: 'honest_blocker' };
  }

  if (impossibility && evidenceSupportsChange) {
    return {
      ok: false,
      reason: 'unsupported_impossibility',
      feedback:
        'Plan claims implementation is impossible, but retrieved inventory and source excerpts ' +
        'provide evidence that the required change can be made in the permitted/target file(s). ' +
        'LLM impossibility statements are not authoritative. Provide concrete implementation steps ' +
        `and target file(s) (e.g. ${targetsInInventory[0] ?? targets[0] ?? 'the allowlisted path'}). ` +
        'If a genuine blocker exists, name the specific missing dependency or out-of-scope file ' +
        'with evidence — do not use a generic impossibility summary.',
      blockingIssues: [
        'Unsupported impossibility claim — source evidence contradicts a hard blocker',
        'Implementation plan must include concrete, verifiable steps or a concrete blocker',
      ],
    };
  }

  if (impossibility && !honestBlocker) {
    return {
      ok: false,
      reason: 'unsupported_impossibility',
      feedback:
        'Impossibility-only plan lacks a concrete, verifiable blocker. ' +
        'Name the specific missing capability, file, or dependency that prevents implementation, ' +
        'or produce actionable implementation steps and target files.',
      blockingIssues: [
        'Impossibility claim without concrete verifiable blocker',
      ],
    };
  }

  const steps = meaningfulSteps(options.plan.steps);
  if (steps.length === 0) {
    return {
      ok: false,
      reason: 'empty_steps',
      feedback:
        'Implementation-oriented plan has empty or non-actionable steps[]. ' +
        'Planning must provide concrete implementation actions describing what to change. ' +
        'Do not submit an empty plan.',
      blockingIssues: ['steps[] is empty or contains no meaningful implementation actions'],
    };
  }

  const files = normalizeExistingPaths(options.plan.filesLikelyToChange);
  if (files.length === 0) {
    return {
      ok: false,
      reason: 'missing_target_files',
      feedback:
        'Implementation-oriented plan has no valid filesLikelyToChange entries. ' +
        'List the workspace-relative file(s) that must change' +
        (allowed?.length ? ` within the allowlist [${allowed.join(', ')}]` : '') +
        '.',
      blockingIssues: ['filesLikelyToChange[] is empty for an implementation-oriented task'],
    };
  }

  if (allowed?.length) {
    const outside = files.filter((file) => !isPathWithinAllowlist(file, allowed));
    if (outside.length > 0) {
      return {
        ok: false,
        reason: 'allowlist_violation',
        feedback:
          `filesLikelyToChange includes out-of-allowlist path(s) [${outside.join(', ')}]. ` +
          `Permitted scope: [${allowed.join(', ')}].`,
        blockingIssues: outside.map(
          (path) => `Path "${path}" is outside the explicit allowlist`,
        ),
      };
    }
  }

  const requestedRoutes = extractRequestedRouteChanges(options.userTask);
  const missingRoutes = requestedRoutesMissingFromExcerpts(
    requestedRoutes,
    chunks,
    targetsInInventory.length > 0 ? targetsInInventory : files,
  );

  if (missingRoutes.length > 0 && claimsNoImplementationChange(options.plan)) {
    const example = missingRoutes
      .map((route) => `@${route.method}('${route.path}')`)
      .join(', ');
    return {
      ok: false,
      reason: 'false_already_complete',
      feedback:
        `Plan claims no code changes are required, but retrieved excerpts do not contain the ` +
        `requested handler(s) (${example}). Treat "already exists" claims as non-authoritative. ` +
        `Provide concrete steps that add the missing handler(s) in the allowlisted/target file(s).`,
      blockingIssues: [
        'False already-complete claim — requested route change is missing from source excerpts',
      ],
    };
  }

  const incompleteOnly =
    steps.length > 0 && steps.every((step) => isIncompleteStep(step));
  if (incompleteOnly || !planStepsAddressRequestedChange(options.userTask, steps)) {
    const hint =
      missingRoutes[0] != null
        ? `Name the concrete change (e.g. add @${missingRoutes[0].method}('${missingRoutes[0].path}') returning the required payload).`
        : 'Name the concrete decorator/method/return behavior to implement; do not stop at "add the following code:".';
    return {
      ok: false,
      reason: 'incomplete_steps',
      feedback:
        'Implementation steps are incomplete or do not specify the requested code change. ' + hint,
      blockingIssues: [
        'steps[] must describe the concrete handler/method change required by the task',
      ],
    };
  }

  return { ok: true, kind: 'implementation' };
}

/**
 * Build concrete steps from extractable HTTP routes in the user task.
 * Returns null when no route can be extracted.
 */
export function buildSynthesizedRouteSteps(userTask: string): string[] | null {
  const routes = extractRequestedRouteChanges(userTask);
  if (routes.length === 0) return null;
  return routes.map(
    (route) =>
      `Add @${route.method}('${route.path}') handler returning the response required by the task`,
  );
}

/**
 * When the planner returns empty steps[] for a single-file allowlisted route task,
 * synthesize concrete steps (and the allowlisted target file when missing) so review
 * does not burn a revision on an otherwise clear task.
 *
 * Does not synthesize over impossibility claims or allowlist violations.
 */
export function fillEmptyPlanStepsForScopedRouteTask(options: {
  userTask: string;
  plan: AgentImplementationPlan;
  allowedFilePaths?: string[] | null;
  hasExplicitFileAllowlist?: boolean;
}): {
  plan: AgentImplementationPlan;
  synthesizedSteps: boolean;
  synthesizedFiles: boolean;
} {
  const unchanged = {
    plan: options.plan,
    synthesizedSteps: false,
    synthesizedFiles: false,
  };

  if (!options.hasExplicitFileAllowlist) return unchanged;
  const allowed = options.allowedFilePaths ?? [];
  if (allowed.length !== 1) return unchanged;
  if (extractTaskExecutionIntent(options.userTask) !== 'IMPLEMENTATION_ALLOWED') {
    return unchanged;
  }
  // Preserve honest / unsupported impossibility handling — do not invent steps over it.
  if (claimsImpossibility(options.plan)) return unchanged;

  const synthesized = buildSynthesizedRouteSteps(options.userTask);
  if (!synthesized) return unchanged;

  const existingSteps = meaningfulSteps(options.plan.steps);
  if (existingSteps.length > 0) return unchanged;

  let files = normalizeExistingPaths(options.plan.filesLikelyToChange);
  let synthesizedFiles = false;
  if (files.length === 0) {
    files = [allowed[0]!];
    synthesizedFiles = true;
  } else {
    const allowlistCheck = validatePathsAgainstAllowlist(files, allowed);
    if (!allowlistCheck.ok) return unchanged;
    // Prefer the single allowlisted path when the model listed it correctly.
    files = files.filter((file) => isPathWithinAllowlist(file, allowed));
    if (files.length === 0) return unchanged;
  }

  const primary = extractRequestedRouteChanges(options.userTask)[0]!;
  const summaryNeedsReplace =
    !options.plan.summary.trim() ||
    options.plan.summary === 'No summary provided' ||
    claimsNoImplementationChange(options.plan);

  return {
    plan: {
      ...options.plan,
      summary: summaryNeedsReplace
        ? `Add @${primary.method}('${primary.path}') on ${files[0]}`
        : options.plan.summary,
      steps: synthesized,
      filesLikelyToChange: files,
      risks: options.plan.risks.some((item) => /synthesized from task route/i.test(item))
        ? options.plan.risks
        : [...options.plan.risks, 'steps synthesized from task route + allowlist'],
    },
    synthesizedSteps: true,
    synthesizedFiles,
  };
}

/**
 * When deterministic gates already prove a scoped single-file implementation plan is
 * complete enough, skip LLM review approval (avoids flaky rejections of valid plans).
 */
export function shouldDeterministicallyApproveImplementationPlan(options: {
  userTask: string;
  plan: AgentImplementationPlan;
  retrievedFileInventory?: readonly string[];
  relevantCodeChunks?: ReadonlyArray<Pick<AgentCodeChunkRef, 'filePath' | 'excerpt'>>;
  allowedFilePaths?: string[] | null;
  hasExplicitFileAllowlist?: boolean;
}): boolean {
  if (!options.hasExplicitFileAllowlist) return false;
  const allowed = options.allowedFilePaths ?? [];
  if (allowed.length !== 1) return false;

  const routes = extractRequestedRouteChanges(options.userTask);
  if (routes.length === 0) return false;

  const quality = validateImplementationPlanQuality({
    ...options,
    executionIntent: 'IMPLEMENTATION_ALLOWED',
  });
  if (!quality.ok || quality.kind !== 'implementation') return false;

  const files = normalizeExistingPaths(options.plan.filesLikelyToChange);
  if (files.length !== 1) return false;
  if (!isPathWithinAllowlist(files[0]!, allowed)) return false;

  const inventory = options.retrievedFileInventory ?? [];
  const chunks = options.relevantCodeChunks ?? [];
  const evidence = sourceEvidenceSupportsLocalChange(chunks, files);
  if (!evidence) return false;

  // Prefer approving when the route is still missing (real work to do).
  const missing = requestedRoutesMissingFromExcerpts(routes, chunks, files);
  if (missing.length === 0 && inventory.length > 0) {
    // Excerpts already contain the handler — not a deterministic auto-approve case.
    return false;
  }

  return planStepsAddressRequestedChange(
    options.userTask,
    meaningfulSteps(options.plan.steps),
  );
}

export function formatPlanQualityFeedback(
  validation: Extract<PlanQualityValidation, { ok: false }>,
): string {
  return validation.feedback;
}
