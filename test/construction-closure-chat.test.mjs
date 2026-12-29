import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { createLocalBlenderRunner } from '../src/adapters/blender/local-blender-runner.mjs';
import { repoRoot } from './support/algorithm-chat-harness.mjs';
import { chainContext, deliver, driveChat, exportGlb, invoke, observe, opResult } from './support/method-construction-chain.mjs';

const blenderAvailable = await createLocalBlenderRunner({
  workspace: '/tmp', scriptPath: path.join(repoRoot, 'src/core/blender-bridge.py')
}).observe().then(observation => observation.blenderAvailable === true).catch(() => false);

test('chat constructs, observes, edits locally, compares, rolls back, resumes and delivers', { skip: !blenderAvailable }, async () => {
  const context = await chainContext();
  const missionId = 'construction-closure-1';
  const region = { center: [0, -0.35, 0.6], radius: 0.25 };
  const changeScope = { objects: ['Body'], region, preserve: ['topology', 'placement'] };
  try {
    const first = await driveChat(context, missionId, 'Build a 3D model in Blender of a body and a plinth.', [
      () => invoke([
        { op: 'add_sdf_mesh', args: { name: 'Body', resolution: 20, primitives: [{ kind: 'ellipsoid', center: [0, 0, 0.6], radii: [0.4, 0.35, 0.35] }] } },
        { op: 'add_primitive', args: { kind: 'cube', name: 'Plinth', location: [0, 0, 0.1], scale: [0.5, 0.5, 0.1] } },
        { op: 'shade_smooth', args: { name: 'Body' } },
        { op: 'add_light', args: { name: 'Sun', kind: 'SUN', location: [2, -2, 4] } }
      ], { resetScene: true }),
      () => observe(['front', 'three-quarter']),
      seen => invoke([
        { op: 'deform_region', args: { name: 'Body', ...region, mode: 'refine', cuts: 1 } },
        { op: 'deform_region', args: { name: 'Body', ...region, mode: 'inflate', amount: 0.04 } }
      ], { changeScope, expectedSceneDigest: seen.sceneDigest }),
      () => observe(['front', 'three-quarter']),
      seen => invoke([{ op: 'transform', args: { name: 'Plinth', location: [2, 0, 0.1] } }], { changeScope, expectedSceneDigest: seen.sceneDigest })
    ]);
    const [built, seen, edited, compared, rejected] = first.results;
    assert.equal(built.status, 'ok', JSON.stringify(built).slice(0, 500));
    assert.equal(opResult(built, 'add_sdf_mesh').closed, true);
    assert.equal(seen.sceneDigest, built.constructionSummary.sceneDigest);
    assert.equal(edited.status, 'ok', JSON.stringify(edited).slice(0, 600));
    assert.deepEqual(edited.changeScope.changed, ['Body']);
    assert.equal(compared.visualComparison.status, 'measured', JSON.stringify(compared.visualComparison));
    assert.equal(compared.visualComparison.previousSceneDigest, seen.sceneDigest);
    assert.equal(compared.visualQuality, 'not_run');
    assert.equal(rejected.status, 'rolled_back');
    assert.equal(rejected.sceneDigest, compared.sceneDigest);
    assert.ok(first.run.done.receipts.some(row => row.name === 'application_visual_observe' && row.status === 'ok' && row.outputStatus === 'ok'));

    const second = await driveChat(context, missionId, 'Continue the existing construction and deliver it.', [
      () => ({ name: 'application_observe', args: {} }),
      resumed => invoke([
        { op: 'add_material', args: { name: 'Skin', object: 'Body', bake: true, bakeSize: 128, graph: {
          nodes: [
            { id: 'n', type: 'noise', inputs: { Scale: 5, Detail: 4 } },
            { id: 'c', type: 'ramp', inputs: { Fac: '@n.Fac' }, stops: [[0.3, [0.2, 0.3, 0.4]], [0.7, [0.8, 0.7, 0.5]]] }
          ],
          surface: { baseColor: '@c.Color', roughness: '@n.Fac' }
        } } },
        exportGlb
      ], { expectedSceneDigest: resumed.sceneDigest }),
      exported => deliver(exported)
    ]);
    const [resumed, exported, delivered] = second.results;
    assert.equal(resumed.sceneDigest, compared.sceneDigest);
    assert.equal(exported.status, 'ok', JSON.stringify(exported).slice(0, 600));
    assert.deepEqual(opResult(exported, 'add_material').bake.channels, ['baseColor', 'metalRough']);
    assert.equal(delivered.status, 'candidate_stored', JSON.stringify(delivered).slice(0, 500));
    assert.equal(delivered.chatAsset.sha256, exported.delivery.glbSha256);
  } finally {
    context.execution.cleanup();
  }
});
