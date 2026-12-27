import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createLocalBlenderRunner } from '../src/adapters/blender/local-blender-runner.mjs';
import { createApplicationBridgeTools } from '../src/core/application-bridge-tools.mjs';
import { ToolRegistry } from '../src/core/tool-registry.mjs';
import {
  assessNativeConstructionFeasibility,
  selectCreativeConstructionMethod
} from '../src/core/creative-construction-method.mjs';
import { discoverNeuralGeometryProviders } from '../src/core/neural-geometry-provider.mjs';
import { auditCapabilityConnections } from '../src/core/capability-connection-audit.mjs';
import { animationObservationCurrent } from '../src/asset3d/stored-glb-dna.mjs';
import { constructionFinishGuard } from '../src/core/construction-finish-guard.mjs';
import { BLENDER_BRIDGE_OPS } from '../src/core/blender-operations.mjs';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const blenderAvailable = await createLocalBlenderRunner({
  workspace: tmpdir(),
  scriptPath: path.join(repoRoot, 'src/core/blender-bridge.py')
}).observe().then(observation => observation.blenderAvailable === true).catch(() => false);

const UNSEEN = 'Build an original asymmetric tide-crawler: a low mechanical hull offset to the left, three uneven articulated stilts, a translucent organic sail on the right, rusted metal on the hull, wet hide on the sail, the sail must stay above the hull, and a slow scanning motion of the sail spar.';

test('unseen construction requirements are extracted without a creature recipe', () => {
  const method = selectCreativeConstructionMethod({
    requirements: UNSEEN,
    blenderAvailable: true
  });
  assert.equal(method.requirements.assumedHumanoid, false);
  assert.equal(method.requirements.recipeRejected, false);
  assert.equal(method.feasibility.needs.rig, true);
  assert.equal(method.feasibility.needs.animation, true);
  assert.equal(method.feasibility.needs.materials, true);
  assert.equal(method.method, 'structured_blender');
  assert.equal(method.recipeFallback, false);
  assert.equal(method.requirements.requested.articulation.includes('original'), false);
  assert.equal(method.structure.parts.find(part => part.role === 'stilt')?.count, 3);
  assert.equal(method.composition.status, 'not_run');
});

test('a valid construction capability is discovered through the real registry', () => {
  const registry = new ToolRegistry();
  for (const tool of createApplicationBridgeTools({
    localBlender: {
      observe: async () => ({ blenderAvailable: true, toolchain: [{ name: 'blender', available: true }] }),
      blendExists: async () => false,
      run: async () => ({ status: 'failed', reason: 'NOT_USED' })
    },
    projectId: 'adaptive-registry',
    missionRequirements: UNSEEN
  })) registry.register(tool);
  assert.equal(registry.get('application_discover')?.name, 'application_discover');
  assert.equal(registry.get('application_invoke')?.name, 'application_invoke');
  assert.equal(BLENDER_BRIDGE_OPS.includes('add_armature'), true);
  assert.equal(BLENDER_BRIDGE_OPS.includes('add_metaball'), true);
});

test('missing prerequisites are identified before execution', () => {
  const feasibility = assessNativeConstructionFeasibility({
    requirements: UNSEEN,
    blenderAvailable: true,
    blenderOperations: BLENDER_BRIDGE_OPS.filter(op => op !== 'add_armature' && op !== 'bind_mesh')
  });
  assert.equal(feasibility.needs.rig, true);
  assert.equal(feasibility.supported.rig, false);
  assert.equal(feasibility.missingOperations.includes('add_armature'), true);
  const method = selectCreativeConstructionMethod({
    requirements: UNSEEN,
    blenderAvailable: true,
    blenderOperations: BLENDER_BRIDGE_OPS.filter(op => op !== 'add_armature' && op !== 'bind_mesh')
  });
  assert.equal(method.method, null);
  assert.equal(method.reason, 'NATIVE_REQUIREMENT_UNMET');
});

test('compatible construction methods are compared and unauthorized geometry is rejected', () => {
  const method = selectCreativeConstructionMethod({
    requirements: UNSEEN,
    blenderAvailable: true,
    graphCompilerAvailable: true,
    falConfigured: true,
    voyagerConfigured: true,
    imageProviderConfigured: true,
    paidBudgetAuthorized: true,
    remainingUsd: 5
  });
  assert.equal(method.candidateMethods.some(item => item.method === 'structured_blender' && item.feasible === true), true);
  assert.equal(method.candidateMethods.some(item => item.method === 'hybrid_creative_compute_then_blender' && item.feasible === false), true);
  assert.equal(method.method, 'structured_blender');
  const graphOnly = selectCreativeConstructionMethod({
    requirements: 'a simple wooden crate',
    blenderAvailable: false,
    graphCompilerAvailable: true
  });
  assert.equal(graphOnly.method, 'asset_graph');
});

