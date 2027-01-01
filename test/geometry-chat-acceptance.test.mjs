import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { createLocalBlenderRunner } from '../src/adapters/blender/local-blender-runner.mjs';
import { composeConstructionRequirements, deriveStructuralRequirements } from '../src/core/creative-identity.mjs';
import { boundedPayload } from '../src/core/journal.mjs';
import { formatConstructionObservation } from '../src/core/construction-finish-guard.mjs';
import {
  isolationAvailable, localCoordinator, localExecution, localRepairSandbox, repoRoot, runFixtureChat
} from './support/algorithm-chat-harness.mjs';

const blenderAvailable = await createLocalBlenderRunner({
  workspace: '/tmp', scriptPath: path.join(repoRoot, 'src/core/blender-bridge.py')
}).observe().then(observation => observation.blenderAvailable === true).catch(() => false);

const invoke = (operations, extra = {}) => ({ name: 'application_invoke', args: { applicationId: 'blender', operations, ...extra } });

/** Run a scripted sequence and hand each step the full journaled output of the previous tool call. */
async function scripted(context, missionId, message, steps) {
  const results = [];
  const run = await runFixtureChat({
    ...context, missionId, message, maxSteps: steps.length + 1,
    decide: async ({ step }) => {
      if (step > 1) {
        const rows = await context.coordinator.listJournalEntries({ prefix: 'run:' });
        const tools = rows.filter(row => row.missionId === missionId && row.kind === 'tool' && row.name !== 'application_discover' && row.name !== 'computer_observe');
        const latest = tools.sort((a, b) => String(a.finishedAt).localeCompare(String(b.finishedAt))).at(-1);
        results.push(latest?.output ?? null);
      }
      const next = steps[step - 1];
      return next ? next(results.at(-1), results) : null;
    }
  });
  return { run, results };
}

const op = (output, name) => output?.operationResults?.find(item => item.op === name)?.output ?? null;

test('tool names are not parts and pairwise connections are extracted', () => {
  const derived = deriveStructuralRequirements('Build a 3D model in Blender of a core and an arm. The arm must be connected to the core.');
  assert.deepEqual(derived.parts.map(part => part.name).sort(), ['arm', 'core']);
  assert.ok(derived.constraints.some(item => item.kind === 'connected' && item.subject === 'arm' && item.object === 'core'));
  assert.equal(composeConstructionRequirements('Build a core and an arm.', 'Continue the repair.'), 'Build a core and an arm.');
  assert.match(composeConstructionRequirements('Hi', 'I want a chair with four legs'), /chair/);
  const shared = ['Core'];
  assert.deepEqual(boundedPayload({ a: shared, b: shared }), { a: ['Core'], b: ['Core'] });
  const loop = {};
  loop.self = loop;
  assert.equal(boundedPayload(loop).self, '[circular]');
});

