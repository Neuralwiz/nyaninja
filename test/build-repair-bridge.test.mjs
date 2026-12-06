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
    buildResult: { status: 'commands_passed', workspaceIntegrityStatus: 'verified', stages: [] },
    workspaceFiles,
    sandboxBoundary: { status: 'verified', boundaryProbe: { hostHidden: true, workspaceReadOnly: true, networkBlocked: true } },
    browserObservations: {
      status: 'failed',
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
  const gameplay=createBuildRepairContext({...common,gameplayEvidence:{status:'failed',artifactDigest:'b'.repeat(64),checks:[{mechanic:'combat',status:'failed'}]}});
  assert.equal(asset.diagnostics[0].source,'asset_audit');
  assert.equal(gameplay.diagnostics[0].source,'gameplay');
  assert.equal(decideRepairAction(asset).action,'chat_agent_repair');
  assert.equal(decideRepairAction(gameplay).action,'chat_agent_repair');
  assert.equal(gameplay.failureEvidence.artifactDigest,'b'.repeat(64));
  assert.deepEqual(gameplay.failureEvidence.mechanics,[{mechanic:'combat',status:'failed'}]);
  const unbound=createBuildRepairContext({...common,buildResult:{...common.buildResult,artifactDigest:'c'.repeat(64)},gameplayEvidence:{status:'failed',artifactDigest:'b'.repeat(64),checks:[{mechanic:'combat',status:'failed'}]}});
  assert.equal(decideRepairAction(unbound).reason,'GAMEPLAY_ARTIFACT_IDENTITY_UNVERIFIED');
});

test('asset and gameplay verification failures enter the same bounded repair decision', () => {
  const common={buildResult:{status:'commands_passed',workspaceIntegrityStatus:'verified',workspaceRevision:7,stages:[]},
    workspaceFiles:[{path:'src/game.js',sha256:'a'.repeat(64),content:'export const game = true;'}],
    sandboxBoundary:{status:'verified',boundaryProbe:{hostHidden:true,workspaceReadOnly:true,networkBlocked:true}}};
  const asset=createBuildRepairContext({...common,assetAudit:{status:'failed',missingReferences:[{path:'public/assets/missing.png'}],items:[]}});
  const gameplay=createBuildRepairContext({...common,gameplayEvidence:{status:'failed',artifactDigest:'b'.repeat(64),checks:[{mechanic:'combat',status:'failed'}]}});
  assert.equal(asset.diagnostics[0].source,'asset_audit');
  assert.equal(gameplay.diagnostics[0].source,'gameplay');
  assert.equal(decideRepairAction(asset).action,'chat_agent_repair');
  assert.equal(decideRepairAction(gameplay).action,'chat_agent_repair');
});
