import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { BLENDER_BRIDGE_SCRIPT } from '../src/core/blender-bridge-source.mjs';
import { projectCreativeMemory, reuseVerifiedCreativeTechnique } from '../src/core/creative-memory.mjs';
import { CREATIVE_CRITIC_DIMENSIONS, assessCreativeVisualsIndependently } from '../src/core/creative-visual-critic.mjs';
import { creativeRealityFeedback } from '../src/core/creative-reality-feedback.mjs';

const keys = ['geometry', 'uv', 'materials', 'rig', 'animation', 'placement', 'presentation'];
const hash = 'a'.repeat(64);
const changed = 'b'.repeat(64);
const observation = { sceneDigest: hash, domainDigests: Object.fromEntries(keys.map(k => [k, hash])) };
const previous = projectCreativeMemory({ observation });

test('the Worker embeds the exact offline Blender implementation', async () => {
  assert.equal(BLENDER_BRIDGE_SCRIPT, await readFile(new URL('../src/core/blender-bridge.py', import.meta.url), 'utf8'));
});

test('each Blender domain changes independently even when names are stable', () => {
  assert.deepEqual(previous.preserved, []);
  for (const key of keys) {
    const memory = projectCreativeMemory({ previous, observation: {
      ...observation, sceneDigest: changed, domainDigests: { ...observation.domainDigests, [key]: changed }
    } });
    assert.deepEqual(memory.preserved, keys.filter(k => k !== key));
    assert.ok(memory.invalidated.includes(key));
    assert.ok(memory.invalidated.includes('observations'));
    assert.equal(memory.invalidated.includes('animationObservation'), ['geometry', 'rig', 'animation', 'placement'].includes(key));
    if (key === 'uv' || key === 'materials') {
      assert.equal(reuseVerifiedCreativeTechnique({ scope: 'material' }, memory).reusable, false);
    }
  }
  assert.deepEqual(projectCreativeMemory({ previous, observation }).invalidated, []);
});

test('missing, corrupt or unhashable evidence cannot preserve material identity', () => {
  for (const input of [
    { ...observation, domainDigests: {} },
    { ...observation, domainDigests: { ...observation.domainDigests, materials: 'bad' } },
    { ...observation, incompleteDomains: ['materials'] },
    { sceneDigest: hash }
  ]) {
    const memory = projectCreativeMemory({ previous, observation: input });
    assert.ok(memory.invalidated.includes('materials'));
    assert.ok(!memory.preserved.includes('materials'));
  }
});

test('a later scene mutation invalidates visual feedback without a revision counter', () => {
  const renders = [{ view: 'front', sha256: 'c'.repeat(64) }];
  const critic = assessCreativeVisualsIndependently({
    renders, assessedRenders: renders, sceneDigest: hash, assessmentSceneDigest: hash,
    workspaceRevision: 1, assessmentWorkspaceRevision: 1,
    assessorId: 'independent-test', generatorId: 'operator',
    assessment: { visualQuality: 'passed', dimensions: Object.fromEntries(CREATIVE_CRITIC_DIMENSIONS.map(name => [name, 'passed'])) }
  });
  const visual = { kind: 'tool', name: 'application_visual_observe', status: 'ok',
    output: { workspaceRevision: 1, independentVisualAssessment: 'passed', observation, renders, critic } };
  const invoke = sceneDigest => ({ kind: 'tool', name: 'application_invoke', status: 'ok',
    output: { observation: { sceneDigest } } });
  assert.equal(creativeRealityFeedback([visual, invoke(hash)]).visualQuality, 'passed');
  for (const later of [[invoke(changed)], [invoke(null)], [invoke(changed), invoke(hash)]]) {
    assert.equal(creativeRealityFeedback([visual, ...later]).visualQuality, 'not_run');
  }
  assert.equal(creativeRealityFeedback([visual], 2).visualQuality, 'not_run');
});

test('Blender observation exposes measured world bounds and topology identity without asserting visual quality', () => {
  assert.match(BLENDER_BRIDGE_SCRIPT, /def measured_mesh_identity\(obj\):/);
  assert.match(BLENDER_BRIDGE_SCRIPT, /item\["meshIdentity"\] = measured_mesh_identity\(obj\)/);
  assert.match(BLENDER_BRIDGE_SCRIPT, /item\["worldBounds"\] = \{/);
  assert.match(BLENDER_BRIDGE_SCRIPT, /"center": \[round\(\(minimum\[i\] \+ maximum\[i\]\) \* 0\.5, 6\)/);
});
