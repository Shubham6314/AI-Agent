import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  buildSynthesizedRouteSteps,
  extractRequestedRouteChanges,
  extractTaskExecutionIntent,
  fillEmptyPlanStepsForScopedRouteTask,
  planStepsAddressRequestedChange,
  shouldDeterministicallyApproveImplementationPlan,
  validateImplementationPlanQuality,
} from './plan-quality';

const controllerChunk = {
  filePath: 'src/overview/overview.controller.ts',
  excerpt:
    "import { Controller, Get } from '@nestjs/common';\n@Controller('overview')\nexport class OverviewController {\n  @Get()\n  getSummary() { return {}; }\n}",
};

const emptyPlan = {
  summary: 'Implementation cannot be completed within the permitted file.',
  steps: [] as string[],
  filesLikelyToChange: [] as string[],
  dependencies: [] as string[],
  risks: [] as string[],
};

describe('extractTaskExecutionIntent', () => {
  it('defaults to IMPLEMENTATION_ALLOWED', () => {
    assert.equal(
      extractTaskExecutionIntent('Add a GET /overview/ping endpoint'),
      'IMPLEMENTATION_ALLOWED',
    );
  });

  it('detects explicit analyze-only + no-modify conjunction', () => {
    assert.equal(
      extractTaskExecutionIntent(
        'Analysis only: explain ProductController. Do not modify any files.',
      ),
      'ANALYZE_ONLY',
    );
  });

  it('keeps mixed analyze+implement instructions as IMPLEMENTATION_ALLOWED', () => {
    assert.equal(
      extractTaskExecutionIntent(
        'Analyze the controller, then implement a ping endpoint. Do not modify services.',
      ),
      'IMPLEMENTATION_ALLOWED',
    );
  });
});

