import test from 'node:test';
import assert from 'node:assert/strict';
import { creativeRealityFeedback } from '../src/core/creative-reality-feedback.mjs';
import { createApplicationBridgeTools } from '../src/core/application-bridge-tools.mjs';

const sceneDigest = 'e'.repeat(64);
const workspaceRevision = 42;
const supportDiscovery = { sceneDigest, workspaceRevision, intentVerified: false, status: 'measured',
  windows: [{ bone: 'distal', endpoint: 'tail', frameStart: 1, frameEnd: 8 }] };
const observe = (change = {}) => ({ kind: 'tool', name: 'application_visual_observe', status: 'ok',
  output: { observation: { sceneDigest }, workspaceRevision, supportDiscovery: { ...supportDiscovery, ...change } } });

test('support suggestions require intent review and cannot prove visual quality', () => {
  const result = creativeRealityFeedback([observe()], 42);
  assert.equal(result.next, 'review_support_intent');
  assert.equal(result.visualQuality, 'not_run');
  assert.equal(result.plantTrial, null);
  assert.deepEqual(result.supportWindows, supportDiscovery.windows);
});

test('stale or unbound contact windows cannot drive repairs', () => {
  for (const change of [{ workspaceRevision: 41 }, { sceneDigest: 'a'.repeat(64) }, { status: 'not_run' },
    { intentVerified: true }]) {
    assert.deepEqual(creativeRealityFeedback([observe(change)], 42).supportWindows, []);
  }
  assert.equal(creativeRealityFeedback([observe()], 43).reason, 'STALE_WORKSPACE_REVISION');
  const later = { kind: 'tool', name: 'application_invoke', status: 'ok',
    output: { observation: { sceneDigest: 'c'.repeat(64) } } };
  assert.equal(creativeRealityFeedback([observe(), later], 42).next, 'reobserve_changed_asset');
});

test('discovery and explicit two-bone trials require separate, unambiguous calls', async () => {
  const tool = createApplicationBridgeTools({}).find(t => t.name === 'application_visual_observe');
  const request = { armature: 'R', groundObject: 'Floor', contactPoints: [{ bone: 'tip', endpoint: 'head' }],
    plantWindow: { solver: 'two_bone', frameStart: 1, frameEnd: 12 } };
  await assert.rejects(tool.execute(request), /BLENDER_PLANT_WINDOW_INVALID/);
  await assert.rejects(tool.execute({ ...request, discoverContacts: true }), /BLENDER_DISCOVERY_SCOPE_INVALID/);
  await assert.rejects(tool.execute({ discoverContacts: true }), /BLENDER_DISCOVERY_SCOPE_INVALID/);
});