test('methods that cannot satisfy hard requirements are rejected', () => {
  const method = selectCreativeConstructionMethod({
    requirements: UNSEEN,
    blenderAvailable: true,
    blenderOperations: ['add_primitive', 'export_glb']
  });
  assert.equal(method.method, null);
  assert.equal(method.feasibility.hardMissing.includes('rig'), true);
  assert.equal(method.feasibility.hardMissing.includes('animation'), true);
});

test('unauthorized external 3D APIs are not selected', () => {
  const discovered = discoverNeuralGeometryProviders({
    observation: { toolchain: [] },
    falConfigured: true,
    voyagerConfigured: true,
    paidBudgetAuthorized: true,
    remainingUsd: 5
  });
  assert.equal(discovered.providers.find(item => item.id === 'fal-ai/trellis-2')?.authorized, false);
  assert.equal(discovered.providers.find(item => item.id === 'trellis-turbo')?.reason, 'PROVIDER_NOT_AUTHORIZED');
  const method = selectCreativeConstructionMethod({
    requirements: 'original organic cinematic boss',
    blenderAvailable: true,
    falConfigured: true,
    voyagerConfigured: true,
    paidBudgetAuthorized: true,
    remainingUsd: 5
  });
  assert.notEqual(method.method, 'hybrid_creative_compute_then_blender');
  assert.equal(method.selectedProvider, null);
  assert.equal(method.unauthorizedProviders.includes('fal-ai/trellis-2'), true);
});

test('source presence is not treated as a production connection', () => {
  const audit = auditCapabilityConnections({
    connections: [{
      from: 'selectCreativeConstructionMethod',
      to: 'application_discover',
      evidence: 'selectCreativeConstructionMethod'
    }],
    sourceFiles: [{
      path: 'src/core/application-bridge-tools.mjs',
      content: 'selectCreativeConstructionMethod({'
    }]
  });
  assert.equal(audit.connections[0].sourcePresent, true);
  assert.equal(audit.connections[0].connectionLevel, 'source_present');
  assert.equal(audit.connections[0].productionConnected, false);
  const verified = auditCapabilityConnections({
    connections: [{
      from: 'application_discover',
      to: 'application_invoke',
      evidence: 'selectCreativeConstructionMethod',
      importEvidence: 'import { selectCreativeConstructionMethod }',
      registrationEvidence: "name: 'application_discover'",
      entrypointEvidence: 'createApplicationBridgeTools',
      executionReceipt: { name: 'application_discover', status: 'ok', outputDigest: 'out-1' },
      consumerReceipt: { name: 'application_invoke', status: 'ok', inputDigest: 'out-1' },
      consumedByNext: true,
      independentVerification: 'passed',
      independentVerifierId: 'independent-verifier',
      constructorId: 'operator'
    }],
    sourceFiles: [{
      path: 'src/core/application-bridge-tools.mjs',
      content: "import { selectCreativeConstructionMethod }\nname: 'application_discover'\ncreateApplicationBridgeTools\nselectCreativeConstructionMethod"
    }, {
      path: 'src/runner/chat-runtime.mjs',
      content: 'createApplicationBridgeTools'
    }]
  });
  assert.equal(verified.connections[0].productionConnected, true);
  const unbound = auditCapabilityConnections({
    connections: [{
      from: 'missing-from',
      to: 'missing-to',
      evidence: 'absent-needle',
      executionReceipt: { name: 'unrelated', status: 'ok' },
      consumerReceipt: { name: 'also-unrelated', status: 'ok' },
      consumedByNext: true,
      independentVerification: 'passed',
      independentVerifierId: 'independent-verifier'
    }],
    sourceFiles: [{ path: 'src/core/runtime.mjs', content: 'no matching evidence' }]
  });
  assert.equal(unbound.connections[0].productionConnected, false);
  assert.equal(unbound.connections[0].independentlyVerified, false);
});

test('stale animation observations are invalidated after a revision', () => {
  assert.equal(animationObservationCurrent({ sceneDigest: 'a'.repeat(64) }, 'a'.repeat(64)), true);
  assert.equal(animationObservationCurrent({ sceneDigest: 'a'.repeat(64) }, 'b'.repeat(64)), false);
});

test('completion is refused while required construction steps remain unverified', () => {
  const blocked = constructionFinishGuard([], {
    goal: 'Create an original 3D model of an asymmetric tide-crawler',
    available: true
  });
  assert.equal(blocked.reason, 'MODEL_DELIVERY_INCOMPLETE');
});

