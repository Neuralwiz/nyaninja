/** Run after blender:zero-credit using its unmodified master in a temporary workspace. */
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, cp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createApplicationBridgeTools } from '../src/core/application-bridge-tools.mjs';
import { createLocalBlenderRunner } from '../src/adapters/blender/local-blender-runner.mjs';
import { creativeRealityFeedback } from '../src/core/creative-reality-feedback.mjs';

const workspace = await mkdtemp(path.join(tmpdir(), 'nn-plant-'));
try {
  const root = process.env.NYANINJA_BLENDER_ARTIFACT_DIR || '/opt/cursor/artifacts/zero-credit-blender';
  const master = path.join(workspace, 'assets/application/scene.blend');
  await mkdir(path.dirname(master), { recursive: true });
  await cp(path.join(root, 'scene.blend'), master);
  const localBlender = createLocalBlenderRunner({ workspace,
    scriptPath: fileURLToPath(new URL('../src/core/blender-bridge.py', import.meta.url)) });
  const tools = Object.fromEntries(createApplicationBridgeTools({ projectId: 'offline-plant', localBlender })
    .map(tool => [tool.name, tool]));
  const args = { armature: 'Rig', groundObject: 'Support', contactPoints: [{ bone: 'root', endpoint: 'head' }] };
  const window = { frameStart: 1, frameEnd: 8 };
  const created = await tools.application_invoke.execute({ applicationId: 'blender', operations: [
    { op: 'add_primitive', args: { kind: 'plane', name: 'Support', location: [0, 0, 0.1] } },
    { op: 'add_action', args: { armature: 'Rig', name: 'SlideTest', keyframes: [
      { bone: 'root', frame: 1, location: [0, 0, 0] },
      { bone: 'root', frame: 8, location: [0.35, 0, 0] }
    ] } },
    { op: 'sample_motion', args: { ...args, ...window, plantTrial: true } }
  ] });
  assert.equal(created.status, 'ok', created.diagnostic);
  assert.equal(created.motionSamples[0].plantTrial.driftReduced, true);
  const before = await readFile(master);
  const tool = tools.application_visual_observe;
  const output = await tool.execute({ ...args, views: ['front'], plantWindow: window });
  assert.equal(output.status, 'ok', output.diagnostic);
  assert.equal(output.plantTrial.applied, false);
  assert.equal(output.plantTrial.action, 'SlideTest');
  assert.equal(output.plantTrial.after.contactFrames, 8);
  assert.ok(output.plantTrial.after.maxDrift < 1e-5);
  assert.equal(output.hypotheses[0].status, 'rejected');
  assert.equal(output.hypotheses[0].intervention, null);
  assert.equal(output.repair.operations.some(op => op.op === 'add_action'), false);
  const summary = tool.toModelOutput({ output })[0].text;
  assert.ok(summary.includes('TRIAL_REGRESSION'));
  const receipt = tool.toReceiptOutput({ output });
  const feedback = creativeRealityFeedback([{ kind: 'tool', name: tool.name, status: 'ok', output: receipt }]);
  assert.equal(feedback.next, 'reject_plant_trial');
  assert.equal(feedback.visualQuality, 'not_run');
  assert.ok(before.equals(await readFile(master)));
  console.log(JSON.stringify({ trial: output.plantTrial, next: feedback.next, masterUnchanged: true }));
} finally {
  await rm(workspace, { recursive: true, force: true });
}