test('chat builds free, organic and mechanical geometry with real Blender', { skip: !blenderAvailable }, async () => {
  const context = { coordinator: localCoordinator(), execution: await localExecution({ blender: true }), sandbox: localRepairSandbox() };
  try {
    const { results } = await scripted(context, 'geometry-build-1', 'Build a 3D model in Blender of a shell, a hub and a wedge.', [
      () => invoke([
        { op: 'add_sdf_mesh', args: { name: 'Shell', resolution: 22, smoothK: 0.1, primitives: [
          { kind: 'ellipsoid', center: [0, 0, 0.5], radii: [0.4, 0.3, 0.25] },
          { kind: 'polyline', points: [[0.2, 0, 0.5], [0.6, 0.2, 0.7], [0.8, 0.1, 1.0]], radii: [0.12, 0.09, 0.06] }
        ] } },
        { op: 'add_sdf_mesh', args: { name: 'Hub', resolution: 24, smoothK: 0, primitives: [
          { kind: 'cylinder', start: [0, 2, 0], end: [0, 2, 0.4], radius: 0.35 },
          { kind: 'cylinder', start: [0, 2, -0.1], end: [0, 2, 0.5], radius: 0.12, mode: 'subtract' },
          { kind: 'torus', center: [0, 2, 0.4], majorRadius: 0.3, minorRadius: 0.05 }
        ] } },
        { op: 'edit_sdf_mesh', args: { name: 'Shell', primitives: [{ kind: 'sphere', center: [-0.35, 0, 0.55], radius: 0.12 }] } },
        { op: 'add_mesh', args: { name: 'Wedge', vertices: [[2, 0, 0], [2.5, 0, 0], [2, 0.5, 0], [2, 0, 0.5]], faces: [[0, 2, 1], [0, 1, 3], [0, 3, 2]] } },
        { op: 'repair_mesh', args: { name: 'Wedge' } },
        { op: 'analyze_topology', args: { name: 'Shell' } },
        { op: 'simplify_mesh', args: { name: 'Shell', ratio: 0.5, maxDeviation: 0.1 } },
        { op: 'deform_region', args: { name: 'Hub', center: [0, 2, 0.4], radius: 0.2, offset: [0, 0, 0.02] } },
        { op: 'run_isolated_script', args: {
          path: 'assets/application/scripts/field.py', inputs: { radius: 0.3 },
          source: 'import math\ngeom.build_field_mesh("Field", lambda p: math.dist(p, (0, -2, 0.4)) - inputs["radius"], (-0.5, -2.5, -0.1), (0.5, -1.5, 0.9), 16)\nresult = {"radius": inputs["radius"]}\n'
        } }
      ], { resetScene: true })
    ]);
    const built = results[0];
    assert.equal(built.status, 'ok', JSON.stringify(built).slice(0, 600));
    assert.equal(op(built, 'add_sdf_mesh').components, 1);
    assert.equal(op(built, 'edit_sdf_mesh').primitives, 3);
    assert.equal(op(built, 'edit_sdf_mesh').closed, true);
    assert.ok(op(built, 'repair_mesh').before.boundaryEdges > 0);
    assert.equal(op(built, 'repair_mesh').after.closed, true);
    assert.equal(op(built, 'analyze_topology').components, 1);
    const simplified = op(built, 'simplify_mesh');
    assert.equal(simplified.accepted, true);
    assert.ok(simplified.facesAfter < simplified.facesBefore);
    assert.ok(op(built, 'deform_region').movedVertices > 0);
    assert.deepEqual(op(built, 'run_isolated_script').result, { radius: 0.3 });
  } finally {
    context.execution.cleanup();
  }
});

