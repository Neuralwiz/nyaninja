import test from 'node:test';
import assert from 'node:assert/strict';
import { createBuildRepairContext, decideRepairAction } from '../src/repair/build-repair-bridge.mjs';

const workspaceFiles = [
  { path: 'src/app.js', sha256: 'a'.repeat(64), content: 'export const app = true;' },
  { path: 'package.json', sha256: 'b'.repeat(64), content: '{"scripts":{"build":"vite build"}}' }
];

test('failed build produces hash-bound repair context and actionable source hints', () => {
  const context = createBuildRepairContext({
    buildResult: {
      status: 'failed',
      workspaceIntegrityStatus: 'verified',
      workspaceRevision: 7,
      planDigest: 'c'.repeat(64),
      stages: [{
        id: 'build',
        status: 'failed',
        exitCode: 1,
        stdout: '',
        stderr: 'SyntaxError in src/app.js'
      }]
    },
    workspaceFiles,
    sandboxBoundary: { status: 'verified', boundaryProbe: { hostHidden: true, workspaceReadOnly: true, networkBlocked: true } }
  });
  assert.equal(context.workspaceRevision, 7);
  assert.match(context.workspaceDigest, /^[a-f0-9]{64}$/);
  assert.deepEqual(context.suggestedInspectPaths, ['src/app.js']);
  assert.equal(decideRepairAction(context).action, 'chat_agent_repair');
});

test('browser failed images are retained as repair evidence even without console errors', () => {
  const context = createBuildRepairContext({
    buildResult: { status: 'commands_passed', workspaceIntegrityStatus: 'verified', artifactDigest: 'f'.repeat(64), stages: [] },
    workspaceFiles,
    sandboxBoundary: { status: 'verified', boundaryProbe: { hostHidden: true, workspaceReadOnly: true, networkBlocked: true } },
    browserObservations: {
      status: 'failed',
      artifactDigest: 'f'.repeat(64),
      consoleErrors: [],
      pageErrors: [],
      resourceErrors: [],
      failedImages: ['/assets/hero.webp']
    }
  });
  assert.equal(context.diagnostics.length, 1);
  assert.deepEqual(context.diagnostics[0].failedImages, ['/assets/hero.webp']);
  assert.equal(decideRepairAction(context).action, 'chat_agent_repair');
});

test('responsive overflow and accessibility signals enter the same hash-bound repair loop', () => {
  const common = {
    buildResult: { status: 'commands_passed', workspaceIntegrityStatus: 'verified', workspaceRevision: 9, stages: [] },
    workspaceFiles,
    sandboxBoundary: { status: 'verified', boundaryProbe: { hostHidden: true, workspaceReadOnly: true, networkBlocked: true } }
  };
  const digest = 'd'.repeat(64);
  const responsive = createBuildRepairContext({
    ...common,
    browserObservations: {
      status: 'inspected', artifactDigest: digest, responsiveStatus: 'issues_found',
      responsiveCoverage: { status: 'partial', discoveredBreakpointCount: 4, testedWidthCount: 7 },
      viewportAudits: [
        { profile: 'mobile', width: 390, height: 844, horizontalOverflow: true, documentWidth: 512, breakpoint: 480, edge: 'above' },
        { profile: 'desktop', width: 1440, height: 900, horizontalOverflow: false }
      ],
      consoleErrors: [], pageErrors: [], resourceErrors: [], failedImages: []
    },
    goal: 'Keep the original navigation and make the page usable on phones.'
  });
  assert.equal(responsive.artifactDigest, digest);
  assert.equal(responsive.goal, 'Keep the original navigation and make the page usable on phones.');
  const responsiveDiagnostic = responsive.diagnostics.find(item => item.source === 'responsive');
  assert.ok(responsiveDiagnostic);
  assert.deepEqual(responsiveDiagnostic.overflowingViewports, [
    { profile: 'mobile', width: 390, height: 844, documentWidth: 512, breakpoint: 480, edge: 'above' }
  ]);
  assert.equal(responsiveDiagnostic.coverage.status, 'partial');
  assert.equal(decideRepairAction(responsive).action, 'chat_agent_repair');
  const unboundResponsive = createBuildRepairContext({
    ...common,
    browserObservations: {
      status: 'inspected', responsiveStatus: 'issues_found',
      viewportAudits: [{ profile: 'mobile', width: 390, height: 844, horizontalOverflow: true }],
      consoleErrors: [], pageErrors: [], resourceErrors: [], failedImages: []
    }
  });
  assert.equal(decideRepairAction(unboundResponsive).action, 'none');
  assert.equal(decideRepairAction(unboundResponsive).reason, 'BROWSER_ARTIFACT_IDENTITY_UNVERIFIED');

  const accessibility = createBuildRepairContext({
    ...common,
    browserObservations: {
      status: 'inspected', artifactDigest: digest, accessibilityStatus: 'issues_found',
      semantics: { unnamedControlCount: 2, imagesMissingAlt: 1, h1Count: 0, viewportMetaPresent: true },
      consoleErrors: [], pageErrors: [], resourceErrors: [], failedImages: []
    }
  });
  const accessibilityDiagnostic = accessibility.diagnostics.find(item => item.source === 'accessibility');
  assert.ok(accessibilityDiagnostic);
  assert.deepEqual(accessibilityDiagnostic.signals, {
    unnamedControlCount: 2, imagesMissingAlt: 1, h1Count: 0, viewportMetaPresent: true
  });
  assert.equal(decideRepairAction(accessibility).action, 'chat_agent_repair');
});

