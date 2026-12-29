import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createLocalBlenderRunner } from '../src/adapters/blender/local-blender-runner.mjs';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const scriptPath = path.join(repoRoot, 'src/core/blender-bridge.py');
const blenderAvailable = await createLocalBlenderRunner({ workspace: tmpdir(), scriptPath })
  .observe().then(observation => observation.blenderAvailable === true).catch(() => false);

const graph = {
  nodes: [
    { id: 'coord', type: 'coordinates' },
    { id: 'noise', type: 'noise', inputs: { Vector: '@coord.Object', Scale: 6, Detail: 6 } },
    { id: 'geo', type: 'geometry' },
    { id: 'axis', type: 'separate_xyz', inputs: { Vector: '@geo.Normal' } },
    { id: 'mask', type: 'attribute', props: { attribute_name: 'mask' } },
    { id: 'blend', type: 'math', props: { operation: 'MULTIPLY' }, inputs: { Value: '@noise.Fac', 'Value#1': '@mask.Fac' } },
    { id: 'color', type: 'ramp', inputs: { Fac: '@blend' }, stops: [[0, [0.1, 0.05, 0.02]], [0.6, [0.8, 0.5, 0.2]]] },
    { id: 'rough', type: 'map_range', inputs: { Value: '@axis.Z', 'From Min': -1, 'To Min': 0.2, 'To Max': 0.9 } },
    { id: 'bump', type: 'bump', inputs: { Height: '@noise.Fac', Strength: 0.6 } }
  ],
  surface: { baseColor: '@color.Color', roughness: '@rough', metallic: '@mask.Fac', normal: '@bump' }
};

function glbJson(bytes) {
  const length = bytes.readUInt32LE(12);
  return JSON.parse(bytes.subarray(20, 20 + length).toString('utf8'));
}

test('authored shader graphs bake PBR channels that survive GLB export and reimport', { skip: !blenderAvailable }, async () => {
  const workspace = await mkdtemp(path.join(tmpdir(), 'nyaninja-material-'));
  try {
    const runner = createLocalBlenderRunner({ workspace, scriptPath });
    const ran = await runner.run({
      schema: 'nyaninja/blender-bridge-request/v1', resetScene: true,
      operations: [
        { op: 'add_primitive', args: { kind: 'uv_sphere', name: 'Body' } },
        { op: 'uv_unwrap', args: { name: 'Body', method: 'smart' } },
        { op: 'run_isolated_script', args: { path: 'assets/application/scripts/mask.py',
          source: 'o = bpy.data.objects["Body"]\ngeom.write_attribute(o, "mask", [max(0.0, min(1.0, v.co.z + 0.5)) for v in o.data.vertices])\n' } },
        { op: 'add_material', args: { name: 'Authored', object: 'Body', graph, bake: true, bakeSize: 128 } },
        { op: 'export_glb', args: { path: 'assets/application/export.glb' } }
      ]
    });
    assert.equal(ran.status, 'ok', ran.diagnostic);
    const bake = ran.result.receipts.find(item => item.op === 'add_material').output.bake;
    assert.equal(bake.baked, true, JSON.stringify(bake));
    assert.deepEqual(bake.channels, ['baseColor', 'metalRough', 'normal']);
    const gltf = glbJson(await runner.readBytes('assets/application/export.glb'));
    const material = gltf.materials[0];
    assert.ok(material.pbrMetallicRoughness.baseColorTexture, JSON.stringify(material));
    assert.ok(material.pbrMetallicRoughness.metallicRoughnessTexture, JSON.stringify(material));
    assert.ok(material.normalTexture, JSON.stringify(material));

    const back = await runner.run({
      schema: 'nyaninja/blender-bridge-request/v1', resetScene: true,
      operations: [
        { op: 'import_mesh', args: { path: 'assets/application/export.glb' } },
        { op: 'run_isolated_script', args: { path: 'assets/application/scripts/check.py', source: [
          'images = [i for i in bpy.data.images if i.size[0] > 0]',
          'spreads = []',
          'for i in images:',
          '    px = numpy.zeros(i.size[0] * i.size[1] * 4, dtype=numpy.float32)',
          '    i.pixels.foreach_get(px)',
          '    px = px.reshape(-1, 4)',
          '    spreads.append(float(px[:, :3].std(axis=0).max()))',
          'result = {"images": len(images), "spreads": spreads, "names": [i.name for i in images]}'
        ].join('\n') } }
      ]
    });
    assert.equal(back.status, 'ok', back.terminal?.stderr);
    const check = back.result.receipts[1].output.result;
    assert.equal(check.images, 3);
    assert.ok(check.spreads.every(value => value > 0.01), JSON.stringify(check));
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});

test('regional materials and invalid shader graphs are handled explicitly', { skip: !blenderAvailable }, async () => {
  const workspace = await mkdtemp(path.join(tmpdir(), 'nyaninja-material-region-'));
  try {
    const runner = createLocalBlenderRunner({ workspace, scriptPath });
    const ran = await runner.run({
      schema: 'nyaninja/blender-bridge-request/v1', resetScene: true,
      operations: [
        { op: 'add_primitive', args: { kind: 'uv_sphere', name: 'Body' } },
        { op: 'add_material', args: { name: 'Base', object: 'Body', color: [0.5, 0.5, 0.5] } },
        { op: 'add_material', args: { name: 'Patch', object: 'Body', color: [1, 0, 0], region: { center: [0, 0, 1], radius: 0.5 } } }
      ]
    });
    assert.equal(ran.status, 'ok', ran.diagnostic);
    assert.ok(ran.result.receipts[2].output.regionFaces > 0);
    assert.deepEqual(ran.result.observation.objects[0].materials, ['Base', 'Patch']);
    const bad = await runner.run({
      schema: 'nyaninja/blender-bridge-request/v1', resetScene: true,
      operations: [{ op: 'add_material', args: { name: 'Bad', graph: { nodes: [{ id: 'x', type: 'script' }] } } }]
    });
    assert.equal(bad.status, 'failed');
    assert.match(bad.terminal.stdout + bad.terminal.stderr, /BLENDER_SHADER_GRAPH_INVALID/);
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});