test('chat rolls back a regression, refuses stale scenes and resumes an interrupted repair', { skip: !blenderAvailable }, async () => {
  const context = { coordinator: localCoordinator(), execution: await localExecution({ blender: true }), sandbox: localRepairSandbox() };
  const missionId = 'geometry-repair-1';
  const brief = 'Build a 3D model in Blender of a core and an arm. The arm must be connected to the core.';
  try {
    const first = await scripted(context, missionId, brief, [
      () => invoke([
        { op: 'add_primitive', args: { kind: 'cube', name: 'Core', location: [0, 0, 0.3], scale: [0.4, 0.4, 0.3] } },
        { op: 'add_primitive', args: { kind: 'cube', name: 'Arm', location: [1.6, 0, 0.3], scale: [0.18, 0.12, 0.12] } }
      ], { resetScene: true }),
      built => invoke([{ op: 'transform', args: { name: 'Arm', location: [2.6, 0, 0.3] } }],
        { expectedSceneDigest: built.constructionSummary.sceneDigest, rollbackOnRegression: true })
    ]);
    const [built, rolledBack] = first.results;
    assert.ok(first.run.outputs.some(item => JSON.stringify(item.value).includes('constructionSummary')), 'the model sees the construction summary');
    assert.equal(built.constructionSummary.structure.status, 'failed');
    assert.equal(rolledBack.status, 'rolled_back', JSON.stringify(rolledBack).slice(0, 500));
    assert.equal(rolledBack.structuralRevision.status, 'regressed');
    assert.equal(rolledBack.sceneDigest, built.constructionSummary.sceneDigest);

    const second = await scripted(context, missionId, 'Continue the repair.', [
      () => ({ name: 'application_observe', args: {} }),
      observed => invoke(built.constructionSummary.repairOperations, { expectedSceneDigest: 'f'.repeat(64) })
    ]);
    const [observed, stale] = second.results;
    assert.equal(observed.sceneDigest, built.constructionSummary.sceneDigest, 'the saved scene survives the interrupted run');
    assert.notEqual(stale.status, 'ok');

    const third = await scripted(context, missionId, 'Continue the repair of the arm.', [
      () => invoke(built.constructionSummary.repairOperations, { expectedSceneDigest: observed.sceneDigest, rollbackOnRegression: true })
    ]);
    const repaired = third.results[0];
    assert.equal(repaired.status, 'ok', JSON.stringify(repaired).slice(0, 500));
    assert.equal(repaired.structuralRevision.status, 'improved');
    assert.equal(repaired.constructionSummary.structure.status, 'passed', JSON.stringify(repaired.constructionSummary));
    let spent = 0;
    for (const { run } of [first, second, third]) {
      assert.equal(run.done.missionId, missionId);
      assert.equal(run.done.chainIntegrity, 'verified');
      assert.ok(run.receipts.every(row => row.missionId === missionId));
      assert.equal(run.done.missionBudget.reservedMicroUsd, 0);
      assert.ok(run.done.missionBudget.spentMicroUsd > spent, 'the resumed Mission keeps its spend');
      spent = run.done.missionBudget.spentMicroUsd;
      assert.notEqual(run.done.deliveryStatus, 'verified', 'a scene without a stored candidate is not delivered');
    }
  } finally {
    context.execution.cleanup();
  }
});

test('a re-verified Python method constructs geometry inside Blender', { skip: !blenderAvailable || !isolationAvailable }, async () => {
  const context = { coordinator: localCoordinator(), execution: await localExecution({ blender: true }), sandbox: localRepairSandbox() };
  const source = [
    'import math',
    'def solve(data):',
    '    count, radius = data.get("count"), data.get("radius")',
    '    if not isinstance(count, int) or count < 3:',
    '        raise ValueError("count")',
    '    return {"points": [[round(radius * math.cos(2 * math.pi * i / count), 6), round(radius * math.sin(2 * math.pi * i / count), 6), 0.0] for i in range(count)]}',
    ''
  ].join('\n');
  const ring = (count, radius) => ({ points: Array.from({ length: count }, (_, i) => [
    Number((radius * Math.cos(2 * Math.PI * i / count)).toFixed(6)), Number((radius * Math.sin(2 * Math.PI * i / count)).toFixed(6)), 0]) });
  const suite = offset => ({
    fixtures: [
      { id: 'a', input: { count: 3 + offset, radius: 1 }, expected: ring(3 + offset, 1) },
      { id: 'b', input: { count: 4 + offset, radius: 2 }, expected: ring(4 + offset, 2) }
    ],
    holdout: [{ id: 'c', input: { count: 5 + offset, radius: 0.5 }, expected: ring(5 + offset, 0.5) }],
    negatives: [{ id: 'd', input: { count: 1, radius: 1 + offset } }]
  });
  try {
    const developed = await scripted(context, 'method-develop-1', 'Develop and verify an algorithm that computes points on a ring and store the method.', [
      () => ({ name: 'algorithm_evaluate', args: { algorithmId: 'ring_points', language: 'python', source, tolerance: 1e-5, ...suite(0), persistMethod: true, applicability: ['ring_points'], properties: { generator: { count: { kind: 'integer', min: 3, max: 9 }, radius: { kind: 'number', min: 0.3, max: 2.5 } }, checks: [{ kind: 'varies', output: 'points' }, { kind: 'deterministic', output: 'points' }], samples: 5 } } })
    ]);
    const identity = developed.results[0].storedMethod?.identity;
    assert.ok(identity, JSON.stringify(developed.results[0]).slice(0, 400));
    const script = { op: 'run_isolated_script', args: {
      path: 'assets/application/scripts/ring.py', methodIdentity: identity, inputs: { count: 8, radius: 0.6 },
      source: 'points = solve(inputs)["points"]\ngeom.build_tube_object("Ring", points + [points[0]], [0.05] * (len(points) + 1))\nresult = {"count": len(points)}\n'
    } };
    const reused = await scripted(context, 'method-build-2', 'Build a 3D model in Blender of a ring using the stored ring method.', [
      () => invoke([script], { resetScene: true }),
      () => ({ name: 'algorithm_method_reuse', args: { action: 'reuse', identity, applicability: 'ring_points', ...suite(3) } }),
      () => invoke([script], { resetScene: true })
    ]);
    assert.equal(reused.results[0].reason, 'ALGORITHM_METHOD_NOT_REVERIFIED');
    assert.equal(reused.results[1].status, 'passed', JSON.stringify(reused.results[1]).slice(0, 400));
    const built = reused.results[2];
    assert.equal(built.status, 'ok', JSON.stringify(built).slice(0, 600));
    assert.equal(built.usedMethods[0].identity, identity);
    assert.deepEqual(op(built, 'run_isolated_script').result, { count: 8 });
    assert.ok(built.constructionSummary.objects.some(item => item.name === 'Ring' && item.vertices > 0));
  } finally {
    context.execution.cleanup();
  }
});