test('inconclusive responsive and accessibility evidence never creates repair diagnostics', () => {
  const context = createBuildRepairContext({
    buildResult: { status: 'commands_passed', workspaceIntegrityStatus: 'verified', stages: [] },
    workspaceFiles,
    browserObservations: {
      status: 'inspected', responsiveStatus: 'inconclusive', accessibilityStatus: 'inconclusive',
      responsiveCoverage: { status: 'unavailable' }, semantics: null,
      consoleErrors: [], pageErrors: [], resourceErrors: [], failedImages: []
    }
  });
  assert.equal(context, null);
});

test('missing or incomplete sandbox evidence blocks live repair', () => {
  const context = createBuildRepairContext({
    buildResult: { status: 'failed', workspaceIntegrityStatus: 'verified', stages: [{ id: 'build', status: 'failed', exitCode: 1 }] },
    workspaceFiles
  });
  assert.equal(decideRepairAction(context).action, 'none');
  assert.equal(decideRepairAction(context).reason, 'REPAIR_SANDBOX_BOUNDARY_NOT_VERIFIED');
  const incomplete = createBuildRepairContext({
    buildResult: { status: 'failed', workspaceIntegrityStatus: 'verified', stages: [{ id: 'build', status: 'failed', exitCode: 1 }] },
    workspaceFiles,
    sandboxBoundary: { status: 'verified', boundaryProbe: { hostHidden: true, workspaceReadOnly: true, networkBlocked: false } }
  });
  assert.equal(decideRepairAction(incomplete).reason, 'REPAIR_SANDBOX_BOUNDARY_NOT_VERIFIED');
});

test('clean build and clean browser observation do not create a repair attempt', () => {
  const context = createBuildRepairContext({
    buildResult: { status: 'commands_passed', stages: [] },
    workspaceFiles,
    browserObservations: { status: 'inspected', consoleErrors: [], pageErrors: [], resourceErrors: [], failedImages: [] }
  });
  assert.equal(context, null);
  assert.deepEqual(decideRepairAction(context), { action: 'none', reason: 'BUILD_CLEAN' });
});


test('source mutation or incomplete workspace export fails closed before repair', () => {
  for (const workspaceIntegrityStatus of ['failed', 'unknown']) {
    const context = createBuildRepairContext({
      buildResult: {
        status: 'failed',
        workspaceIntegrityStatus,
        stages: [{ id: 'build', status: 'failed', exitCode: 1, stderr: 'SyntaxError in src/app.js' }]
      },
      workspaceFiles
    });
    assert.equal(context.workspaceIntegrityStatus, workspaceIntegrityStatus);
    assert.deepEqual(decideRepairAction(context), {
      action: 'none',
      reason: 'WORKSPACE_INTEGRITY_NOT_VERIFIED'
    });
  }
});

test('browser defects only request repair against a verified source snapshot', () => {
  const context = createBuildRepairContext({
    buildResult: { status: 'commands_passed', workspaceIntegrityStatus: 'unknown', stages: [] },
    workspaceFiles,
    browserObservations: { status: 'failed', consoleErrors: ['TypeError'], pageErrors: [], resourceErrors: [], failedImages: [] }
  });
  assert.equal(decideRepairAction(context).action, 'none');
  assert.equal(decideRepairAction(context).reason, 'WORKSPACE_INTEGRITY_NOT_VERIFIED');
});

test('asset and gameplay verification failures enter the same bounded repair decision', () => {
  const common={buildResult:{status:'commands_passed',workspaceIntegrityStatus:'verified',workspaceRevision:7,artifactDigest:'b'.repeat(64),stages:[]},
    workspaceFiles:[{path:'src/game.js',sha256:'a'.repeat(64),content:'export const game = true;'}],
    sandboxBoundary:{status:'verified',boundaryProbe:{hostHidden:true,workspaceReadOnly:true,networkBlocked:true}}};
  const asset=createBuildRepairContext({...common,assetAudit:{status:'failed',missingReferences:[{path:'public/assets/missing.png'}],items:[]}});
  const gameplay=createBuildRepairContext({...common,gameplayEvidence:{status:'failed',artifactDigest:'b'.repeat(64),gameplayContract:{checks:[{mechanic:'combat',status:'failed'}]}}});
  assert.equal(asset.diagnostics[0].source,'asset_audit');
  assert.equal(gameplay.diagnostics[0].source,'gameplay');
  assert.equal(decideRepairAction(asset).action,'chat_agent_repair');
  assert.equal(decideRepairAction(gameplay).action,'chat_agent_repair');
  assert.equal(gameplay.failureEvidence.artifactDigest,'b'.repeat(64));
  assert.deepEqual(gameplay.failureEvidence.mechanics,[{mechanic:'combat',status:'failed'}]);
  const unbound=createBuildRepairContext({...common,buildResult:{...common.buildResult,artifactDigest:'c'.repeat(64)},gameplayEvidence:{status:'failed',artifactDigest:'b'.repeat(64),checks:[{mechanic:'combat',status:'failed'}]}});
  assert.equal(decideRepairAction(unbound).reason,'GAMEPLAY_ARTIFACT_IDENTITY_UNVERIFIED');
});



