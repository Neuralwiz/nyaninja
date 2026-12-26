/**
 * Local Blender fixture runner for the plant algorithm benchmark.
 * Core evaluation stays independent of this adapter.
 */
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { fail, sha256Text } from '../../core/capability-identity.mjs';
import { createApplicationBridgeTools } from '../../core/application-bridge-tools.mjs';
import { createLocalBlenderRunner } from './local-blender-runner.mjs';

const SCRIPT = fileURLToPath(new URL('../../core/blender-bridge.py', import.meta.url));

export async function runBlenderPlantFixture(fixture, solver) {
  const workspace = await mkdtemp(path.join(tmpdir(), 'nn-plant-algo-'));
  try {
    const localBlender = createLocalBlenderRunner({ workspace, scriptPath: SCRIPT });
    const observed = await localBlender.observe();
    if (!observed?.blenderAvailable) {
      return { status: 'not_run', reason: 'BLENDER_UNAVAILABLE' };
    }
    const tools = Object.fromEntries(createApplicationBridgeTools({
      projectId: 'algorithm-plant', localBlender
    }).map(tool => [tool.name, tool]));
    const created = await tools.application_invoke.execute({
      applicationId: 'blender',
      resetScene: true,
      operations: fixture.operations
    });
    if (created.status !== 'ok') fail('PLANT_FIXTURE_CREATE_FAILED');
    const master = path.join(workspace, 'assets/application/scene.blend');
    if (fixture.objectSlide || fixture.connectedChain) {
      const script = path.join(workspace, 'object-slide.py');
      await writeFile(script, [
        'import bpy',
        'rig = bpy.data.objects[' + JSON.stringify(fixture.armature) + ']',
        fixture.connectedChain ? 'bpy.context.view_layer.objects.active = rig' : '',
        fixture.connectedChain ? 'bpy.ops.object.mode_set(mode="EDIT")' : '',
        fixture.connectedChain ? 'rig.data.edit_bones[' + JSON.stringify(fixture.contact.bone) + '].use_connect = True' : '',
        fixture.connectedChain ? 'bpy.ops.object.mode_set(mode="OBJECT")' : '',
        'for frame, amount in ((1, 0.0), (' + fixture.frameEnd + ', ' + (fixture.objectSlide ?? 0) + ')):',
        '    rig.location = (amount, 0.0, 0.0)',
        '    rig.keyframe_insert(data_path="location", frame=frame)',
        'bpy.ops.wm.save_mainfile()'
      ].filter(Boolean).join('\n'));
      const slid = spawnSync('blender', ['--background', '--factory-startup', '--python-exit-code', '1', master, '--python', script], {
        encoding: 'utf8', timeout: 60_000
      });
      if (slid.status !== 0) fail('PLANT_OBJECT_SLIDE_FAILED');
    }
    const before = await readFile(master);
    const started = Date.now();
    const output = await tools.application_visual_observe.execute({
      armature: fixture.armature,
      groundObject: fixture.groundObject,
      contactPoints: [fixture.contact],
      views: ['front'],
      plantWindow: { solver, frameStart: fixture.frameStart, frameEnd: fixture.frameEnd }
    });
    const runtimeMs = Date.now() - started;
    const after = await readFile(master);
    return {
      status: output.status === 'ok' ? 'measured' : 'failed',
      trial: output.plantTrial ?? null,
      beforeDigest: sha256Text(before),
      afterDigest: sha256Text(after),
      runtimeMs,
      diagnostic: output.diagnostic ?? null
    };
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
}