test('Blender construction preserves verified geometry, invalidates stale observations and resumes', { skip: !blenderAvailable }, async () => {
  const workspace = await mkdtemp(path.join(tmpdir(), 'nyaninja-adaptive-'));
  try {
    const localBlender = createLocalBlenderRunner({
      workspace,
      scriptPath: path.join(repoRoot, 'src/core/blender-bridge.py')
    });
    const tools = Object.fromEntries(createApplicationBridgeTools({
      localBlender,
      projectId: 'adaptive-blender',
      missionRequirements: UNSEEN,
      getMissionRunFence: () => ({ projectId: 'adaptive-blender', missionId: 'mission-adaptive', runId: 'run-adaptive' })
    }).map(tool => [tool.name, tool]));
    const discovered = await tools.application_discover.execute({});
    assert.equal(discovered.construction.method, 'structured_blender');
    assert.equal(discovered.construction.feasibility.needs.animation, true);
    const constructed = await tools.application_invoke.execute({
      applicationId: 'blender',
      resetScene: true,
      operations: [
        { op: 'reset_scene', args: {} },
        { op: 'add_primitive', args: { kind: 'cube', name: 'Hull', location: [-0.25, 0, 0.35], scale: [0.7, 0.38, 0.16] } },
        { op: 'add_primitive', args: { kind: 'cylinder', name: 'StiltA', location: [-0.55, -0.18, 0.18], scale: [0.05, 0.05, 0.22] } },
        { op: 'add_primitive', args: { kind: 'cylinder', name: 'StiltB', location: [-0.1, 0.22, 0.16], scale: [0.045, 0.045, 0.2] } },
        { op: 'add_primitive', args: { kind: 'cylinder', name: 'StiltC', location: [0.18, -0.12, 0.15], scale: [0.04, 0.04, 0.18] } },
        { op: 'add_primitive', args: { kind: 'plane', name: 'Sail', location: [0.42, 0.08, 0.95], scale: [0.28, 0.42, 1] } },
        { op: 'add_material', args: { name: 'RustHull', object: 'Hull', color: [0.42, 0.2, 0.1], roughness: 0.72, metallic: 0.55 } },
        { op: 'add_material', args: { name: 'StiltMetal', object: 'StiltA', color: [0.35, 0.22, 0.14], roughness: 0.6, metallic: 0.7 } },
        { op: 'add_material', args: { name: 'StiltMetal', object: 'StiltB', color: [0.35, 0.22, 0.14], roughness: 0.6, metallic: 0.7 } },
        { op: 'add_material', args: { name: 'StiltMetal', object: 'StiltC', color: [0.35, 0.22, 0.14], roughness: 0.6, metallic: 0.7 } },
        { op: 'add_material', args: { name: 'WetHide', object: 'Sail', color: [0.18, 0.32, 0.34], roughness: 0.35, metallic: 0.05 } },
        { op: 'add_armature', args: { name: 'Rig', bones: [
          { name: 'hull', head: [-0.25, 0, 0.2], tail: [-0.25, 0, 0.5] },
          { name: 'spar', parent: 'hull', head: [0.1, 0.05, 0.55], tail: [0.42, 0.08, 1.15] }
        ] } },
        { op: 'bind_mesh', args: { mesh: 'Hull', armature: 'Rig' } },
        { op: 'bind_mesh', args: { mesh: 'StiltA', armature: 'Rig' } },
        { op: 'bind_mesh', args: { mesh: 'StiltB', armature: 'Rig' } },
        { op: 'bind_mesh', args: { mesh: 'StiltC', armature: 'Rig' } },
        { op: 'bind_mesh', args: { mesh: 'Sail', armature: 'Rig' } },
        { op: 'add_action', args: { armature: 'Rig', name: 'Scan', keyframes: [
          { bone: 'spar', frame: 1, rotation: [0, 0, 0] },
          { bone: 'spar', frame: 16, rotation: [0, 0.2, 0] },
          { bone: 'spar', frame: 32, rotation: [0, 0, 0] }
        ] } },
        { op: 'add_camera', args: { name: 'Camera', location: [2.8, -2.6, 1.6], lookAt: [0, 0, 0.5] } },
        { op: 'add_light', args: { name: 'Sun', kind: 'SUN', location: [3, -1, 4] } }
      ]
    });
    assert.equal(constructed.status, 'ok');
    const hull = constructed.observation.objects.find(item => item.name === 'Hull');
    assert.ok(hull);
    const sampled = await tools.application_invoke.execute({
      applicationId: 'blender',
      operations: [{ op: 'sample_motion', args: { armature: 'Rig', frameStart: 1, frameEnd: 32 } }]
    });
    assert.equal(typeof sampled.motionSamples[0].sceneDigest, 'string');
    const sampleDigest = sampled.motionSamples[0].sceneDigest;
    const mutated = await tools.application_invoke.execute({
      applicationId: 'blender',
      operations: [{ op: 'transform', args: { name: 'Sail', location: [0.42, 0.08, 1.05] } }]
    });
    assert.equal(mutated.status, 'ok');
    assert.notEqual(mutated.sceneDigest, sampleDigest);
    assert.equal(animationObservationCurrent({ sceneDigest: sampleDigest }, mutated.sceneDigest), false);
    const preserved = mutated.observation.objects.find(item => item.name === 'Hull');
    assert.deepEqual(preserved.location, hull.location);
    await rm(path.join(workspace, 'assets/application/scene.blend'), { force: true });
    const resumed = await tools.application_observe.execute({});
    assert.equal(resumed.status, 'observed');
    assert.equal(resumed.sceneDigest, mutated.sceneDigest);
    const stale = await tools.application_visual_observe.execute({
      views: ['front'],
      expectedSceneDigest: sampleDigest
    });
    assert.notEqual(stale.status, 'ok');
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});