test('chat visual observe supplies labeled render pixels to the next model turn', { skip: !blenderAvailable }, async () => {
  const context = { coordinator: localCoordinator(), execution: await localExecution({ blender: true }), sandbox: localRepairSandbox() };
  try {
    let observed = null;
    let modelInput = null;
    const run = await runFixtureChat({
      ...context, missionId: 'geometry-visual-1', connectingIp: '198.51.100.88',
      message: 'Build a 3D model in Blender of a core and inspect the rendered views.',
      decide: ({ step, latest, input }) => {
        if (step === 1) return invoke([
          { op: 'add_primitive', args: { kind: 'cube', name: 'Core', location: [0, 0, 0.4], scale: [0.4, 0.4, 0.4] } }
        ], { resetScene: true });
        if (step === 2) return { name: 'application_visual_observe', args: { views: ['front', 'side', 'hero'] } };
        modelInput = input;
        observed = latest;
        return null;
      }
    });
    assert.equal(run.status, 200);
    const toolOutput = [...modelInput].reverse().find(entry => entry?.type === 'function_call_output');
    assert.equal(Array.isArray(toolOutput?.output), true, JSON.stringify(toolOutput).slice(0, 300));
    const images = toolOutput.output.filter(part => part?.type === 'input_image');
    const labels = toolOutput.output.filter(part => part?.type === 'input_text' && /^View /.test(part.text ?? ''));
    assert.equal(images.length, 3, JSON.stringify(toolOutput.output.map(part => part?.type + ':' + String(part?.text ?? '').slice(0, 40))));
    assert.equal(labels.length, 3);
    assert.equal(images.every(part => typeof part.image_url === 'string' && part.image_url.startsWith('data:image/png;base64,')), true);
    const receipt = run.receipts.find(row => row.kind === 'tool' && row.name === 'application_visual_observe');
    assert.equal(receipt?.output?.modelImagesSupplied, 3);
    assert.equal(receipt?.output?.visualQuality, 'not_run');
    assert.equal(Array.isArray(receipt?.output?.renderArtifactHashes) && receipt.output.renderArtifactHashes.length, 3);
    for (const hash of receipt.output.renderArtifactHashes) {
      assert.equal(labels.some(label => label.text.includes(hash)), true);
    }
    void observed;
  } finally {
    context.execution.cleanup();
  }
});

