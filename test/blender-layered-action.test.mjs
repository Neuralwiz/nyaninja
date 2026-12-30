import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createLocalBlenderRunner } from '../src/adapters/blender/local-blender-runner.mjs';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const blenderAvailable = await createLocalBlenderRunner({
  workspace: tmpdir(),
  scriptPath: path.join(repoRoot, 'src/core/blender-bridge.py')
}).observe().then(observation => observation.blenderAvailable === true).catch(() => false);

test('Blender bridge reads animation curves through the layered-action helper', async () => {
  const source = await readFile(path.join(repoRoot, 'src/core/blender-bridge.py'), 'utf8');
  assert.match(source, /def action_fcurves\(action\):/);
  assert.equal(source.includes('action.fcurves'), false);
  assert.match(source, /channelbags/);
});

test('measure_geometry succeeds after a rigged Idle action on this Blender', { skip: !blenderAvailable }, async () => {
  const workspace = await mkdtemp(path.join(tmpdir(), 'nyaninja-layered-action-'));
  try {
    const runner = createLocalBlenderRunner({
      workspace,
      scriptPath: path.join(repoRoot, 'src/core/blender-bridge.py')
    });
    const built = await runner.run({
      schema: 'nyaninja/blender-bridge-request/v1',
      resetScene: true,
      operations: [
        { op: 'reset_scene', args: {} },
        { op: 'add_primitive', args: { kind: 'cube', name: 'Body', location: [0, 0, 0.6], scale: [0.7, 0.45, 0.9] } },
        { op: 'add_armature', args: {
          name: 'Rig',
          bones: [
            { name: 'root', head: [0, 0, 0.1], tail: [0, 0, 0.7] },
            { name: 'spine', parent: 'root', head: [0, 0, 0.7], tail: [0, 0, 1.15] }
          ]
        } },
        { op: 'bind_mesh', args: { mesh: 'Body', armature: 'Rig' } },
        { op: 'add_action', args: {
          armature: 'Rig',
          name: 'Idle',
          keyframes: [
            { bone: 'spine', frame: 1, rotation: [0, 0, 0] },
            { bone: 'spine', frame: 12, rotation: [0.18, 0, 0.05] },
            { bone: 'spine', frame: 24, rotation: [0, 0, 0] }
          ]
        } },
        { op: 'measure_geometry', args: {} }
      ]
    }, { timeoutMs: 120000 });
    assert.equal(built.status, 'ok', JSON.stringify(built).slice(0, 800));
    const measured = built.result?.receipts?.findLast(item => item.op === 'measure_geometry')?.output;
    assert.ok(measured, 'measure_geometry receipt missing');
    const idle = (built.result?.observation?.actions ?? measured.actions ?? [])
      .find(action => action.name === 'Idle');
    if (idle) assert.ok(idle.fcurves > 0);
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});
