import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createLocalBlenderRunner } from '../src/adapters/blender/local-blender-runner.mjs';
import { deriveCreativeGeometryStructure } from '../src/core/creative-geometry-structure.mjs';
import { createApplicationBridgeTools } from '../src/core/application-bridge-tools.mjs';
import { CREATIVE_CRITIC_DIMENSIONS } from '../src/core/creative-visual-critic.mjs';
import { inspectChatAssetGlb } from '../src/core/chat-asset-doctor.mjs';
import { checkpointMessages } from '../src/core/agent-checkpoint-runtime.mjs';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const blenderAvailable = await createLocalBlenderRunner({
  workspace: tmpdir(),
  scriptPath: path.join(repoRoot, 'src/core/blender-bridge.py')
}).observe().then(observation => observation.blenderAvailable === true).catch(() => false);

function toolsFor(workspace, assessVisuals, missionRequirements = '', projectCoordinator) {
  const localBlender = createLocalBlenderRunner({
    workspace,
    scriptPath: path.join(repoRoot, 'src/core/blender-bridge.py')
  });
  return {
    localBlender,
    tools: Object.fromEntries(createApplicationBridgeTools({
      localBlender,
      assessVisuals,
      projectCoordinator,
      projectId: 'bridge-tools',
      missionRequirements,
      getMissionRunFence: () => ({ projectId: 'bridge-tools', missionId: 'mission-bridge', runId: 'run-bridge', attemptId: 'attempt-1' })
    }).map(tool => [tool.name, tool]))
  };
}

