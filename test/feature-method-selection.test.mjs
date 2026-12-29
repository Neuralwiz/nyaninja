import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { createLocalBlenderRunner } from '../src/adapters/blender/local-blender-runner.mjs';
import {
  localCoordinator, localExecution, localRepairSandbox, repoRoot, runFixtureChat
} from './support/algorithm-chat-harness.mjs';

const blenderAvailable = await createLocalBlenderRunner({
  workspace: '/tmp', scriptPath: path.join(repoRoot, 'src/core/blender-bridge.py')
}).observe().then(observation => observation.blenderAvailable === true).catch(() => false);

const invoke = (operations, extra = {}) => ({ name: 'application_invoke', args: { applicationId: 'blender', operations, ...extra } });
const evidenceOf = input => String((input ?? []).find(entry => String(entry?.content ?? '').startsWith('CURRENT PROJECT EVIDENCE'))?.content ?? '');
const METHOD_NAMES = /surface nets|dual contouring|marching cubes|manifold extraction/i;

const cup = [
  { kind: 'box', center: [0, 0, 0.3], halfExtents: [0.4, 0.3, 0.25] },
  { kind: 'box', center: [0, 0, 0.34], halfExtents: [0.38, 0.28, 0.25], mode: 'subtract' }
];

test('scripted Operator sees measured feature loss and can rebuild without a named method', { skip: !blenderAvailable }, async () => {
  const context = { coordinator: localCoordinator(), execution: await localExecution({ blender: true }), sandbox: localRepairSandbox() };
  const message = 'Build a 3D model in Blender of a closed thin-walled cup.';
  assert.equal(METHOD_NAMES.test(message), false);
  try {
    const run = await runFixtureChat({
      ...context,
      missionId: 'geometry-feature-escalation-1',
      connectingIp: '198.51.100.95',
      maxSteps: 6,
      message,
      decide: ({ step, input }) => {
        if (step === 1) {
          return invoke([
            { op: 'add_sdf_mesh', args: { name: 'Body', resolution: 24, smoothK: 0, maxVertices: 6000, primitives: cup } }
          ], { resetScene: true });
        }
        if (step === 2) {
          return invoke([
            { op: 'run_isolated_script', args: {
              path: 'assets/application/scripts/remove-inner-walls.py',
              source: [
                'import bmesh',
                'obj = bpy.data.objects["Body"]',
                'bm = bmesh.new()',
                'bm.from_mesh(obj.data)',
                'remove = [face for face in bm.faces if abs(face.calc_center_median().x) < 0.39 and abs(face.calc_center_median().y) < 0.29 and face.calc_center_median().z > 0.08]',
                'bmesh.ops.delete(bm, geom=remove, context="FACES")',
                'bm.to_mesh(obj.data)',
                'bm.free()',
                'obj.data.update()',
                'result = {"removedFaces": len(remove)}'
              ].join('\n')
            } },
            { op: 'measure_coverage', args: { name: 'Body', tolerance: 0.01 } },
            { op: 'measure_features', args: { name: 'Body' } }
          ]);
        }
        const evidence = evidenceOf(input);
        if (step === 3) {
          assert.match(evidence, /FEATURE_LOSS_MEASURED|COVERAGE_MISS/);
          assert.equal(/Surface Nets|dual contouring/i.test(evidence), false);
          return invoke([
            { op: 'add_sdf_mesh', args: { name: 'Body', resolution: 24, smoothK: 0, maxVertices: 6000, primitives: cup } },
            { op: 'measure_features', args: { name: 'Body' } }
          ], { resetScene: true });
        }
        return null;
      }
    });
    const measures = run.receipts.filter(row => row.kind === 'tool' && row.name === 'application_invoke' && row.output?.status === 'ok');
    const built = measures[0]?.output?.operationResults?.find(item => item.op === 'add_sdf_mesh')?.output;
    const damaged = measures[1]?.output?.operationResults?.find(item => item.op === 'measure_features')?.output;
    const repaired = measures[2]?.output?.operationResults?.find(item => item.op === 'measure_features')?.output;
    assert.equal(built?.closed, true, JSON.stringify(built));
    assert.equal(built?.featureReport?.preserved, true, JSON.stringify(built?.featureReport));
    assert.equal(damaged?.featureReport?.preserved, false, JSON.stringify(damaged?.featureReport));
    assert.ok((damaged?.featureReport?.lostFeatures ?? []).length > 0, JSON.stringify(damaged?.featureReport));
    assert.equal(repaired?.featureReport?.preserved, true, JSON.stringify(repaired?.featureReport));
    const prompt = JSON.stringify(run.inputs[0]);
    assert.equal(METHOD_NAMES.test(message), false);
    assert.equal(/Surface Nets|dual contouring/i.test(prompt), false);
  } finally {
    context.execution.cleanup();
  }
});