test('browser failure diagnostics carry exact artifact and workspace identity into the repair evidence graph', () => {
  const artifactDigest = 'd'.repeat(64);
  const workspaceRevision = 42;
  const context = createBuildRepairContext({
    buildResult: {
      status: 'commands_passed', workspaceIntegrityStatus: 'verified',
      workspaceRevision
    },
    workspaceFiles,
    sandboxBoundary: { status: 'verified', boundaryProbe: { hostHidden: true, workspaceReadOnly: true, networkBlocked: true } },
    browserObservations: {
      status: 'failed', artifactDigest,
      pageErrors: ['TypeError: render is not a function'],
      consoleErrors: [], resourceErrors: [], failedImages: []
    }
  });
  const browser = context.diagnostics.find(item => item.source === 'browser');
  assert.equal(browser.status, 'failed');
  assert.equal(browser.artifactDigest, artifactDigest);
  assert.equal(browser.workspaceRevision, workspaceRevision);
  assert.equal(context.artifactDigest, artifactDigest);
  assert.equal(decideRepairAction(context).action, 'chat_agent_repair');
});


test('artifact-bound exploration hints inform an existing repair without becoming proof', () => {
  const artifactDigest = 'e'.repeat(64);
  const explorationEvidence = {
    schema: 'nyaninja/artifact-exploration/v1',
    status: 'measured',
    verification: 'not_run',
    verdict: 'exploration_only',
    artifactDigest,
    inputsExecuted: 2,
    observedChanges: 1,
    reason: null,
    steps: [
      { index: 0, action: { kind: 'key', key: 'ArrowRight' }, changed: true },
      { index: 1, action: { kind: 'key', key: 'Space' }, changed: false }
    ]
  };
  const context = createBuildRepairContext({
    buildResult: { status: 'commands_passed', workspaceIntegrityStatus: 'verified', workspaceRevision: 11, artifactDigest, stages: [] },
    workspaceFiles,
    sandboxBoundary: { status: 'verified', boundaryProbe: { hostHidden: true, workspaceReadOnly: true, networkBlocked: true } },
    browserObservations: { status: 'failed', artifactDigest, consoleErrors: ['TypeError'], pageErrors: [], resourceErrors: [], failedImages: [] },
    explorationEvidence
  });
  const hint = context.diagnostics.find(item => item.source === 'exploration_advisory');
  assert.ok(hint);
  assert.equal(hint.artifactDigest, artifactDigest);
  assert.equal(hint.inputsExecuted, 2);
  assert.equal(hint.observedChanges, 1);
  assert.deepEqual(hint.actions, [
    { index: 0, kind: 'key', action: 'ArrowRight', changed: true },
    { index: 1, kind: 'key', action: 'Space', changed: false }
  ]);
  assert.equal(decideRepairAction(context).action, 'chat_agent_repair');
  assert.equal(hint.status, 'measured');
});

test('exploration alone or evidence for another artifact never creates a repair', () => {
  const artifactDigest = 'f'.repeat(64);
  const explorationEvidence = {
    schema: 'nyaninja/artifact-exploration/v1',
    status: 'measured', verification: 'not_run', verdict: 'exploration_only',
    artifactDigest, inputsExecuted: 1, observedChanges: 0,
    steps: [{ index: 0, action: { kind: 'key', key: 'ArrowRight' }, changed: false }]
  };
  const common = {
    buildResult: { status: 'commands_passed', workspaceIntegrityStatus: 'verified', artifactDigest, stages: [] },
    workspaceFiles,
    sandboxBoundary: { status: 'verified', boundaryProbe: { hostHidden: true, workspaceReadOnly: true, networkBlocked: true } }
  };
  assert.equal(createBuildRepairContext({ ...common, explorationEvidence }), null);
  const unbound = createBuildRepairContext({
    ...common,
    browserObservations: { status: 'failed', artifactDigest: 'a'.repeat(64), consoleErrors: ['TypeError'], pageErrors: [], resourceErrors: [], failedImages: [] },
    explorationEvidence
  });
  assert.equal(unbound.diagnostics.some(item => item.source === 'exploration_advisory'), false);
  assert.equal(decideRepairAction(unbound).action, 'none');
  assert.equal(decideRepairAction(unbound).reason, 'BROWSER_ARTIFACT_IDENTITY_UNVERIFIED');
});
