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

const openShell = extraVertex => ({
  op: 'add_mesh',
  args: {
    name: 'Shell',
    vertices: extraVertex
      ? [[0, 0, 0.4], [1, 0, 0.4], [0.5, 1, 0.4], [0.5, -1, 0.4], [0.5, 0, 1.2], [0.5, 0.2, 0.7]]
      : [[0, 0, 0.4], [1, 0, 0.4], [0.5, 1, 0.4], [0.5, -1, 0.4], [0.5, 0, 1.2]],
    faces: [[0, 1, 2], [1, 0, 3], [0, 1, 4]]
  }
});

test('scripted Operator escalates from persistent measured defects without a named method in the prompt', { skip: !blenderAvailable }, async () => {
  const context = { coordinator: localCoordinator(), execution: await localExecution({ blender: true }), sandbox: localRepairSandbox() };
  const message = 'Build a 3D model in Blender of a closed shell.';
  assert.equal(METHOD_NAMES.test(message), false);
  try {
    const run = await runFixtureChat({
      ...context,
      missionId: 'geometry-method-escalation-1',
      connectingIp: '198.51.100.94',
      maxSteps: 5,
      message,
      decide: ({ step, input }) => {
        if (step === 1) {
          return invoke([openShell(false), { op: 'analyze_topology', args: { name: 'Shell' } }], { resetScene: true });
        }
        if (step === 2) {
          return invoke([openShell(true), { op: 'analyze_topology', args: { name: 'Shell' } }], { resetScene: true });
        }
        const evidence = evidenceOf(input);
        if (step === 3) {
          assert.match(evidence, /DEFECT_PERSISTS_ACROSS_SAMPLING/);
          assert.equal(/Surface Nets|dual contouring/i.test(evidence), false);
          return invoke([
            { op: 'unify_manifold', args: { name: 'Shell', voxelSize: 0.08 } },
            { op: 'analyze_topology', args: { name: 'Shell' } }
          ]);
        }
        return null;
      }
    });
    const measures = run.receipts.filter(row => row.kind === 'tool' && row.name === 'application_invoke' && row.output?.status === 'ok');
    const first = measures[0]?.output?.operationResults?.find(item => item.op === 'analyze_topology')?.output;
    const second = measures[1]?.output?.operationResults?.find(item => item.op === 'analyze_topology')?.output;
    const repaired = measures[2]?.output?.operationResults?.find(item => item.op === 'analyze_topology')?.output;
    assert.ok(first?.nonManifoldEdges > 0, JSON.stringify(first));
    assert.ok(second?.nonManifoldEdges > 0, JSON.stringify(second));
    assert.notEqual(first.vertices, second.vertices);
    assert.equal(repaired?.nonManifoldEdges, 0, JSON.stringify(repaired));
    assert.equal(repaired?.closed, true);
    const prompt = JSON.stringify(run.inputs[0]);
    assert.equal(METHOD_NAMES.test(message), false);
    assert.equal(/Surface Nets|dual contouring/i.test(prompt), false);
  } finally {
    context.execution.cleanup();
  }
});
