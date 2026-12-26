/** Offline end-to-end discovery -> trial -> receipt -> feedback. No model or project writes outside tmp. */
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createApplicationBridgeTools } from '../src/core/application-bridge-tools.mjs';
import { createLocalBlenderRunner } from '../src/adapters/blender/local-blender-runner.mjs';
import { creativeRealityFeedback } from '../src/core/creative-reality-feedback.mjs';

const workspace = await mkdtemp(path.join(tmpdir(), 'nn-ik-'));
try {
  const localBlender = createLocalBlenderRunner({ workspace,
    scriptPath: fileURLToPath(new URL('../src/core/blender-bridge.py', import.meta.url)) });
  const tools = Object.fromEntries(createApplicationBridgeTools({ projectId: 'offline-ik', localBlender })
    .map(t => [t.name, t]));
  const args = { armature: 'Crawler', groundObject: 'Deck' };
  const created = await tools.application_invoke.execute({ applicationId: 'blender', resetScene: true, operations: [
    { op: 'add_primitive', args: { kind: 'plane', name: args.groundObject, scale: [2, 2, 1] } },
    { op: 'add_armature', args: { name: args.armature, bones: [
      { name: 'Base', head: [0, 0, 1.4], tail: [0, 0, 1.6] },
      { name: 'A', parent: 'Base', head: [0, 0, 1.6], tail: [0.6, 0, 0.8] },
      { name: 'B', parent: 'A', head: [0.6, 0, 0.8], tail: [0, 0, 0] },
      { name: 'Sensor', parent: 'Base', head: [0, 0, 1.6], tail: [0, 0.4, 1.8] }
    ] } },
    { op: 'add_action', args: { armature: args.armature, name: 'Transfer', keyframes: [
      { bone: 'Base', frame: 1, location: [0, 0, 0] }, { bone: 'Base', frame: 12, location: [0.06, 0, 0] }
    ] } },
    { op: 'sample_motion', args: { ...args, discoverContacts: true } }
  ] });
  assert.equal(created.status, 'ok', created.diagnostic);
  assert.equal(created.motionSamples[0].supportDiscovery.total, 1);
  const master = path.join(workspace, 'assets/application/scene.blend');
  const before = await readFile(master);
  const tool = tools.application_visual_observe;
  async function observe(params) {
    const output = await tool.execute({ ...args, views: ['front'], ...params });
    assert.equal(output.status, 'ok', output.diagnostic);
    const receipt = tool.toReceiptOutput({ output });
    const feedback = creativeRealityFeedback([{ kind: 'tool', name: tool.name, status: 'ok', output: receipt }]);
    return { output, feedback };
  }
  const found = await observe({ discoverContacts: true });
  assert.equal(found.feedback.next, 'review_support_intent');
  const [{ bone, endpoint, frameStart, frameEnd }] = found.feedback.supportWindows;
  assert.equal(bone, 'B');
  // The fixture explicitly requires the support to stay planted throughout.
  const { output, feedback } = await observe({ contactPoints: [{ bone, endpoint }],
    plantWindow: { solver: 'two_bone', frameStart, frameEnd } });
  assert.equal(output.plantTrial.applied, false);
  assert.equal(output.plantTrial.after.contactFrames, 12);
  assert.ok(output.plantTrial.after.maxDrift < 1e-5);
  assert.equal(output.hypotheses[0].status, 'measured_only');
  assert.equal(feedback.next, 'review_plant_boundaries_and_other_joints');
  assert.ok(before.equals(await readFile(master)));
  console.log(JSON.stringify({ trial: output.plantTrial, next: feedback.next, masterUnchanged: true }));
} finally {
  await rm(workspace, { recursive: true, force: true });
}