describe('validateImplementationPlanQuality', () => {
  it('rejects empty steps for implementation-oriented tasks', () => {
    const result = validateImplementationPlanQuality({
      userTask: 'Add a GET /overview/ping endpoint',
      plan: {
        summary: 'Add ping',
        steps: [],
        filesLikelyToChange: ['src/overview/overview.controller.ts'],
        dependencies: [],
        risks: [],
      },
      retrievedFileInventory: ['src/overview/overview.controller.ts'],
      relevantCodeChunks: [controllerChunk],
      allowedFilePaths: ['src/overview/overview.controller.ts'],
      hasExplicitFileAllowlist: true,
    });

    assert.equal(result.ok, false);
    if (result.ok) return;
    assert.equal(result.reason, 'empty_steps');
    assert.match(result.feedback, /empty or non-actionable steps/i);
  });

  it('rejects empty target files for implementation-oriented tasks', () => {
    const result = validateImplementationPlanQuality({
      userTask: 'Add a GET /overview/ping endpoint',
      plan: {
        summary: 'Add ping handler',
        steps: ['Add @Get("ping") returning { status: "ok" }'],
        filesLikelyToChange: [],
        dependencies: [],
        risks: [],
      },
      retrievedFileInventory: ['src/overview/overview.controller.ts'],
      relevantCodeChunks: [controllerChunk],
      allowedFilePaths: ['src/overview/overview.controller.ts'],
      hasExplicitFileAllowlist: true,
    });

    assert.equal(result.ok, false);
    if (result.ok) return;
    assert.equal(result.reason, 'missing_target_files');
  });

  it('rejects unsupported impossibility when source evidence is available', () => {
    const result = validateImplementationPlanQuality({
      userTask:
        'Add GET /overview/ping returning { status: "ok" }. Modify only overview.controller.ts.',
      plan: emptyPlan,
      retrievedFileInventory: [
        'src/overview/overview.controller.ts',
        'src/overview/overview.module.ts',
      ],
      relevantCodeChunks: [controllerChunk],
      allowedFilePaths: ['src/overview/overview.controller.ts'],
      hasExplicitFileAllowlist: true,
    });

    assert.equal(result.ok, false);
    if (result.ok) return;
    assert.equal(result.reason, 'unsupported_impossibility');
    assert.match(result.feedback, /source excerpts/i);
    assert.match(result.feedback, /not authoritative/i);
  });

  it('preserves a genuine out-of-scope technical blocker', () => {
    const result = validateImplementationPlanQuality({
      userTask:
        'Add a Prisma User model and expose it from OverviewController. ' +
        'Modify only `src/overview/overview.controller.ts`.',
      plan: {
        summary:
          'Impossible within allowlist: Prisma schema/migration changes are required ' +
          'and those files are outside the permitted controller file.',
        steps: [],
        filesLikelyToChange: [],
        dependencies: ['prisma/schema.prisma'],
        risks: ['Requires database model and migration outside allowlist'],
      },
      retrievedFileInventory: ['src/overview/overview.controller.ts'],
      relevantCodeChunks: [controllerChunk],
      allowedFilePaths: ['src/overview/overview.controller.ts'],
      hasExplicitFileAllowlist: true,
    });

    assert.equal(result.ok, true);
    if (!result.ok) return;
    assert.equal(result.kind, 'honest_blocker');
  });

  it('allows analysis-only tasks without implementation steps', () => {
    const result = validateImplementationPlanQuality({
      userTask: 'Analysis only: explain the OverviewController. Do not modify any files.',
      plan: {
        summary: 'OverviewController exposes getSummary via OverviewService.',
        steps: [],
        filesLikelyToChange: [],
        dependencies: [],
        risks: [],
      },
      retrievedFileInventory: ['src/overview/overview.controller.ts'],
      relevantCodeChunks: [controllerChunk],
    });

    assert.equal(result.ok, true);
    if (!result.ok) return;
    assert.equal(result.kind, 'analysis_only');
  });

  it('accepts a feasible single-controller implementation plan', () => {
    const result = validateImplementationPlanQuality({
      userTask: 'Add GET /overview/ping on OverviewController only',
      plan: {
        summary: 'Add ping endpoint on OverviewController',
        steps: ['Add @Get("ping") method returning { status: "ok" }'],
        filesLikelyToChange: ['src/overview/overview.controller.ts'],
        dependencies: [],
        risks: ['Scoped to one file'],
      },
      retrievedFileInventory: ['src/overview/overview.controller.ts'],
      relevantCodeChunks: [controllerChunk],
      allowedFilePaths: ['src/overview/overview.controller.ts'],
      hasExplicitFileAllowlist: true,
    });

    assert.equal(result.ok, true);
    if (!result.ok) return;
    assert.equal(result.kind, 'implementation');
  });

  it('rejects unresolved explicit restrictions instead of treating them as open', () => {
    const result = validateImplementationPlanQuality({
      userTask: 'Modify ONLY this file: (see attachment)',
      plan: {
        summary: 'Touch whatever',
        steps: ['edit something'],
        filesLikelyToChange: ['src/overview/overview.controller.ts'],
        dependencies: [],
        risks: [],
      },
      hasUnresolvedExplicitRestriction: true,
    });

    assert.equal(result.ok, false);
    if (result.ok) return;
    assert.equal(result.reason, 'unresolved_restriction');
  });

  it('rejects false already-complete claims when the requested route is missing', () => {
    const result = validateImplementationPlanQuality({
      userTask:
        'Add @Get(\'ping\') returning { "status": "ok" }. Modify only src/overview/overview.controller.ts.',
      plan: {
        summary: 'No changes are required; the file already contains ping.',
        steps: ['No steps are required for this task'],
        filesLikelyToChange: ['src/overview/overview.controller.ts'],
        dependencies: [],
        risks: [],
      },
      retrievedFileInventory: ['src/overview/overview.controller.ts'],
      relevantCodeChunks: [controllerChunk],
      allowedFilePaths: ['src/overview/overview.controller.ts'],
      hasExplicitFileAllowlist: true,
    });

    assert.equal(result.ok, false);
    if (result.ok) return;
    assert.equal(result.reason, 'false_already_complete');
    assert.match(result.feedback, /do not contain/i);
  });

  it('rejects incomplete steps that omit the concrete route change', () => {
    const result = validateImplementationPlanQuality({
      userTask:
        'Add @Get(\'ping\') returning { "status": "ok" }. Modify only src/overview/overview.controller.ts.',
      plan: {
        summary: 'Modify overview.controller.ts to add ping',
        steps: ['Add the following code to src/overview/overview.controller.ts:'],
        filesLikelyToChange: ['src/overview/overview.controller.ts'],
        dependencies: [],
        risks: [],
      },
      retrievedFileInventory: ['src/overview/overview.controller.ts'],
      relevantCodeChunks: [controllerChunk],
      allowedFilePaths: ['src/overview/overview.controller.ts'],
      hasExplicitFileAllowlist: true,
    });

    assert.equal(result.ok, false);
    if (result.ok) return;
    assert.equal(result.reason, 'incomplete_steps');
    assert.match(result.feedback, /incomplete|concrete/i);
  });
});

describe('extractRequestedRouteChanges / planStepsAddressRequestedChange', () => {
  it('extracts decorator and GET path forms', () => {
    assert.deepEqual(
      extractRequestedRouteChanges('Add @Get(\'ping\') on OverviewController'),
      [{ method: 'Get', path: 'ping' }],
    );
    assert.deepEqual(
      extractRequestedRouteChanges('Add a GET `/overview/ping` endpoint'),
      [{ method: 'Get', path: 'ping' }],
    );
  });

  it('accepts short steps that still name the path action', () => {
    assert.equal(
      planStepsAddressRequestedChange('Add GET /overview/ping', ['Add ping']),
      true,
    );
    assert.equal(
      planStepsAddressRequestedChange('Add GET /overview/ping', [
        'Add the following code to the controller:',
      ]),
      false,
    );
  });
});

