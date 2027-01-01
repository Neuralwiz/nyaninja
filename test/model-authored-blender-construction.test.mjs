import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createLocalBlenderRunner } from '../src/adapters/blender/local-blender-runner.mjs';
import { createApplicationBridgeTools } from '../src/core/application-bridge-tools.mjs';
import { blenderOperationCatalog, blenderOperationExample, validateIsolatedScriptArgs } from '../src/core/blender-operations.mjs';
import { proposeTargetedRepairs, groundVisualDefects } from '../src/core/creative-visual-repair.mjs';
import {
  composeAdaptiveResourcePlan,
  isBoundedSourceInspectRequest
} from '../src/runner/chat-policy.mjs';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const blenderAvailable = await createLocalBlenderRunner({
  workspace: tmpdir(),
  scriptPath: path.join(repoRoot, 'src/core/blender-bridge.py')
}).observe().then(observation => observation.blenderAvailable === true).catch(() => false);

const AUTHORED = Object.freeze([
  { op: 'reset_scene', args: {} },
  { op: 'add_primitive', args: { kind: 'cube', name: 'Hull', location: [0, 0, 0.35], scale: [0.7, 0.28, 0.18] } },
  { op: 'add_loft', args: { name: 'Canopy', profiles: [
    [[-0.28, -0.16, 0.52], [0.28, -0.16, 0.52], [0.28, 0.16, 0.52], [-0.28, 0.16, 0.52]],
    [[-0.16, -0.1, 0.86], [0.16, -0.1, 0.86], [0.16, 0.1, 0.86], [-0.16, 0.1, 0.86]]
  ] } },
  { op: 'bevel', args: { name: 'Hull', width: 0.02, segments: 2 } },
  { op: 'add_material', args: { name: 'Paint', object: 'Hull', color: [0.18, 0.42, 0.62], roughness: 0.28, metallic: 0.35 } },
  { op: 'add_material', args: { name: 'Glass', object: 'Canopy', color: [0.62, 0.78, 0.86], roughness: 0.08, transmission: 0.7 } },
  { op: 'add_camera', args: { name: 'Camera', location: [3.1, -3.3, 1.7], lookAt: [0, 0, 0.45] } },
  { op: 'add_light', args: { name: 'Key', kind: 'AREA', location: [2.6, -2.1, 2.9], energy: 1100 } },
  { op: 'render_views', args: { views: ['hero', 'front', 'side'], quality: 'preview', width: 256, height: 256, samples: 8 } },
  { op: 'export_glb', args: { path: 'assets/application/export.glb' } },
  { op: 'save_blend', args: { path: 'assets/application/scene.blend' } }
]);

test('catalog and repair no longer force vault, lantern or brown bark defaults', () => {
  const catalog = blenderOperationCatalog();
  assert.equal(catalog.argumentHints.apply_surface_material.args.style.includes('ground'), true);
  assert.equal(catalog.example.operations[0].op, 'add_primitive');
  assert.equal(catalog.example.operations.some(item => item.op === 'add_chain' || item.op === 'add_suspended_payload'), false);
  assert.match(catalog.note, /planning metadata only/);
  assert.doesNotMatch(catalog.note, /skeleton\/chain\/payload/);
  assert.equal(blenderOperationExample().operations.some(item => item.args?.style === 'organic_fissured'), false);
  const observation = {
    sceneDigest: 'b'.repeat(64), workspaceRevision: 1,
    objects: [{ name: 'Hull', type: 'MESH', materials: ['Paint'], scale: [1, 1, 1] }]
  };
  const grounded = groundVisualDefects({
    defects: [{ kind: 'flat_surface_response', object: 'Hull', view: 'front' }],
    observation, workspaceRevision: 1
  });
  const repair = proposeTargetedRepairs({ grounded, observation });
  assert.equal(repair.operations.some(item => item.op === 'apply_surface_material' && item.args?.style === 'organic_fissured'), false);
  assert.equal(repair.operations.length, 0);
  assert.ok(repair.investigations.some(item => item.kind === 'flat_surface_response' && item.object === 'Hull' && item.preserveUnaffected === true));
});