test('chat rejects a visually worse candidate and keeps the previous construction', { skip: !blenderAvailable }, async () => {
  const context = { coordinator: localCoordinator(), execution: await localExecution({ blender: true }), sandbox: localRepairSandbox() };
  // Production hydrates only the persisted text chunks; binary renders do not survive between calls.
  const executeTerminal = context.execution.executeTerminal;
  context.execution.executeTerminal = async (...args) => {
    const renders = path.join(context.execution.workspace, 'assets/application/renders');
    for (const dir of [renders, path.join(renders, 'previous')]) {
      if (!existsSync(dir)) continue;
      for (const name of readdirSync(dir)) if (name.endsWith('.png')) rmSync(path.join(dir, name));
    }
    return executeTerminal(...args);
  };
  try {
    const built = await scripted({ ...context, connectingIp: '198.51.100.89' }, 'geometry-visual-rollback-1', 'Build a 3D model in Blender of a shell and inspect the rendered views.', [
      () => invoke([
        { op: 'add_primitive', args: { kind: 'ico_sphere', name: 'Shell', location: [0, 0, 0.7] } },
        { op: 'add_material', args: { name: 'Clay', object: 'Shell', color: [0.5, 0.3, 0.2], roughness: 0.6 } },
        { op: 'add_camera', args: { name: 'Camera', location: [3, -3, 1.8], lookAt: [0, 0, 0.6] } },
        { op: 'add_light', args: { name: 'Sun', kind: 'SUN', location: [4, -2, 5] } }
      ], { resetScene: true }),
      () => ({ name: 'application_visual_observe', args: { views: ['front', 'side'] } }),
      observed => invoke([{ op: 'shade_smooth', args: { name: 'Shell' } }], {
        expectedSceneDigest: observed.sceneDigest,
        rollbackOnVisualRegression: true
      }),
      () => ({ name: 'application_visual_observe', args: { views: ['front', 'side'] } }),
      repaired => invoke([{ op: 'shade_flat', args: { name: 'Shell' } }], {
        expectedSceneDigest: repaired.sceneDigest,
        rollbackOnVisualRegression: true
      }),
      () => ({ name: 'application_observe', args: {} })
    ]);
    const observes = built.run.receipts.filter(row => row.kind === 'tool' && row.name === 'application_visual_observe' && row.output?.sceneDigest);
    const invokes = built.run.receipts.filter(row => row.kind === 'tool' && row.name === 'application_invoke' && row.output?.status);
    const baseline = observes[0]?.output;
    const repaired = invokes[1]?.output;
    const improved = observes[1]?.output;
    const rejected = invokes[2]?.output;
    assert.equal(baseline.visualQuality, 'not_run');
    assert.equal(repaired.status, 'ok', JSON.stringify(repaired).slice(0, 400));
    assert.notEqual(repaired.sceneDigest, baseline.sceneDigest);
    assert.equal(improved.visualComparison.status, 'measured', JSON.stringify(improved.visualComparison));
    assert.deepEqual(improved.visualComparison.previousRenders.map(item => item.sha256), baseline.renderArtifactHashes);
    assert.equal(repaired.visualRevision.regressed, false);
    assert.ok(built.run.outputs.some(item => JSON.stringify(item.value).includes('previousRenders')), 'the model sees the before/after comparison');
    assert.equal(improved.previousModelImagesSupplied, 2);
    const comparedInput = built.run.inputs.find(input => JSON.stringify(input).includes('View previous/front SHA-256 ' + baseline.renderArtifactHashes[0] + ' scene ' + baseline.sceneDigest));
    assert.ok(comparedInput, 'the model sees the previous renders');
    const comparedOutput = comparedInput.findLast(entry => entry?.type === 'function_call_output').output;
    assert.equal(comparedOutput.filter(part => part?.type === 'input_image').length, 4);
    assert.equal(improved.visualQuality, 'not_run');
    assert.equal(improved.visual.defects.some(item => item.kind === 'faceted_surface'), false);
    assert.equal(rejected.status, 'rolled_back', JSON.stringify(rejected).slice(0, 400));
    assert.equal(rejected.reason, 'VISUAL_MEASUREMENT_REGRESSED');
    assert.equal(rejected.restoreVerified, true);
    assert.equal(rejected.sceneDigest, improved.sceneDigest);
    const resumed = await scripted({ ...context, connectingIp: '198.51.100.90' }, 'geometry-visual-rollback-1', 'Continue the existing shell construction.', [
      () => ({ name: 'application_observe', args: {} })
    ]);
    assert.equal(resumed.results[0].sceneDigest, improved.sceneDigest);
    const brief = formatConstructionObservation(built.run.receipts);
    assert.ok(brief.includes(improved.sceneDigest));
    assert.ok(brief.includes('VISUAL_MEASUREMENT_REGRESSED'));
  } finally {
    context.execution.cleanup();
  }
});