describe('shouldDeterministicallyApproveImplementationPlan', () => {
  it('approves a concrete single-file allowlisted route plan', () => {
    assert.equal(
      shouldDeterministicallyApproveImplementationPlan({
        userTask: 'Add @Get(\'ping\') returning { status: "ok" }. Modify only overview.controller.ts.',
        plan: {
          summary: 'Add ping handler',
          steps: ['Add @Get(\'ping\') method returning { status: "ok" }'],
          filesLikelyToChange: ['src/overview/overview.controller.ts'],
          dependencies: [],
          risks: [],
        },
        retrievedFileInventory: ['src/overview/overview.controller.ts'],
        relevantCodeChunks: [controllerChunk],
        allowedFilePaths: ['src/overview/overview.controller.ts'],
        hasExplicitFileAllowlist: true,
      }),
      true,
    );
  });

  it('does not auto-approve without an explicit single-file allowlist', () => {
    assert.equal(
      shouldDeterministicallyApproveImplementationPlan({
        userTask: 'Add @Get(\'ping\')',
        plan: {
          summary: 'Add ping',
          steps: ['Add @Get(\'ping\') returning { status: "ok" }'],
          filesLikelyToChange: ['src/overview/overview.controller.ts'],
          dependencies: [],
          risks: [],
        },
        retrievedFileInventory: ['src/overview/overview.controller.ts'],
        relevantCodeChunks: [controllerChunk],
        allowedFilePaths: ['src/overview/overview.controller.ts'],
        hasExplicitFileAllowlist: false,
      }),
      false,
    );
  });
});

describe('fillEmptyPlanStepsForScopedRouteTask', () => {
  const allowlist = ['src/overview/overview.controller.ts'];
  const task =
    'Add @Get(\'ping\') returning { "status": "ok" }. Modify only src/overview/overview.controller.ts.';

  it('builds synthesized route steps from the task', () => {
    assert.deepEqual(buildSynthesizedRouteSteps(task), [
      "Add @Get('ping') handler returning the response required by the task",
    ]);
    assert.equal(buildSynthesizedRouteSteps('Refactor logging'), null);
  });

  it('fills empty steps for a single-file allowlisted route task', () => {
    const result = fillEmptyPlanStepsForScopedRouteTask({
      userTask: task,
      plan: {
        summary: 'Add a new method @Get(\'ping\') to the OverviewController',
        steps: [],
        filesLikelyToChange: allowlist,
        dependencies: [],
        risks: [],
      },
      allowedFilePaths: allowlist,
      hasExplicitFileAllowlist: true,
    });

    assert.equal(result.synthesizedSteps, true);
    assert.equal(result.synthesizedFiles, false);
    assert.ok(result.plan.steps.length > 0);
    assert.match(result.plan.steps[0] ?? '', /@Get\('ping'\)/);
    assert.deepEqual(result.plan.filesLikelyToChange, allowlist);

    const quality = validateImplementationPlanQuality({
      userTask: task,
      plan: result.plan,
      retrievedFileInventory: allowlist,
      relevantCodeChunks: [controllerChunk],
      allowedFilePaths: allowlist,
      hasExplicitFileAllowlist: true,
    });
    assert.equal(quality.ok, true);
  });

  it('fills missing filesLikelyToChange from the allowlist when steps are empty', () => {
    const result = fillEmptyPlanStepsForScopedRouteTask({
      userTask: task,
      plan: {
        summary: 'Add ping',
        steps: [],
        filesLikelyToChange: [],
        dependencies: [],
        risks: [],
      },
      allowedFilePaths: allowlist,
      hasExplicitFileAllowlist: true,
    });

    assert.equal(result.synthesizedSteps, true);
    assert.equal(result.synthesizedFiles, true);
    assert.deepEqual(result.plan.filesLikelyToChange, allowlist);
  });

  it('does not synthesize when steps already exist', () => {
    const result = fillEmptyPlanStepsForScopedRouteTask({
      userTask: task,
      plan: {
        summary: 'Add ping',
        steps: ['Add @Get(\'ping\') returning { status: "ok" }'],
        filesLikelyToChange: allowlist,
        dependencies: [],
        risks: [],
      },
      allowedFilePaths: allowlist,
      hasExplicitFileAllowlist: true,
    });

    assert.equal(result.synthesizedSteps, false);
    assert.deepEqual(result.plan.steps, ['Add @Get(\'ping\') returning { status: "ok" }']);
  });

  it('does not synthesize over impossibility claims', () => {
    const result = fillEmptyPlanStepsForScopedRouteTask({
      userTask: task,
      plan: {
        summary: 'Implementation cannot be completed within the permitted file.',
        steps: [],
        filesLikelyToChange: [],
        dependencies: [],
        risks: ['Impossible'],
      },
      allowedFilePaths: allowlist,
      hasExplicitFileAllowlist: true,
    });

    assert.equal(result.synthesizedSteps, false);
    assert.equal(result.plan.steps.length, 0);
  });

  it('does not synthesize without a single-file allowlist', () => {
    const result = fillEmptyPlanStepsForScopedRouteTask({
      userTask: task,
      plan: {
        summary: 'Add ping',
        steps: [],
        filesLikelyToChange: allowlist,
        dependencies: [],
        risks: [],
      },
      allowedFilePaths: allowlist,
      hasExplicitFileAllowlist: false,
    });

    assert.equal(result.synthesizedSteps, false);
  });
});
