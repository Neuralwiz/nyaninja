import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createLocalBlenderRunner } from '../src/adapters/blender/local-blender-runner.mjs';
import { createApplicationBridgeTools } from '../src/core/application-bridge-tools.mjs';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const blenderAvailable = await createLocalBlenderRunner({
  workspace: tmpdir(),
  scriptPath: path.join(repoRoot, 'src/core/blender-bridge.py')
}).observe().then(observation => observation.blenderAvailable === true).catch(() => false);

function toolsFor(workspace) {
  const localBlender = createLocalBlenderRunner({
    workspace,
    scriptPath: path.join(repoRoot, 'src/core/blender-bridge.py')
  });
  return Object.fromEntries(createApplicationBridgeTools({
    localBlender,
    projectId: 'candidate-quality',
    missionRequirements: 'Build a 3D model in Blender of a closed body.',
    getMissionRunFence: () => ({ projectId: 'candidate-quality', missionId: 'mission-quality', runId: 'run-quality', attemptId: 'attempt-1' })
  }).map(tool => [tool.name, tool]));
}

test('isolated SDF trials select by deviation and commit the verified digest', { skip: !blenderAvailable }, async () => {
  const workspace = await mkdtemp(path.join(tmpdir(), 'nyaninja-candidate-quality-'));
  try {
    const tools = toolsFor(workspace);
    const built = await tools.application_invoke.execute({
      applicationId: 'blender',
      resetScene: true,
      operations: [
        { op: 'add_primitive', args: { kind: 'cube', name: 'Base', location: [0, 0, -0.1], scale: [0.8, 0.8, 0.1] } },
        { op: 'add_camera', args: { name: 'Camera', location: [3, -3, 1.8], lookAt: [0, 0, 0.5] } },
        { op: 'add_light', args: { name: 'Sun', kind: 'SUN', location: [4, -2, 5] } }
      ]
    });
    assert.equal(built.status, 'ok', JSON.stringify(built).slice(0, 400));

    const chosen = await tools.application_invoke.execute({
      applicationId: 'blender',
      operations: [{
        op: 'add_sdf_mesh',
        args: {
          name: 'Body', resolution: '$resolution', smoothK: 0, tolerance: 0.02, maxVertices: 2500,
          primitives: [{ kind: 'sphere', center: [0, 0, 0.5], radius: 0.45 }]
        }
      }],
      experiment: {
        candidates: [
          { id: 'coarse', parameters: { resolution: 12 } },
          { id: 'fine', parameters: { resolution: 24 } }
        ],
        objective: { metric: 'deviation:Body:p95', direction: 'minimize' },
        invariants: [
          { metric: 'topology:Body:closed', op: 'eq', value: 1 },
          { metric: 'topology:Body:nonManifoldEdges', op: 'eq', value: 0 }
        ],
        tieBreakers: [
          { metric: 'cost:Body:vertices', direction: 'minimize' },
          { metric: 'cost:Body:peakMemoryBytes', direction: 'minimize' }
        ]
      }
    });
    assert.equal(chosen.status, 'ok', JSON.stringify(chosen).slice(0, 800));
    assert.equal(chosen.experiment.selected, 'fine', JSON.stringify(chosen.experiment));
    const coarse = chosen.experiment.candidates.find(item => item.id === 'coarse');
    const fine = chosen.experiment.candidates.find(item => item.id === 'fine');
    assert.equal(coarse.feasible, true, JSON.stringify(coarse));
    assert.equal(fine.feasible, true, JSON.stringify(fine));
    assert.ok(fine.metrics['deviation:Body:p95'] <= coarse.metrics['deviation:Body:p95']);
    assert.equal(chosen.sceneDigest, fine.sceneDigest);
    assert.equal(chosen.observation.contentDigest, fine.contentDigest);
    assert.equal((chosen.operationResults ?? []).some(item => item.op === 'add_sdf_mesh'), false);
    assert.equal(chosen.visualQuality, 'not_run');
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});

test('visual rollback rejects a worse experiment candidate and keeps the previous scene', { skip: !blenderAvailable }, async () => {
  const workspace = await mkdtemp(path.join(tmpdir(), 'nyaninja-candidate-visual-'));
  try {
    const tools = toolsFor(workspace);
    const built = await tools.application_invoke.execute({
      applicationId: 'blender',
      resetScene: true,
      operations: [
        { op: 'add_primitive', args: { kind: 'ico_sphere', name: 'Shell', location: [0, 0, 0.6], scale: [0.7, 0.7, 0.7] } },
        { op: 'shade_smooth', args: { name: 'Shell' } },
        { op: 'add_camera', args: { name: 'Camera', location: [3.2, -3.2, 1.8], lookAt: [0, 0, 0.6] } },
        { op: 'add_light', args: { name: 'Sun', kind: 'SUN', location: [4, -2, 5] } }
      ]
    });
    assert.equal(built.status, 'ok', JSON.stringify(built).slice(0, 400));
    const visual = await tools.application_visual_observe.execute({
      views: ['front'],
      expectedSceneDigest: built.applicationState.sceneDigest
    });
    assert.equal(visual.status, 'ok', JSON.stringify(visual).slice(0, 400));
    const source = [
      'obj = bpy.data.objects["Shell"]',
      'smooth = inputs["smooth"] >= 0.5',
      'for poly in obj.data.polygons:',
      '    poly.use_smooth = smooth',
      'result = {"smooth": 1 if smooth else 0}'
    ].join('\n');
    const chosen = await tools.application_invoke.execute({
      applicationId: 'blender',
      expectedSceneDigest: visual.sceneDigest,
      rollbackOnVisualRegression: true,
      operations: [{ op: 'run_isolated_script', args: { path: 'assets/application/scripts/shade.py', source } }],
      experiment: {
        candidates: [
          { id: 'flat', parameters: { smooth: 0 } },
          { id: 'smooth', parameters: { smooth: 1 } }
        ],
        objective: { metric: 'result:smooth', direction: 'maximize' },
        invariants: [{ metric: 'topology:Shell:closed', op: 'eq', value: 1 }]
      }
    });
    assert.equal(chosen.status, 'ok', JSON.stringify(chosen).slice(0, 800));
    const flat = chosen.experiment.candidates.find(item => item.id === 'flat');
    assert.equal(flat.feasible, false, JSON.stringify(flat));
    assert.equal(flat.reason, 'VISUAL_MEASUREMENT_REGRESSED');
    assert.equal(chosen.experiment.selected, 'smooth');
    assert.equal(chosen.observation.objects.find(item => item.name === 'Shell').shadeSmooth, true);
    assert.equal(chosen.observation.contentDigest, chosen.experiment.candidates.find(item => item.id === 'smooth').contentDigest);
    assert.equal(chosen.operationResults.find(item => item.op === 'run_isolated_script')?.output?.reexecuted, false);
    assert.equal(chosen.visualQuality, 'not_run');
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});
