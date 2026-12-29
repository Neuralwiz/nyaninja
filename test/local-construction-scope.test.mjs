import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createLocalBlenderRunner } from '../src/adapters/blender/local-blender-runner.mjs';
import { createApplicationBridgeTools } from '../src/core/application-bridge-tools.mjs';
import { validateToolArguments } from '../src/core/tool-registry.mjs';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const scriptPath = path.join(repoRoot, 'src/core/blender-bridge.py');
const blenderAvailable = await createLocalBlenderRunner({ workspace: tmpdir(), scriptPath })
  .observe().then(observation => observation.blenderAvailable === true).catch(() => false);

test('scoped local edits commit only inside their region and roll back isolated scripts', { skip: !blenderAvailable }, async () => {
  const workspace = await mkdtemp(path.join(tmpdir(), 'nyaninja-scope-'));
  try {
    const localBlender = createLocalBlenderRunner({ workspace, scriptPath });
    const tools = Object.fromEntries(createApplicationBridgeTools({
      localBlender, projectId: 'scope',
      getMissionRunFence: () => ({ projectId: 'scope', missionId: 'mission-scope', runId: 'run-scope', attemptId: 'attempt-1' })
    }).map(tool => [tool.name, tool]));
    const invoke = input => {
      const args = { applicationId: 'blender', ...input };
      assert.equal(validateToolArguments(tools.application_invoke.inputSchema, args).ok, true);
      return tools.application_invoke.execute(args);
    };
    const built = await invoke({ resetScene: true, operations: [
      { op: 'add_sdf_mesh', args: { name: 'Body', resolution: 20, primitives: [{ kind: 'sphere', center: [0, 0, 0.5], radius: 0.5 }] } },
      { op: 'add_material', args: { name: 'Stone', object: 'Body', color: [0.5, 0.5, 0.5] } },
      { op: 'add_primitive', args: { kind: 'cube', name: 'Keeper', location: [2, 0, 0.2], scale: [0.2, 0.2, 0.2] } }
    ] });
    assert.equal(built.status, 'ok', JSON.stringify(built).slice(0, 400));
    const keeper = built.observation.objects.find(item => item.name === 'Keeper').meshIdentity;
    const region = { center: [0, 0, 1], radius: 0.3 };
    const changeScope = { objects: ['Body'], region, preserve: ['topology', 'materials', 'placement'] };

    const edited = await invoke({ changeScope, operations: [
      { op: 'deform_region', args: { name: 'Body', ...region, mode: 'refine', cuts: 1 } },
      { op: 'deform_region', args: { name: 'Body', ...region, mode: 'noise', amount: 0.02, frequency: 20, octaves: 3, seed: 4 } },
      { op: 'deform_region', args: { name: 'Body', ...region, mode: 'inflate', amount: 0.03 } },
      { op: 'deform_region', args: { name: 'Body', ...region, mode: 'smooth', amount: 0.3 } },
      { op: 'deform_region', args: { name: 'Body', ...region, mode: 'scale', factor: [1.1, 1.1, 1] } }
    ] });
    assert.equal(edited.status, 'ok', JSON.stringify(edited).slice(0, 800));
    assert.equal(edited.changeScope.status, 'preserved');
    assert.deepEqual(edited.changeScope.changed, ['Body']);
    const [refined, ...moved] = edited.operationResults.map(item => item.output);
    assert.ok(refined.verticesAfter > refined.verticesBefore);
    for (const item of moved) assert.ok(item.movedVertices > 0, JSON.stringify(item));
    assert.equal(edited.observation.objects.find(item => item.name === 'Keeper').meshIdentity, keeper);

    const scriptFile = 'assets/application/scripts/spill.py';
    const spilled = await invoke({ changeScope, operations: [{ op: 'run_isolated_script', args: {
      path: scriptFile,
      source: 'bpy.data.objects["Keeper"].location.x += 1\nbpy.data.objects["Body"].data.vertices[0].co.x += 0.0\n'
    } }] });
    assert.equal(spilled.status, 'rolled_back', JSON.stringify(spilled).slice(0, 600));
    assert.equal(spilled.reason, 'CHANGE_SCOPE_VIOLATED');
    assert.equal(spilled.changeScope.violations[0].object, 'Keeper');
    assert.equal(spilled.sceneDigest, edited.sceneDigest);
    assert.equal(await localBlender.readBytes(scriptFile), null);

    const outside = await invoke({ changeScope, operations: [
      { op: 'deform_region', args: { name: 'Body', center: [0, 0, 0], radius: 0.3, mode: 'inflate', amount: 0.05 } }
    ] });
    assert.equal(outside.status, 'rolled_back');
    assert.equal(outside.changeScope.violations[0].reason, 'OUTSIDE_REGION');

    const scripted = await invoke({ changeScope, operations: [{ op: 'run_isolated_script', args: {
      path: 'assets/application/scripts/local.py',
      source: 'result = geom.edit_region(bpy.data.objects["Body"], (0, 0, 1), 0.3, lambda p, n, w: p + n * (0.01 * w)[:, None])\n'
    } }] });
    assert.equal(scripted.status, 'ok', JSON.stringify(scripted).slice(0, 800));
    assert.ok(scripted.operationResults[0].output.result.movedVertices > 0);
    assert.ok(await localBlender.readBytes('assets/application/scripts/local.py'));
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});