test('Blender refuses to save a scene other than the measured candidate', { skip: !blenderAvailable }, async () => {
  const workspace = mkdtempSync(path.join(tmpdir(), 'nyaninja-commit-'));
  try {
    const runner = createLocalBlenderRunner({ workspace, scriptPath: path.join(repoRoot, 'src/core/blender-bridge.py') });
    const ran = await runner.run({
      schema: 'nyaninja/blender-bridge-request/v1', resetScene: true, expectedCommitSceneDigest: 'a'.repeat(64),
      operations: [{ op: 'add_primitive', args: { kind: 'cube', name: 'Core' } }, { op: 'save_blend', args: { path: 'assets/application/scene.blend' } }]
    });
    assert.equal(ran.status, 'failed');
    assert.match(ran.terminal.stdout + ran.terminal.stderr, /BLENDER_COMMIT_SCENE_MISMATCH/);
    assert.equal(await runner.blendExists(), false);
  } finally {
    rmSync(workspace, { recursive: true, force: true });
  }
});

test('chat commits a scoped local edit and discards a rejected isolated script', { skip: !blenderAvailable }, async () => {
  const context = { coordinator: localCoordinator(), execution: await localExecution({ blender: true }), sandbox: localRepairSandbox() };
  const region = { center: [0, 0, 1.4], radius: 0.5 };
  const changeScope = { objects: ['Shell'], region, preserve: ['topology', 'placement'] };
  try {
    const { results } = await scripted({ ...context, connectingIp: '198.51.100.91' }, 'geometry-scope-1', 'Build a 3D model in Blender of a shell and a base.', [
      () => invoke([
        { op: 'add_primitive', args: { kind: 'uv_sphere', name: 'Shell', location: [0, 0, 0.4] } },
        { op: 'add_primitive', args: { kind: 'cube', name: 'Base', location: [3, 0, 0] } }
      ], { resetScene: true }),
      () => invoke([{ op: 'run_isolated_script', args: {
        path: 'assets/application/scripts/rejected.py', source: 'bpy.data.objects["Base"].location.z += 1\n'
      } }], { changeScope }),
      () => invoke([{ op: 'deform_region', args: { name: 'Shell', ...region, mode: 'inflate', amount: 0.1 } }], { changeScope })
    ]);
    const [built, rejected, edited] = results;
    assert.equal(rejected.status, 'rolled_back', JSON.stringify(rejected).slice(0, 500));
    assert.equal(rejected.reason, 'CHANGE_SCOPE_VIOLATED');
    assert.equal(rejected.sceneDigest, built.constructionSummary.sceneDigest);
    const files = await context.coordinator.listWorkspaceFiles();
    assert.equal(files.some(file => file.path.endsWith('scripts/rejected.py')), false);
    assert.equal(edited.status, 'ok', JSON.stringify(edited).slice(0, 500));
    assert.equal(edited.changeScope.status, 'preserved');
    assert.deepEqual(edited.changeScope.changed, ['Shell']);
  } finally {
    context.execution.cleanup();
  }
});

