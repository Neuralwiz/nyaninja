import test from 'node:test';
import assert from 'node:assert/strict';
import { groundVisualDefects, proposeTargetedRepairs } from '../src/core/creative-visual-repair.mjs';
import { formulateCreativeRepairHypothesis } from '../src/core/creative-revision-loop.mjs';
import { creativeRealityFeedback } from '../src/core/creative-reality-feedback.mjs';
import { createApplicationBridgeTools } from '../src/core/application-bridge-tools.mjs';

const sceneDigest = 'b'.repeat(64);
const workspaceRevision = 11;
const observation = { sceneDigest, objects: [
  { type: 'MESH', name: 'Ground' },
  ...['First', 'Second'].map(name => ({ name, type: 'ARMATURE', bones: [{ name: 'tip' }] }))
] };
const trial = { sceneDigest, workspaceRevision, armature: 'Second', bone: 'tip', status: 'measured',
  endpoint: 'tail', frameStart: 10, frameEnd: 15, driftReduced: true, reviewable: true, applied: false };
const ground = plantTrial => groundVisualDefects({ sceneDigest, workspaceRevision, observation,
  defects: [{ kind: 'foot_sliding', armature: 'Second', bone: 'tip', plantTrial }] });

test('an explicit motion target cannot be redirected to the first rig or only mesh', () => {
  const grounded = ground(trial);
  const defect = grounded.defects[0];
  assert.equal(defect.object, 'Second');
  assert.equal(defect.meshRegion, null);
  const repair = proposeTargetedRepairs({ grounded, observation });
  assert.deepEqual(repair.operations, []);
  const hypothesis = formulateCreativeRepairHypothesis({ defect, repair });
  assert.equal(hypothesis.intervention, null);
  assert.equal(hypothesis.status, 'measured_only');
  assert.notEqual(hypothesis.id, formulateCreativeRepairHypothesis({
    defect: ground({ ...trial, frameEnd: 14 }).defects[0], repair
  }).id);
  for (const change of [{ workspaceRevision: 10 }, { armature: 'First' }, { bone: 'other' }, { sceneDigest: 'c'.repeat(64) }]) {
    assert.equal(ground({ ...trial, ...change }).defects[0].plantTrial, undefined);
  }
});

test('motion evidence cannot override stale revision handling or confer visual quality', () => {
  const row = plantTrial => ({ kind: 'tool', name: 'application_visual_observe', status: 'ok',
    output: { observation, plantTrial, workspaceRevision } });
  assert.equal(creativeRealityFeedback([row(trial)], 12).reason, 'STALE_WORKSPACE_REVISION');
  assert.equal(creativeRealityFeedback([row({ ...trial, workspaceRevision: 10 })], 11).plantTrial, null);
  assert.equal(creativeRealityFeedback([row({ ...trial, reviewable: false })], 11).next, 'reject_plant_trial');
  const feedback = creativeRealityFeedback([row(trial)], 11);
  assert.equal(feedback.next, 'review_plant_boundaries_and_other_joints');
  assert.equal(feedback.visualQuality, 'not_run');
});

test('refuse ambiguous or sparse trial requests before launching Blender', async () => {
  const tool = createApplicationBridgeTools({}).find(t => t.name === 'application_visual_observe');
  const args = { armature: 'Second', groundObject: 'Ground', contactPoints: [{ bone: 'tip', endpoint: 'tail' }],
    plantWindow: { frameStart: 1, frameEnd: 8 } };
  for (const variant of [{ armature: '' }, { contactPoints: [] }, { groundObject: null },
      { plantWindow: { frameStart: 1, frameEnd: 25 } }, { plantWindow: { frameStart: 4, frameEnd: 4 } }]) {
    await assert.rejects(tool.execute({ ...args, ...variant }), /BLENDER_PLANT_WINDOW_INVALID/);
  }
});
