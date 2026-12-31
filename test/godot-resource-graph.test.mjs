import test from 'node:test';
import assert from 'node:assert/strict';
import { inspectGodotResourceGraph } from '../src/adapters/game/godot-resource-graph.mjs';
import { runGodotProductionBuild } from '../src/adapters/game/godot-production-composition.mjs';

const H = 'a'.repeat(64);
const root = [
  { path: 'project.godot', content: 'config_version=5' },
  { path: 'export_presets.cfg', content: '[preset.0]' }
];
const scene = { path: 'scenes/room.tscn', content:
  '[ext_resource type="Script" path="res://scripts/actor.gd" id="1"]\n' +
  '[ext_resource type="Texture2D" path="res://art/hero.png" id="2"]\n' +
  '[node name="Room" type="Node2D"]' };

test('Godot source graph resolves actual referenced scene assets, without implying runtime use', () => {
  const files = [...root, scene,
    { path: 'scripts/actor.gd', content: 'extends Node2D\nconst SHADER = preload("res://shaders/shine.gdshader")' },
    { path: 'shaders/shine.gdshader', sha256: H },
    { path: 'art/hero.png', sha256: H }
  ];
  const out = inspectGodotResourceGraph({ files, inventoryComplete: true });
  assert.equal(out.status, 'inspected');
  assert.equal(out.referenceCount, 3);
  assert.equal(out.resolvedCount, 3);
  assert.equal(out.unresolvedCount, 0);
  assert.equal(out.verification, 'source-path-inventory-only');
  assert.match(out.limitations.join(' '), /not byte or renderer evidence/);
});

test('missing resources on an incomplete snapshot remain unknown, not absent', () => {
  const out = inspectGodotResourceGraph({ files: [...root, scene] });
  assert.equal(out.status, 'inconclusive');
  assert.equal(out.unresolvedCount, 2);
  assert.deepEqual(out.missingConfirmed, []);
  assert.deepEqual(out.unresolved, ['art/hero.png', 'scripts/actor.gd']);
  const declaredComplete = inspectGodotResourceGraph({ files: [...root, scene], inventoryComplete: true });
  assert.deepEqual(declaredComplete.missingConfirmed, out.unresolved);
  assert.equal(declaredComplete.status, 'inconclusive');
});

test('source references are deterministic, deduplicated and independent of file order', () => {
  const x = { path: 'scripts/move.gd', content:
    'var a = preload("res://assets/effect.png")\nvar b = load("res://assets/effect.png")' };
  const assets = { path: 'assets/effect.png', sha256: H };
  const one = inspectGodotResourceGraph({ files: [x, assets] });
  const two = inspectGodotResourceGraph({ files: [assets, x] });
  assert.equal(one.referenceCount, 1);
  assert.deepEqual(one.references, two.references);
});

test('invalid resource traversal and duplicate path inventory fail closed', () => {
  const traversal = inspectGodotResourceGraph({ files: [...root,
    { path: 'scripts/foo.gd', content: 'var x = load("res://../outside.png")' }] });
  assert.equal(traversal.status, 'failed');
  assert.equal(traversal.reason, 'GODOT_RESOURCE_REFERENCE_INVALID');
  const duplicate = inspectGodotResourceGraph({ files: [root[0], root[0]] });
  assert.equal(duplicate.status, 'failed');
  assert.equal(duplicate.reason, 'GODOT_RESOURCE_INVENTORY_DUPLICATE');
  const badHash = inspectGodotResourceGraph({ files: [
    { path: 'main.tscn', content: 'path="res://assets/a.png"' },
    { path: 'assets/a.png', sha256: 'not-a-hash' }
  ] });
  assert.equal(badHash.status, 'failed');
  assert.equal(badHash.reason, 'GODOT_RESOURCE_HASH_INVALID');
});

test('UID and dynamic resource references remain explicitly unverified', () => {
  const out = inspectGodotResourceGraph({ files: [
    { path: 'scripts/scene.gd', content: 'const x = preload("uid://abc123")\nvar y = load("res://" + userPath)' }
  ] });
  assert.equal(out.status, 'inconclusive');
  assert.equal(out.uidReferences, 1);
  assert.equal(out.referenceCount, 0);
});

test('Godot production blocks unsafe resource graph before calling toolchain', async () => {
  let calls = 0;
  const result = await runGodotProductionBuild({
    files: [...root, { path: 'scripts/unsafe.gd', content: 'var bad = load("res://../outside.tscn")' }],
    executeProbe: async () => { calls++; return { exitCode: 0 }; }
  });
  assert.equal(calls, 0);
  assert.equal(result.status, 'blocked');
  assert.equal(result.reason, 'GODOT_RESOURCE_REFERENCE_INVALID');
  assert.equal(result.resourceGraph.status, 'failed');
  assert.equal(result.gameplayStatus, 'not_run');
});

test('Godot production does not treat an incomplete inventory as engine failure', async () => {
  let calls = 0;
  const events = [];
  const result = await runGodotProductionBuild({
    files: [...root, scene],
    emit: row => events.push(row),
    executeProbe: async () => {
      calls++;
      return { exitCode: 2, stdout: JSON.stringify({
        schema: 'nyaninja/godot-toolchain-observation/v1',
        status: 'not_run', reason: 'GODOT_HEADLESS_NOT_INSTALLED'
      }) };
    }
  });
  assert.equal(calls, 1);
  assert.equal(result.reason, 'GODOT_HEADLESS_NOT_INSTALLED');
  assert.equal(result.resourceGraph.status, 'inconclusive');
  assert.deepEqual(result.resourceGraph.missingConfirmed, []);
  assert.ok(events.some(e => e.type === 'build.godot_resource_graph_observed' && e.unresolvedCount === 2));
});