test('authored operations win over discovered composition and isolated scripts stay sandboxed', async () => {
  const requests = [];
  const invoke = createApplicationBridgeTools({
    missionRequirements: 'Build a walking tree with hanging lanterns.',
    localBlender: {
      async run(request) {
        requests.push(request);
        return { status: 'failed', reason: 'STOP_AFTER_CAPTURE' };
      }
    }
  }).find(tool => tool.name === 'application_invoke');
  const planned = await invoke.execute({ applicationId: 'blender', useDiscoveredComposition: true });
  assert.equal(planned.status, 'blocked');
  assert.equal(planned.reason, 'BLENDER_PLANNING_COMPOSITION_ONLY');
  assert.equal(requests.length, 0);
  await invoke.execute({
    applicationId: 'blender',
    useDiscoveredComposition: true,
    operations: [
      { op: 'run_isolated_script', args: { path: 'assets/application/scripts/hull.py', source: 'mesh = bpy.data.meshes.new("Hull")\n' } },
      { op: 'export_glb', args: { path: 'assets/application/export.glb' } }
    ]
  });
  assert.equal(requests.length, 1);
  assert.equal(requests[0].operations[0].op, 'run_isolated_script');
  assert.equal(requests[0].operations.some(item => item.op === 'build_skeleton'), false);
  assert.throws(() => validateIsolatedScriptArgs({
    path: 'assets/application/scripts/escape.py',
    source: 'import os\nos.system("id")\n'
  }), /BLENDER_SCRIPT_FORBIDDEN/);
});

test('read-only web URL summaries stay on the full catalog', () => {
  const message = 'Read https://example.com and summarize it. Read-only.';
  assert.equal(isBoundedSourceInspectRequest(message), false);
  assert.equal(composeAdaptiveResourcePlan({ message }).toolScope, 'full');
  assert.equal(isBoundedSourceInspectRequest('Inspect GET /health in Neuralwiz/nyaninja and report the production health tag currently served. Use github_inspect_public_source. Do not modify files.'), true);
});

test('model-authored Blender construction writes blend, glb and multi-angle renders', { skip: !blenderAvailable }, async () => {
  const workspace = await mkdtemp(path.join(tmpdir(), 'nyaninja-authored-'));
  try {
    const tools = Object.fromEntries(createApplicationBridgeTools({
      localBlender: createLocalBlenderRunner({
        workspace,
        scriptPath: path.join(repoRoot, 'src/core/blender-bridge.py')
      }),
      projectId: 'authored-blender',
      missionRequirements: 'Build an original compact vehicle hull with a glass canopy.'
    }).map(tool => [tool.name, tool]));
    const constructed = await tools.application_invoke.execute({
      applicationId: 'blender',
      resetScene: true,
      useDiscoveredComposition: true,
      operations: AUTHORED
    });
    assert.equal(constructed.status, 'ok', JSON.stringify(constructed).slice(0, 600));
    assert.match(constructed.blendSha256 ?? constructed.blend?.sha256 ?? '', /^[a-f0-9]{64}$/);
    assert.match(constructed.glb?.sha256 ?? '', /^[a-f0-9]{64}$/);
    const names = (constructed.observation?.objects ?? []).map(item => item.name);
    assert.equal(names.includes('Hull'), true);
    assert.equal(names.includes('Canopy'), true);
    assert.equal(names.includes('Body'), false);
    const renders = constructed.renders ?? [];
    assert.equal(renders.length >= 3, true);
    assert.equal(renders.every(item => item.width >= 256 && item.height >= 256), true);

    await mkdir(path.join(workspace, 'assets/application/scripts'), { recursive: true });
    await writeFile(path.join(workspace, 'assets/application/scripts/fin.py'), [
      'mesh = bpy.data.meshes.new("FinMesh")',
      'obj = bpy.data.objects.new("Fin", mesh)',
      'bpy.context.scene.collection.objects.link(obj)',
      'bm = bmesh.new()',
      'bmesh.ops.create_cube(bm, size=0.18)',
      'bm.to_mesh(mesh)',
      'bm.free()',
      'obj.location = (0.0, 0.0, 1.02)'
    ].join('\n'));
    const scripted = await tools.application_invoke.execute({
      applicationId: 'blender',
      operations: [
        { op: 'run_isolated_script', args: { path: 'assets/application/scripts/fin.py' } },
        { op: 'add_material', args: { name: 'FinPaint', object: 'Fin', color: [0.82, 0.22, 0.16], roughness: 0.4 } },
        { op: 'export_glb', args: { path: 'assets/application/export.glb' } }
      ]
    });
    assert.equal(scripted.status, 'ok', JSON.stringify(scripted).slice(0, 600));
    assert.equal((scripted.observation?.objects ?? []).some(item => item.name === 'Fin'), true);
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});