test('render then save keeps the authored camera and restores a missing GLB from persist chunks', { skip: !blenderAvailable }, async () => {
  const workspace = await mkdtemp(path.join(tmpdir(), 'nyaninja-bridge-'));
  try {
    const { localBlender, tools } = toolsFor(workspace);
    const constructed = await tools.application_invoke.execute({
      applicationId: 'blender',
      resetScene: true,
      operations: [
        { op: 'reset_scene', args: {} },
        { op: 'add_primitive', args: { kind: 'ico_sphere', name: 'Core', location: [0, 0, 0.6], scale: [0.7, 0.7, 0.7] } },
        { op: 'add_material', args: { name: 'Shell', object: 'Core', color: [0.4, 0.2, 0.15], roughness: 0.5 } },
        { op: 'add_camera', args: { name: 'Camera', location: [3.2, -3.2, 1.8], lookAt: [0, 0, 0.6] } },
        { op: 'add_light', args: { name: 'Sun', kind: 'SUN', location: [4, -2, 5] } }
      ]
    });
    assert.equal(constructed.status, 'ok');
    const camera = constructed.observation.objects.find(item => item.name === 'Camera');
    const rendered = await tools.application_invoke.execute({
      applicationId: 'blender',
      expectedSceneDigest: constructed.applicationState.sceneDigest,
      operations: [{ op: 'render_views', args: { views: ['front'], width: 128, height: 128, samples: 2 } }]
    });
    assert.equal(rendered.status, 'ok');
    const resumedCamera = rendered.observation.objects.find(item => item.name === 'Camera');
    assert.deepEqual(resumedCamera.location, camera.location);
    assert.deepEqual(resumedCamera.rotationEuler, camera.rotationEuler);
    assert.equal(rendered.mission.missionId, 'mission-bridge');

    const exported = await tools.application_invoke.execute({
      applicationId: 'blender',
      operations: [{ op: 'export_glb', args: { path: 'assets/application/export.glb' } }]
    });
    assert.equal(exported.status, 'ok');
    assert.equal(exported.doctor.status, 'passed');
    await rm(path.join(workspace, 'assets/application/export.glb'), { force: true });
    const reimported = await tools.application_invoke.execute({
      applicationId: 'blender',
      resetScene: true,
      operations: [
        { op: 'reset_scene', args: {} },
        { op: 'import_mesh', args: { path: 'assets/application/export.glb' } }
      ]
    });
    assert.equal(reimported.status, 'ok', JSON.stringify(reimported).slice(0, 500));
    assert.equal(reimported.observation.objects.some(item => item.type === 'MESH'), true);

    const stale = await tools.application_invoke.execute({
      applicationId: 'blender',
      expectedSceneDigest: 'd'.repeat(64),
      operations: [{ op: 'inspect', args: {} }]
    });
    assert.equal(stale.status, 'failed');
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});

test('stale visual observation is refused and a faceted mesh can be repaired', { skip: !blenderAvailable }, async () => {
  const workspace = await mkdtemp(path.join(tmpdir(), 'nyaninja-repair-'));
  try {
    let revision = null;
    const { tools } = toolsFor(workspace, async ({ images, sceneDigest, workspaceRevision }) => ({
      assessment: { visualQuality: 'passed', dimensions: Object.fromEntries(CREATIVE_CRITIC_DIMENSIONS.map(name => [name, 'passed'])) },
      assessorId: 'mock-independent', generatorId: 'operator',
      // Simulate incomplete assessment coverage for the two-view baseline;
      // the one-view follow-up exercises the correctly bound path.
      assessedRenders: images.slice(0, 1).map(({ view, sha256 }) => ({ view, sha256 })),
      sceneDigest, workspaceRevision
    }), '', {
      getWorkspaceSnapshot: async () => ({ revision }),
      writeWorkspaceFile: async () => {} // Local Blender persists the files in the temporary workspace.
    });
    const constructed = await tools.application_invoke.execute({
      applicationId: 'blender',
      resetScene: true,
      operations: [
        { op: 'reset_scene', args: {} },
        { op: 'add_primitive', args: { kind: 'ico_sphere', name: 'Shell', location: [0, 0, 0.7] } },
        { op: 'add_material', args: { name: 'Clay', object: 'Shell', color: [0.5, 0.3, 0.2], roughness: 0.6 } },
        { op: 'add_camera', args: { name: 'Camera', location: [3, -3, 1.8], lookAt: [0, 0, 0.6] } },
        { op: 'add_light', args: { name: 'Sun', kind: 'SUN', location: [4, -2, 5] } }
      ]
    });
    const baseline = await tools.application_visual_observe.execute({
      views: ['front', 'three-quarter'],
      expectedSceneDigest: constructed.applicationState.sceneDigest
    });
    assert.equal(baseline.visualComparison.status, 'not_run');
    assert.equal(baseline.visualComparison.reason, 'NO_BASELINE_VISUAL_OBSERVATION');
    assert.equal(baseline.visual.defects.some(item => item.kind === 'faceted_surface' && item.object === 'Shell'), true);
    assert.equal(baseline.independentVisualAssessment, 'not_run');
    assert.equal(baseline.critic.reason, 'ASSESSMENT_RENDER_COVERAGE_INCOMPLETE');
    assert.equal(baseline.renderConfig.samples, 16);
    assert.equal(baseline.renderConfig.width, 512);
    assert.deepEqual(baseline.renderArtifactHashes, baseline.visual.views.filter(view => view.status === 'measured').map(view => view.sha256));
    assert.equal(baseline.grounded.defects[0].sceneDigest, constructed.applicationState.sceneDigest);
    // The snapshot has no authoritative revision yet.
    // A real defect may be observed, but repair proposals must fail closed.
    assert.equal(baseline.grounded.workspaceRevision, null);
    assert.deepEqual(baseline.repair.investigations, []);

    const failed = await tools.application_invoke.execute({
      applicationId: 'blender',
      operations: [{ op: 'transform', args: { name: 'Shell', location: [0.05, 0, 0.7] } }]
    });
    const stillFaceted = await tools.application_visual_observe.execute({ views: ['front'] });
    assert.equal(stillFaceted.independentVisualAssessment, 'not_run');
    assert.equal(stillFaceted.critic.reason, 'ASSESSMENT_CONTEXT_MISMATCH');
    assert.equal(stillFaceted.observation.objects.find(item => item.name === 'Shell').shadeSmooth, false);

    const repaired = await tools.application_invoke.execute({
      applicationId: 'blender',
      operations: [{ op: 'shade_smooth', args: { name: 'Shell' } }]
    });
    assert.equal(repaired.status, 'ok');
    revision = 2;
    const after = await tools.application_visual_observe.execute({ views: ['front'] });
    assert.equal(after.grounded.workspaceRevision, revision);
    assert.equal(after.independentVisualAssessment, 'passed');
    assert.equal(after.observation.objects.find(item => item.name === 'Shell').shadeSmooth, true);
    assert.equal(after.visual.defects.some(item => item.kind === 'faceted_surface'), false);
    assert.equal(after.visualComparison.status, 'measured');
    assert.equal(after.visualComparison.previousSceneDigest, stillFaceted.sceneDigest);
    assert.equal(after.visualComparison.visualQuality, 'not_run');
    assert.equal(after.visualComparison.previousRenders.some(item => item.view === 'front' && item.sha256 === stillFaceted.renderArtifactHashes[0]), true);
    assert.equal(after.previousModelImages.some(item => item.view === 'front' && item.sha256 === stillFaceted.renderArtifactHashes[0] && item.dataUrl.startsWith('data:image/png;base64,')), true);
    const compared = tools.application_visual_observe.toModelOutput({ output: after });
    assert.equal(compared.some(part => part?.type === 'input_text' && part.text === 'View front SHA-256 ' + after.renderArtifactHashes[0] + ' scene ' + after.sceneDigest), true);
    assert.equal(compared.some(part => part?.type === 'input_text' && part.text === 'View previous/front SHA-256 ' + stillFaceted.renderArtifactHashes[0] + ' scene ' + stillFaceted.sceneDigest), true);
    assert.deepEqual(after.preservation.objects.changed, ['Shell']);
    assert.equal(after.revisionJudgment.accepted, false);
    const saved = checkpointMessages([{ role: 'tool', name: 'application_visual_observe', content: compared }], 0)[0].content;
    const restored = await tools.application_visual_observe.restoreModelImages(saved);
    assert.deepEqual(restored.filter(part => part.type === 'input_image'), compared.filter(part => part.type === 'input_image'));
    assert.equal(compared.filter(part => part?.type === 'input_image').length, after.modelImages.length + after.previousModelImages.length);

    const stale = await tools.application_visual_observe.execute({
      views: ['front'],
      expectedSceneDigest: constructed.applicationState.sceneDigest
    });
    assert.notEqual(stale.status, 'ok');
    void failed;

    const degraded = await tools.application_invoke.execute({
      applicationId: 'blender',
      expectedSceneDigest: after.sceneDigest,
      rollbackOnVisualRegression: true,
      operations: [{ op: 'shade_flat', args: { name: 'Shell' } }]
    });
    assert.equal(degraded.status, 'rolled_back', JSON.stringify(degraded).slice(0, 500));
    assert.equal(degraded.reason, 'VISUAL_MEASUREMENT_REGRESSED');
    assert.equal(degraded.sceneDigest, after.sceneDigest);
    assert.equal(degraded.visualQuality, 'not_run');
    assert.equal(degraded.visualRevision.regressed, true);
    const preserved = await tools.application_visual_observe.execute({ views: ['front'] });
    assert.equal(preserved.sceneDigest, after.sceneDigest);
    assert.equal(preserved.observation.objects.find(item => item.name === 'Shell').shadeSmooth, true);
    assert.equal(preserved.visual.defects.some(item => item.kind === 'faceted_surface'), false);
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});

test('visual self-correction reattaches a detached part and preserves the rest', { skip: !blenderAvailable }, async () => {
  const workspace = await mkdtemp(path.join(tmpdir(), 'nyaninja-self-correct-'));
  const brief = 'Build a 3D model in Blender of a core and an arm. The arm must be connected to the core.';
  try {
    const { tools } = toolsFor(workspace, null, brief);
    const constructed = await tools.application_invoke.execute({
      applicationId: 'blender',
      resetScene: true,
      operations: [
        { op: 'add_primitive', args: { kind: 'cube', name: 'Core', location: [0, 0, 0.3], scale: [0.4, 0.4, 0.3] } },
        { op: 'add_primitive', args: { kind: 'cube', name: 'Arm', location: [1.6, 0, 0.3], scale: [0.18, 0.12, 0.12] } },
        { op: 'add_primitive', args: { kind: 'cube', name: 'Keeper', location: [0, 1.2, 0.2], scale: [0.15, 0.15, 0.15] } },
        { op: 'add_camera', args: { name: 'Camera', location: [3, -3, 1.8], lookAt: [0.4, 0, 0.3] } },
        { op: 'add_light', args: { name: 'Sun', kind: 'SUN', location: [4, -2, 5] } }
      ]
    });
    assert.equal(constructed.status, 'ok', JSON.stringify(constructed).slice(0, 400));
    const beforeObserve = await tools.application_observe.execute({});
    const keeperBefore = beforeObserve.observation.objects.find(item => item.name === 'Keeper');
    const armBefore = beforeObserve.observation.objects.find(item => item.name === 'Arm');
    const gapBefore = beforeObserve.observation.geometryMeasurements?.pairs?.find(item =>
      item.kind === 'non_penetration' && [item.a, item.b].includes('Arm') && [item.a, item.b].includes('Core'));
    assert.ok(gapBefore?.distance > 0.05, JSON.stringify(gapBefore));
    const visual = await tools.application_visual_observe.execute({
      views: ['front', 'three-quarter'],
      expectedSceneDigest: constructed.applicationState.sceneDigest
    });
    assert.equal(visual.visualQuality, 'not_run');
    const repair = constructed.constructionSummary.repairOperations;
    assert.ok(repair.length > 0, JSON.stringify(constructed.constructionSummary).slice(0, 600));
    assert.equal(repair.every(item => item.op === 'transform' && item.args?.name === 'Arm'), true, JSON.stringify(repair));
    const repaired = await tools.application_invoke.execute({
      applicationId: 'blender',
      expectedSceneDigest: visual.sceneDigest,
      rollbackOnRegression: true,
      operations: repair
    });
    assert.equal(repaired.status, 'ok', JSON.stringify(repaired).slice(0, 500));
    assert.equal(repaired.constructionSummary.structure.status, 'passed', JSON.stringify(repaired.constructionSummary));
    const afterObserve = await tools.application_observe.execute({});
    const keeperAfter = afterObserve.observation.objects.find(item => item.name === 'Keeper');
    const gapAfter = afterObserve.observation.geometryMeasurements?.pairs?.find(item =>
      item.kind === 'non_penetration' && [item.a, item.b].includes('Arm') && [item.a, item.b].includes('Core'));
    assert.equal(gapAfter?.distance <= 0.02 || gapAfter?.penetrating === true, true, JSON.stringify({ gapBefore, gapAfter, repair }));
    assert.equal(keeperAfter.meshIdentity, keeperBefore.meshIdentity);
    assert.deepEqual(keeperAfter.worldBounds, keeperBefore.worldBounds);
    assert.notEqual(afterObserve.observation.objects.find(item => item.name === 'Arm').worldBounds.min[0], armBefore.worldBounds.min[0]);
    const afterVisual = await tools.application_visual_observe.execute({ views: ['front'] });
    assert.equal(afterVisual.visualQuality, 'not_run');
    assert.equal(afterVisual.independentVisualAssessment, 'not_run');
    await writeFile(path.join(workspace, 'self-correction.json'), JSON.stringify({
      gapBefore, gapAfter, repair, visualQuality: afterVisual.visualQuality,
      keeperPreserved: keeperAfter.meshIdentity === keeperBefore.meshIdentity
    }, null, 2));
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});

test('isolated script visual rollback commits the verified candidate without re-execution', { skip: !blenderAvailable }, async () => {
  const workspace = await mkdtemp(path.join(tmpdir(), 'nyaninja-script-rollback-'));
  try {
    const { tools } = toolsFor(workspace);
    const constructed = await tools.application_invoke.execute({
      applicationId: 'blender',
      resetScene: true,
      operations: [
        { op: 'add_primitive', args: { kind: 'ico_sphere', name: 'Shell', location: [0, 0, 0.6], scale: [0.7, 0.7, 0.7] } },
        { op: 'shade_smooth', args: { name: 'Shell' } },
        { op: 'add_camera', args: { name: 'Camera', location: [3.2, -3.2, 1.8], lookAt: [0, 0, 0.6] } },
        { op: 'add_light', args: { name: 'Sun', kind: 'SUN', location: [4, -2, 5] } }
      ]
    });
    assert.equal(constructed.status, 'ok', JSON.stringify(constructed).slice(0, 400));
    const visual = await tools.application_visual_observe.execute({
      views: ['front'],
      expectedSceneDigest: constructed.applicationState.sceneDigest
    });
    const degraded = await tools.application_invoke.execute({
      applicationId: 'blender',
      expectedSceneDigest: visual.sceneDigest,
      rollbackOnVisualRegression: true,
      operations: [{
        op: 'run_isolated_script',
        args: {
          path: 'assets/application/scripts/flatten.py',
          source: 'obj = bpy.data.objects["Shell"]\nfor poly in obj.data.polygons:\n    poly.use_smooth = False\n'
        }
      }]
    });
    assert.equal(degraded.status, 'rolled_back', JSON.stringify(degraded).slice(0, 500));
    assert.equal(degraded.sceneDigest, visual.sceneDigest);
    const preserved = await tools.application_observe.execute({});
    assert.equal(preserved.observation.objects.find(item => item.name === 'Shell').shadeSmooth, true);

    const improved = await tools.application_invoke.execute({
      applicationId: 'blender',
      expectedSceneDigest: visual.sceneDigest,
      rollbackOnVisualRegression: true,
      operations: [{
        op: 'run_isolated_script',
        args: {
          path: 'assets/application/scripts/keep-smooth.py',
          preserveObjects: ['Shell'],
          source: 'result = {"kept": True}\n'
        }
      }]
    });
    assert.equal(improved.status, 'ok', JSON.stringify(improved).slice(0, 500));
    const script = improved.operationResults?.find(item => item.op === 'run_isolated_script')?.output;
    assert.equal(script?.reexecuted, false);
    assert.equal(improved.observation.objects.find(item => item.name === 'Shell').shadeSmooth, true);
    assert.deepEqual(script?.result, { kept: true });
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});

test('application_discover reuses an identity-bound measured scene instead of inspecting twice', { skip: !blenderAvailable }, async () => {
  const workspace = await mkdtemp(path.join(tmpdir(), 'nyaninja-discover-reuse-'));
  try {
    const localBlender = createLocalBlenderRunner({
      workspace,
      scriptPath: path.join(repoRoot, 'src/core/blender-bridge.py')
    });
    let blenderRuns = 0;
    const counted = {
      ...localBlender,
      workspace: localBlender.workspace,
      observe: (...args) => localBlender.observe(...args),
      blendExists: (...args) => localBlender.blendExists(...args),
      readBytes: (...args) => localBlender.readBytes(...args),
      run: async request => {
        blenderRuns += 1;
        return localBlender.run(request);
      }
    };
    const tools = Object.fromEntries(createApplicationBridgeTools({
      localBlender: counted,
      projectId: 'bridge-discover',
      missionRequirements: 'Build a low hull with three stilts. All parts must stay connected.',
      getMissionRunFence: () => ({ projectId: 'bridge-discover', missionId: 'mission-discover', runId: 'run-discover', attemptId: 'attempt-1' })
    }).map(tool => [tool.name, tool]));
    await tools.application_invoke.execute({
      applicationId: 'blender',
      resetScene: true,
      operations: [
        { op: 'add_primitive', args: { kind: 'cube', name: 'Hull', location: [0, 0, 0.42], scale: [0.42, 0.22, 0.1], semanticId: 'hull' } },
        { op: 'measure_geometry', args: {} },
        { op: 'inspect', args: {} },
        { op: 'save_blend', args: { path: 'assets/application/scene.blend' } }
      ]
    });
    const afterInvoke = blenderRuns;
    const first = await tools.application_discover.execute({});
    const afterFirstDiscover = blenderRuns;
    const second = await tools.application_discover.execute({});
    const afterSecondDiscover = blenderRuns;
    assert.equal(first.construction?.geometryAlgorithms?.parts?.length > 0, true);
    assert.equal(second.construction?.geometryAlgorithms?.parts?.length > 0, true);
    assert.equal(afterFirstDiscover, afterInvoke, 'first discover should reuse the invoke measurement');
    assert.equal(afterSecondDiscover, afterFirstDiscover, 'second discover should not inspect the scene again');
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});

test('rollback verification reads structural feedback only after the async result resolves', async () => {
  const source = await readFile(path.join(repoRoot, 'src/core/application-bridge-tools.mjs'), 'utf8');
  const broken = source.split('\n').filter(line =>
    /await structuralFeedback\(/.test(line) && /\.structuralVerification/.test(line) && !/\(await structuralFeedback\(/.test(line));
  assert.deepEqual(broken, []);
  const bound = source.split('\n').filter(line => /\(await structuralFeedback\(/.test(line) && /\.structuralVerification/.test(line));
  assert.equal(bound.length, 4);
});

test('invalid exported bytes fail the structural doctor', () => {
  const report = inspectChatAssetGlb(Buffer.from('not-a-glb'), { profile: 'generic' });
  assert.equal(report.status, 'failed');
});


test('authored sweep planning is reachable through application invoke and cannot silently execute', async () => {
  const { tools } = toolsFor(tmpdir(), undefined, 'An original asymmetric organism with a central volume and two independently curved limbs.');
  const authoredSkeleton = { sweeps: [] };
  assert.ok(tools.application_invoke.inputSchema.properties.authoredSkeleton);
  const rejected = await tools.application_invoke.execute({ applicationId: 'blender', authoredSkeleton, useDiscoveredComposition: true });
  assert.equal(rejected.status, 'blocked');
  assert.equal(rejected.planning.status, 'not_run');
  assert.match(rejected.planning.reason, /^AUTHORED_SWEEP/);
  assert.deepEqual(rejected.planning.operations, []);
  const ambiguous = await tools.application_invoke.execute({ applicationId: 'blender', authoredSkeleton, operations: [{ op: 'reset_scene', args: {} }] });
  assert.equal(ambiguous.reason, 'AUTHORED_SWEEP_REQUIRES_PLANNING_ONLY');
});


test('application invoke preserves authored coordinates through the native planning boundary', async () => {
  const requirements = 'A strange creature with a mantle and two curling tentacles, connected to its body.';
  const { tools } = toolsFor(tmpdir(), undefined, requirements);
  const structure = deriveCreativeGeometryStructure(requirements);
  const sweeps = structure.parts.flatMap(part => Array.from({ length: part.count ?? 1 }, (_, index) => ({
    kind: 'sweep', name: part.role + '_' + index, semanticId: part.id ?? part.role,
    points: [[index, 0, 0], [index + 0.1, 0.2, 0.4], [index + 0.3, 0.3, 1]], radii: [0.2, 0.3, 0.1]
  })));
  assert.ok(sweeps.length > 0);
  const result = await tools.application_invoke.execute({ applicationId: 'blender', useDiscoveredComposition: true, authoredSkeleton: { sweeps } });
  assert.equal(result.status, 'blocked');
  assert.equal(result.reason, 'BLENDER_PLANNING_COMPOSITION_ONLY');
  assert.equal(result.planning.status, 'ready');
  assert.equal(result.planning.planningOnly, true);
  assert.equal(result.planning.recipeUsed, false);
  const mesh = result.planning.operations.find(op => op.op === 'add_sdf_mesh');
  assert.ok(mesh);
  assert.deepEqual(mesh.args.primitives.map(p => p.points), sweeps.map(p => p.points));
  assert.deepEqual(mesh.args.primitives.map(p => p.radii), sweeps.map(p => p.radii));
});