test('chat builds isolated construction candidates and commits the measured winner', { skip: !blenderAvailable }, async () => {
  const context = { coordinator: localCoordinator(), execution: await localExecution({ blender: true }), sandbox: localRepairSandbox() };
  const source = [
    'r = inputs["radius"]',
    'geom.build_sdf_mesh("Body", [{"kind": "sphere", "center": [0, 0, 0.6], "radius": r}], resolution=16, smooth_k=0)',
    'result = {"radius": r}'
  ].join('\n');
  try {
    const { run, results } = await scripted({ ...context, connectingIp: '198.51.100.92' }, 'geometry-candidates-1', 'Build a 3D model in Blender of a body.', [
      () => invoke([{ op: 'add_primitive', args: { kind: 'cube', name: 'Base', location: [0, 0, -0.1], scale: [0.8, 0.8, 0.1] } }], { resetScene: true }),
      () => invoke([{ op: 'run_isolated_script', args: { path: 'assets/application/scripts/body.py', source } }], {
        changeScope: { objects: [], allowAdded: true },
        experiment: {
          candidates: [{ id: 'small', parameters: { radius: 0.3 } }, { id: 'mid', parameters: { radius: 0.45 } }, { id: 'large', parameters: { radius: 0.7 } }],
          objective: { metric: 'topology:Body:signedVolume', direction: 'maximize' },
          invariants: [{ metric: 'size:Body:x', op: 'lte', value: 1.0 }, { metric: 'topology:Body:closed', op: 'eq', value: 1 }],
          views: ['front']
        }
      }),
      () => ({ name: 'application_observe', args: {} })
    ]);
    const [built, chosen, observed] = results;
    assert.equal(chosen.status, 'ok', JSON.stringify(chosen).slice(0, 800));
    assert.equal(chosen.experiment.baseSceneDigest, built.constructionSummary.sceneDigest);
    assert.equal(chosen.experiment.selected, 'mid', JSON.stringify(chosen.experiment));
    const large = chosen.experiment.candidates.find(item => item.id === 'large');
    assert.equal(large.feasible, false);
    assert.match(large.reason, /INVARIANT_VIOLATED:size:Body:x/);
    const mid = chosen.experiment.candidates.find(item => item.id === 'mid');
    assert.equal(chosen.sceneDigest, mid.sceneDigest);
    assert.equal(observed.sceneDigest, mid.sceneDigest);
    assert.deepEqual(op(chosen, 'run_isolated_script').result, { radius: 0.45 });
    assert.equal(chosen.candidateImagesSupplied, 3);
    assert.ok(run.inputs.some(input => JSON.stringify(input).includes('View candidate/mid/front SHA-256 ' + mid.renders[0].sha256)));
  } finally {
    context.execution.cleanup();
  }
});

test('chat shows the whole Blender catalog and reports repeated construction failures', { skip: !blenderAvailable }, async () => {
  const context = { coordinator: localCoordinator(), execution: await localExecution({ blender: true }), sandbox: localRepairSandbox() };
  const bad = invoke([{ op: 'add_sdf_mesh', args: { name: 'X', primitives: [{ kind: 'nope' }] } }], { resetScene: true });
  try {
    const run = await runFixtureChat({
      ...context, missionId: 'geometry-discovery-1', connectingIp: '198.51.100.93', maxSteps: 3,
      message: 'Build a 3D model in Blender of a detailed organic lantern.',
      decide: ({ step }) => step === 1 ? { name: 'application_discover', args: { operations: ['deform_region'] } } : bad
    });
    const text = index => JSON.stringify(run.inputs[index]);
    for (const name of ['add_sdf_mesh', 'edit_sdf_mesh', 'deform_region', 'repair_mesh', 'geom.build_field_mesh']) assert.ok(text(0).includes(name), name);
    assert.ok(text(1).includes('mode?: offset|scale|inflate|smooth|noise|refine'));
    const failure = run.receipts.find(row => row.name === 'application_invoke')?.output;
    assert.equal(failure.failedOperation.op, 'add_sdf_mesh');
    const evidence = run.inputs[3].find(entry => String(entry.content).startsWith('CURRENT PROJECT EVIDENCE')).content;
    assert.ok(evidence.includes('"repeatedFailure":true'), evidence);
    assert.ok(evidence.includes('algorithm_evaluate'));
    assert.deepEqual(deriveStructuralRequirements('Build a 3D model in Blender of a detailed organic lantern.').parts.map(part => part.name), ['lantern']);
  } finally {
    context.execution.cleanup();
  }
});
