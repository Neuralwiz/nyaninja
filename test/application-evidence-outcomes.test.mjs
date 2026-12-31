import test from 'node:test';
import assert from 'node:assert/strict';
import {
  nextApplicationMissionStep,
  nextEvidenceBoundApplicationStep
} from '../src/core/application-orchestration.mjs';

const scene = 'a'.repeat(64), other = 'b'.repeat(64), evidence = 'c'.repeat(64);
const capabilities = [
  { name: 'new_tool_discovered_at_runtime', effects: ['surface.construct'] },
  { name: 'validation_adapter', effects: ['surface.validate'] },
  { name: 'general_exporter', effects: ['asset.deliver'] }
];
const outcomes = [
  { id: 'build', effect: 'surface.construct' },
  { id: 'validate', effect: 'surface.validate', dependsOn: ['build'] },
  { id: 'deliver', effect: 'asset.deliver', dependsOn: ['validate'] }
];
const receipt = (name, effect, sceneDigest = scene) => ({
  kind: 'tool', name, status: 'ok',
  output: {
    sceneDigest, verifiedEffects: [effect],
    verification: { status: 'passed', sceneDigest, evidenceDigest: evidence }
  }
});

test('outcomes choose newly discovered capabilities rather than preset application stages', () => {
  const first = nextApplicationMissionStep([], { outcomes, capabilities, sceneDigest: scene });
  assert.equal(first.status, 'needed');
  assert.equal(first.tool, 'new_tool_discovered_at_runtime');
  assert.equal(first.effect, 'surface.construct');
  const second = nextApplicationMissionStep([
    receipt('new_tool_discovered_at_runtime', 'surface.construct')
  ], { outcomes, capabilities, sceneDigest: scene });
  assert.equal(second.id, 'validate');
  assert.equal(second.tool, 'validation_adapter');
  const third = nextApplicationMissionStep([
    receipt('new_tool_discovered_at_runtime', 'surface.construct'),
    receipt('validation_adapter', 'surface.validate')
  ], { outcomes, capabilities, sceneDigest: scene });
  assert.equal(third.id, 'deliver');
  assert.equal(nextApplicationMissionStep([
    receipt('new_tool_discovered_at_runtime', 'surface.construct'),
    receipt('validation_adapter', 'surface.validate'),
    receipt('general_exporter', 'asset.deliver')
  ], { outcomes, capabilities, sceneDigest: scene }), null);
});

test('successful tool invocation or insufficient evidence cannot satisfy an outcome', () => {
  const unverified = { kind: 'tool', name: 'new_tool_discovered_at_runtime', status: 'ok',
    output: { sceneDigest: scene, verifiedEffects: ['surface.construct'] } };
  const incorrectScene = receipt('new_tool_discovered_at_runtime', 'surface.construct', other);
  const incorrectTool = receipt('validation_adapter', 'surface.construct');
  for (const row of [unverified, incorrectScene, incorrectTool]) {
    const next = nextEvidenceBoundApplicationStep([row], { outcomes, capabilities, sceneDigest: scene });
    assert.equal(next.id, 'build');
  }
});

test('unknown capabilities and unresolved effects block safely', () => {
  const next = nextEvidenceBoundApplicationStep([], { outcomes, capabilities: [] });
  assert.equal(next.status, 'blocked');
  assert.equal(next.reason, 'CAPABILITY_FOR_EFFECT_NOT_DISCOVERED');
  assert.equal(next.tool, null);
});

test('cycles, unknown dependencies and duplicate outcomes are rejected', () => {
  for (const invalid of [
    [{ id: 'one', effect: 'a', dependsOn: ['two'] }, { id: 'two', effect: 'b', dependsOn: ['one'] }],
    [{ id: 'one', effect: 'a', dependsOn: ['nonexistent'] }],
    [{ id: 'one', effect: 'a' }, { id: 'one', effect: 'b' }]
  ]) {
    const result = nextEvidenceBoundApplicationStep([], { outcomes: invalid, capabilities });
    assert.equal(result.status, 'blocked');
  }
});

test('legacy construction cannot complete from an inspect-only invocation', () => {
  const rows = [
    { kind: 'tool', name: 'application_discover', status: 'ok' },
    { kind: 'tool', name: 'application_invoke', status: 'ok', output: {
      sceneDigest: scene, blendSha256: other,
      observation: { objects: [{ name: 'Something', type: 'MESH' }] },
      operationResults: [{ op: 'inspect' }, { op: 'save_blend' }]
    }}
  ];
  assert.equal(nextApplicationMissionStep(rows).id, 'construct');
  assert.equal(nextApplicationMissionStep(rows.concat([{
    kind: 'tool', name: 'application_invoke', status: 'ok',
    output: { ...rows[1].output, operationResults: [{ op: 'add_mesh' }] }
  }])).id, 'verify_structure');
});

test('two successful invocations do not count as a measured revision', () => {
  const rows = [
    { kind: 'tool', name: 'application_discover', status: 'ok' },
    { kind: 'tool', name: 'application_invoke', status: 'ok', output: {
      sceneDigest: scene, blendSha256: other,
      observation: { objects: [{ name: 'Object', type: 'MESH' }] },
      operationResults: [{ op: 'add_mesh' }],
      renders: [{ view: 'front', sha256: evidence }]
    } },
    { kind: 'tool', name: 'application_observe', status: 'ok' },
    { kind: 'tool', name: 'application_visual_observe', status: 'ok' },
    { kind: 'tool', name: 'application_invoke', status: 'ok', output: { sceneDigest: other } }
  ];
  assert.equal(nextApplicationMissionStep(rows).id, 'revise');
  rows.at(-1).output.structuralRevision = {
    status: 'improved', improved: true, beforeSceneDigest: scene, afterSceneDigest: other
  };
  assert.equal(nextApplicationMissionStep(rows).id, 'export');
});
