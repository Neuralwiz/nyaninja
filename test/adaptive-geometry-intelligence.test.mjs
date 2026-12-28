import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { deriveCreativeRequirements, deriveStructuralRequirements } from '../src/core/creative-identity.mjs';
import { selectCreativeConstructionMethod, selectGeometryAlgorithms } from '../src/core/creative-construction-method.mjs';
import { assessAlgorithmCompositionCompatibility } from '../src/core/algorithm-composition.mjs';
import { createAlgorithmContract } from '../src/core/algorithm-contract.mjs';
import { proposeStructuralCorrections, verifyStructuralRequirements } from '../src/core/creative-structural-verification.mjs';
import { createLocalBlenderRunner } from '../src/adapters/blender/local-blender-runner.mjs';
import { createApplicationBridgeTools } from '../src/core/application-bridge-tools.mjs';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const blenderAvailable = await createLocalBlenderRunner({
  workspace: tmpdir(),
  scriptPath: path.join(repoRoot, 'src/core/blender-bridge.py')
}).observe().then(observation => observation.blenderAvailable === true).catch(() => false);

export const CRANE = 'Construct an original asymmetric observatory crane: a triangular iron base, a single hinged boom angled upward, a counterweight hanging below the pivot, the boom must extend farther than the base, and a slow scanning rotation of the boom.';
export const JELLY = 'Build a radially symmetric lantern-jelly: a translucent bell centered above four equal trailing ribbons, a dim inner core, the ribbons must hang below the bell, and a gentle pulsing motion of the bell.';

test('unseen briefs extract parts, relations, symmetry and motion without a creature recipe', () => {
  const crane = deriveStructuralRequirements(CRANE);
  const jelly = deriveStructuralRequirements(JELLY);
  assert.deepEqual(crane.parts.map(part => part.name), ['base', 'boom', 'counterweight', 'pivot']);
  assert.equal(crane.symmetry.asymmetric, true);
  assert.equal(crane.constraints.some(item => item.kind === 'extent' && item.subject === 'boom' && item.object === 'base'), true);
  assert.equal(crane.articulations.includes('boom'), true);
  assert.equal(crane.motions[0]?.subject, 'boom');
  assert.equal(jelly.parts.find(part => part.name === 'ribbon')?.count, 4);
  assert.equal(jelly.parts.some(part => part.name === 'bell'), true);
  assert.equal(jelly.parts.some(part => part.name === 'core'), true);
  assert.equal(jelly.symmetry.radial, true);
  assert.equal(jelly.constraints.some(item => item.subject === 'ribbon' && item.relation === 'below' && item.object === 'bell'), true);
  assert.equal(crane.recipeUsed, false);
  assert.equal(jelly.assumedHumanoid, false);
});

test('requirement tokens no longer treat original or right as articulation', () => {
  const derived = deriveCreativeRequirements(CRANE);
  assert.equal(derived.requested.articulation.includes('original'), false);
  assert.equal(derived.requested.articulation.includes('hinged'), true);
  const tide = deriveCreativeRequirements('a sail on the right of an original hull');
  assert.equal(tide.requested.articulation.includes('right'), false);
  assert.equal(tide.requested.articulation.includes('original'), false);
});

test('geometry algorithms follow the requested structures', () => {
  const crane = selectGeometryAlgorithms({ requirements: CRANE, blenderAvailable: true });
  const jelly = selectGeometryAlgorithms({ requirements: JELLY, blenderAvailable: true });
  assert.equal(crane.parts.find(part => part.part === 'base')?.operation, 'add_primitive');
  assert.equal(crane.parts.find(part => part.part === 'boom')?.operation, 'add_primitive');
  assert.equal(jelly.parts.find(part => part.part === 'bell')?.operation, 'add_metaball');
  assert.equal(jelly.parts.find(part => part.part === 'ribbon')?.operation, 'add_curve');
  assert.notDeepEqual(crane.operations, jelly.operations);
  assert.equal(crane.composition.verification, 'not_run');
  const method = selectCreativeConstructionMethod({ requirements: JELLY, blenderAvailable: true });
  assert.equal(method.method, 'structured_blender');
  assert.equal(method.geometryAlgorithms.operations.includes('add_metaball'), true);
  assert.equal(method.feasibility.needs.rig, true);
  assert.equal(method.selectedProvider, null);
});

test('incompatible algorithm contracts are not composed', () => {
  const meshOut = createAlgorithmContract({
    algorithmId: 'blender_add_primitive_v1',
    sourceDigest: 'a'.repeat(64),
    inputSchema: { type: 'object', required: [], properties: {} },
    outputSchema: { type: 'object', required: ['mesh'], properties: { mesh: { type: 'string' } } },
    postconditions: ['mesh_present']
  });
  const rigIn = createAlgorithmContract({
    algorithmId: 'blender_add_armature_v1',
    sourceDigest: 'b'.repeat(64),
    inputSchema: { type: 'object', required: ['rig'], properties: { rig: { type: 'string' } } },
    outputSchema: { type: 'object', required: ['clip'], properties: { clip: { type: 'string' } } },
    preconditions: ['rig_present'],
    postconditions: ['clip_present']
  });
  const rejected = assessAlgorithmCompositionCompatibility({
    steps: [
      { contract: meshOut, effects: ['application.mutate'] },
      { contract: rigIn, effects: ['application.mutate'] }
    ],
    allowedEffects: ['application.mutate']
  });
  assert.equal(rejected.compatible, false);
  const denied = assessAlgorithmCompositionCompatibility({
    steps: [
      { contract: meshOut, effects: ['application.mutate'] },
      { contract: createAlgorithmContract({
        algorithmId: 'blender_add_material_v1',
        sourceDigest: 'c'.repeat(64),
        inputSchema: { type: 'object', required: ['mesh'], properties: { mesh: { type: 'string' } } },
        outputSchema: { type: 'object', required: ['mesh', 'material'], properties: { mesh: { type: 'string' }, material: { type: 'string' } } },
        preconditions: ['mesh_present'],
        postconditions: ['mesh_present', 'material_present']
      }), effects: ['network'] }
    ],
    allowedEffects: ['application.mutate']
  });
  assert.equal(denied.compatible, false);
});

test('structural verification binds objects and proposes targeted corrections', () => {
  const observation = {
    sceneDigest: 'd'.repeat(64),
    objects: [
      { name: 'Bell', type: 'META', location: [0, 0, 0.9], scale: [1, 1, 1] },
      { name: 'RibbonA', type: 'CURVE', location: [0.2, 0, 1.2], scale: [1, 1, 1] },
      { name: 'Core', type: 'MESH', location: [0, 0, 0.9], scale: [0.2, 0.2, 0.2] }
    ],
    actions: []
  };
  const failed = verifyStructuralRequirements({ requirements: JELLY, observation });
  assert.equal(failed.status, 'failed');
  assert.equal(failed.unsatisfied.some(item => item.kind === 'count' && item.part === 'ribbon'), true);
  assert.equal(failed.unsatisfied.some(item => item.kind === 'elevation' && item.subject === 'ribbon'), true);
  const repair = proposeStructuralCorrections({
    verification: failed,
    observation,
    algorithms: selectGeometryAlgorithms({ requirements: JELLY, blenderAvailable: true }).parts
  });
  assert.equal(repair.regenerateEntireAsset, false);
  assert.equal(repair.preserveUnaffected, true);
  assert.equal(repair.operations.some(item => item.op === 'add_curve'), true);
  assert.equal(repair.preservedObjects.includes('Bell'), true);
});

test('spatial, rig and motion checks cover every bound instance and subject', () => {
  const mixedRibbons = verifyStructuralRequirements({
    requirements: JELLY,
    observation: {
      objects: [
        { name: 'Bell', type: 'MESH', location: [0, 0, 0.9], parent: 'Rig' },
        { name: 'RibbonA', type: 'MESH', location: [0.2, 0, 0.4], parent: 'Rig' },
        { name: 'RibbonB', type: 'MESH', location: [-0.2, 0, 1.3], parent: 'Rig' },
        { name: 'RibbonC', type: 'MESH', location: [0, 0.2, 0.4], parent: 'Rig' },
        { name: 'RibbonD', type: 'MESH', location: [0, -0.2, 0.4], parent: 'Rig' },
        { name: 'Core', type: 'MESH', location: [0, 0, 0.9], parent: 'Rig' },
        { name: 'Rig', type: 'ARMATURE' }
      ],
      actions: [{ name: 'Pulse', channels: [{ dataPath: 'pose.bones["bell"].rotation_euler' }] }]
    }
  });
  assert.equal(mixedRibbons.status, 'failed');
  assert.equal(mixedRibbons.unsatisfied.some(item => item.kind === 'elevation' && item.instance === 'RibbonB'), true);

  const unboundRig = verifyStructuralRequirements({
    requirements: CRANE,
    observation: {
      objects: [
        { name: 'Base', type: 'MESH', location: [0, 0, 0.2], bounds: { size: [0.8, 0.8, 0.3] } },
        { name: 'Boom', type: 'MESH', location: [0.5, 0, 0.7], bounds: { size: [1.6, 0.1, 0.1] } },
        { name: 'Counterweight', type: 'MESH', location: [-0.3, 0, 0.1], bounds: { size: [0.2, 0.2, 0.2] } },
        { name: 'Pivot', type: 'MESH', location: [0, 0, 0.4], bounds: { size: [0.1, 0.1, 0.2] } },
        { name: 'OtherRig', type: 'ARMATURE' }
      ],
      actions: [{ name: 'Idle', channels: [{ dataPath: 'pose.bones["root"].rotation_euler' }] }]
    }
  });
  assert.equal(unboundRig.status, 'failed');
  assert.equal(unboundRig.unsatisfied.some(item => item.reason === 'SUBJECT_NOT_BOUND_TO_ARMATURE'), true);
  assert.equal(unboundRig.unchecked.some(item => item.reason === 'MOTION_NOT_MEASURED'), true);

  const appliedScale = verifyStructuralRequirements({
    requirements: CRANE,
    observation: {
      objects: [
        { name: 'Base', type: 'MESH', location: [0, 0, 0.2], scale: [1, 1, 1], bounds: { size: [0.8, 0.8, 0.3] }, parent: 'Rig' },
        { name: 'Boom', type: 'MESH', location: [0.5, 0, 0.7], scale: [1, 1, 1], bounds: { size: [1.8, 0.12, 0.12] }, parent: 'Rig' },
        { name: 'Counterweight', type: 'MESH', location: [-0.3, 0, 0.1], scale: [1, 1, 1], bounds: { size: [0.2, 0.2, 0.2] }, parent: 'Rig' },
        { name: 'Pivot', type: 'MESH', location: [0, 0, 0.4], scale: [1, 1, 1], bounds: { size: [0.1, 0.1, 0.2] }, parent: 'Rig' },
        { name: 'Rig', type: 'ARMATURE' }
      ],
      actions: [{ name: 'Scan', channels: [{ dataPath: 'pose.bones["boom"].rotation_euler' }] }]
    }
  });
  assert.equal(appliedScale.unsatisfied.some(item => item.kind === 'extent'), false);
});

test('armature bones satisfy named structures and world location drives spatial checks', () => {
  const tide = 'Build an original asymmetric tide-crawler: a low mechanical hull offset to the left, three uneven articulated stilts, a translucent organic sail on the right, rusted metal on the hull, wet hide on the sail, the sail must stay above the hull, and a slow scanning motion of the sail spar.';
  const observation = {
    objects: [
      { name: 'Hull', type: 'MESH', location: [-0.25, 0, 0.35], parent: 'Rig' },
      { name: 'StiltA', type: 'MESH', location: [-0.55, -0.18, 0.18], parent: 'Rig' },
      { name: 'StiltB', type: 'MESH', location: [-0.1, 0.22, 0.16], parent: 'Rig' },
      { name: 'StiltC', type: 'MESH', location: [0.18, -0.12, 0.15], parent: 'Rig' },
      { name: 'Sail', type: 'MESH', location: [0.42, 0.08, 0.95], parent: 'Rig' },
      { name: 'Rig', type: 'ARMATURE', bones: [
        { name: 'hull', worldTail: [-0.25, 0, 0.5] },
        { name: 'spar', worldTail: [0.42, 0.08, 1.15] }
      ] }
    ],
    actions: [{ name: 'Scan', channels: [{ dataPath: 'pose.bones["spar"].rotation_euler' }] }]
  };
  const verified = verifyStructuralRequirements({ requirements: tide, observation });
  assert.equal(verified.bindings.find(item => item.part === 'spar')?.objects[0], undefined);
  assert.equal(verified.missing.includes('spar'), true);
  assert.equal(verified.status, 'failed');
  const repair = proposeStructuralCorrections({ verification: verified, observation });
  assert.equal(repair.operations.some(item => item.op === 'add_curve' && item.args?.name === 'Spar'), false);

  const worldAxis = verifyStructuralRequirements({
    requirements: JELLY,
    observation: {
      objects: [
        { name: 'Bell', type: 'MESH', location: [0, 0, 0], worldLocation: [0, 0, 0.95], parent: 'Rig' },
        { name: 'RibbonA', type: 'MESH', location: [0.2, 0, 0], worldLocation: [0.2, 0, 0.42], parent: 'Rig' },
        { name: 'RibbonB', type: 'MESH', location: [-0.2, 0, 0], worldLocation: [-0.2, 0, 0.42], parent: 'Rig' },
        { name: 'RibbonC', type: 'MESH', location: [0, 0.2, 0], worldLocation: [0, 0.2, 0.42], parent: 'Rig' },
        { name: 'RibbonD', type: 'MESH', location: [0, -0.2, 0], worldLocation: [0, -0.2, 0.42], parent: 'Rig' },
        { name: 'Core', type: 'MESH', location: [0, 0, 0], worldLocation: [0, 0, 0.95], parent: 'Rig' },
        { name: 'Rig', type: 'ARMATURE' }
      ],
      actions: [{ name: 'Pulse', channels: [{ dataPath: 'pose.bones["bell"].rotation_euler' }] }]
    }
  });
  assert.equal(worldAxis.status, 'not_run');
  assert.equal(worldAxis.unchecked.some(item => item.reason === 'MOTION_NOT_MEASURED'), true);
});

test('named empty meshes do not satisfy requested structures', () => {
  const emptyBell = verifyStructuralRequirements({
    requirements: JELLY,
    observation: {
      objects: [
        { name: 'Bell', type: 'MESH', location: [0, 0, 0.95], vertices: 0, bounds: { size: [0, 0, 0] }, parent: 'Rig' },
        { name: 'RibbonA', type: 'MESH', location: [0.2, 0, 0.42], vertices: 72, parent: 'Rig' },
        { name: 'RibbonB', type: 'MESH', location: [-0.2, 0, 0.42], vertices: 72, parent: 'Rig' },
        { name: 'RibbonC', type: 'MESH', location: [0, 0.2, 0.42], vertices: 72, parent: 'Rig' },
        { name: 'RibbonD', type: 'MESH', location: [0, -0.2, 0.42], vertices: 72, parent: 'Rig' },
        { name: 'Core', type: 'MESH', location: [0, 0, 0.95], vertices: 48, parent: 'Rig' },
        { name: 'Rig', type: 'ARMATURE' }
      ],
      actions: [{ name: 'Pulse', channels: [{ dataPath: 'pose.bones["bell"].rotation_euler' }] }]
    }
  });
  assert.equal(emptyBell.status, 'failed');
  assert.equal(emptyBell.unsatisfied.some(item => item.kind === 'empty_geometry' && item.part === 'bell'), true);
  assert.equal(emptyBell.bindings.find(item => item.part === 'bell')?.satisfied, false);
});

test('Blender scenes are verified against two unseen structural briefs', { skip: !blenderAvailable }, async () => {
  const workspace = await mkdtemp(path.join(tmpdir(), 'nyaninja-geometry-'));
  try {
    const localBlender = createLocalBlenderRunner({
      workspace,
      scriptPath: path.join(repoRoot, 'src/core/blender-bridge.py')
    });
    const craneTools = Object.fromEntries(createApplicationBridgeTools({
      localBlender,
      projectId: 'geometry-crane',
      missionRequirements: CRANE,
      getMissionRunFence: () => ({ projectId: 'geometry-crane', missionId: 'mission-crane', runId: 'run-crane' })
    }).map(tool => [tool.name, tool]));
    const discovered = await craneTools.application_discover.execute({});
    assert.equal(discovered.construction.geometryAlgorithms.parts.some(part => part.part === 'boom'), true);
    const constructed = await craneTools.application_invoke.execute({
      applicationId: 'blender',
      resetScene: true,
      operations: [
        { op: 'reset_scene', args: {} },
        { op: 'add_primitive', args: { kind: 'cone', name: 'Base', location: [0, 0, 0.18], scale: [0.42, 0.42, 0.18] } },
        { op: 'add_primitive', args: { kind: 'cube', name: 'Boom', location: [0.55, 0, 0.72], scale: [0.95, 0.08, 0.08] } },
        { op: 'add_primitive', args: { kind: 'cube', name: 'Counterweight', location: [-0.28, 0, 0.16], scale: [0.16, 0.16, 0.16] } },
        { op: 'add_primitive', args: { kind: 'cylinder', name: 'Pivot', location: [0, 0, 0.42], scale: [0.06, 0.06, 0.12] } },
        { op: 'add_material', args: { name: 'Iron', object: 'Base', color: [0.25, 0.25, 0.27], metallic: 0.8, roughness: 0.4 } },
        { op: 'add_armature', args: { name: 'Rig', bones: [
          { name: 'pivot', head: [0, 0, 0.3], tail: [0, 0, 0.5] },
          { name: 'boom', parent: 'pivot', head: [0, 0, 0.5], tail: [1.1, 0, 0.85] }
        ] } },
        { op: 'bind_mesh', args: { mesh: 'Base', armature: 'Rig' } },
        { op: 'bind_mesh', args: { mesh: 'Boom', armature: 'Rig' } },
        { op: 'bind_mesh', args: { mesh: 'Counterweight', armature: 'Rig' } },
        { op: 'bind_mesh', args: { mesh: 'Pivot', armature: 'Rig' } },
        { op: 'add_action', args: { armature: 'Rig', name: 'Scan', keyframes: [
          { bone: 'boom', frame: 1, rotation: [0, 0, 0] },
          { bone: 'boom', frame: 16, rotation: [0, 0, 0.25] },
          { bone: 'boom', frame: 32, rotation: [0, 0, 0] }
        ] } },
        { op: 'add_camera', args: { name: 'Camera', location: [2.6, -2.4, 1.5], lookAt: [0.2, 0, 0.4] } },
        { op: 'add_light', args: { name: 'Sun', kind: 'SUN', location: [3, -1, 4] } }
      ]
    });
    assert.equal(constructed.status, 'ok');
    assert.equal(constructed.structuralVerification.status, 'passed');
    assert.equal(constructed.mission.missionId, 'mission-crane');
    const broken = await craneTools.application_invoke.execute({
      applicationId: 'blender',
      operations: [{ op: 'transform', args: { name: 'Counterweight', location: [-0.28, 0, 0.82] } }]
    });
    assert.equal(broken.structuralVerification.status, 'failed');
    assert.equal(broken.structuralRepair.regenerateEntireAsset, false);
    assert.equal(broken.structuralRepair.preservedObjects.includes('Base'), true);
    const repaired = await craneTools.application_invoke.execute({
      applicationId: 'blender',
      operations: broken.structuralRepair.operations
    });
    assert.equal(repaired.structuralVerification.status, 'passed');
    const preserved = repaired.observation.objects.find(item => item.name === 'Base');
    assert.deepEqual(preserved.location, constructed.observation.objects.find(item => item.name === 'Base').location);

    const jellyWorkspace = await mkdtemp(path.join(tmpdir(), 'nyaninja-jelly-'));
    try {
      const jellyBlender = createLocalBlenderRunner({
        workspace: jellyWorkspace,
        scriptPath: path.join(repoRoot, 'src/core/blender-bridge.py')
      });
      const jellyTools = Object.fromEntries(createApplicationBridgeTools({
        localBlender: jellyBlender,
        projectId: 'geometry-jelly',
        missionRequirements: JELLY
      }).map(tool => [tool.name, tool]));
      const jelly = await jellyTools.application_invoke.execute({
        applicationId: 'blender',
        resetScene: true,
        operations: [
          { op: 'reset_scene', args: {} },
          { op: 'add_metaball', args: { name: 'Bell', location: [0, 0, 0.95], radius: 0.42 } },
          { op: 'add_metaball', args: { name: 'Core', location: [0, 0, 0.95], radius: 0.16 } },
          { op: 'add_curve', args: { name: 'RibbonA', location: [0.22, 0, 0.42] } },
          { op: 'add_curve', args: { name: 'RibbonB', location: [-0.22, 0, 0.42] } },
          { op: 'add_curve', args: { name: 'RibbonC', location: [0, 0.22, 0.42] } },
          { op: 'add_curve', args: { name: 'RibbonD', location: [0, -0.22, 0.42] } },
          { op: 'add_armature', args: { name: 'Rig', bones: [
            { name: 'bell', head: [0, 0, 0.8], tail: [0, 0, 1.15] }
          ] } },
          { op: 'bind_mesh', args: { mesh: 'Bell', armature: 'Rig' } },
          { op: 'bind_mesh', args: { mesh: 'Core', armature: 'Rig' } },
          { op: 'bind_mesh', args: { mesh: 'RibbonA', armature: 'Rig' } },
          { op: 'bind_mesh', args: { mesh: 'RibbonB', armature: 'Rig' } },
          { op: 'bind_mesh', args: { mesh: 'RibbonC', armature: 'Rig' } },
          { op: 'bind_mesh', args: { mesh: 'RibbonD', armature: 'Rig' } },
          { op: 'add_action', args: { armature: 'Rig', name: 'Pulse', keyframes: [
            { bone: 'bell', frame: 1, rotation: [0, 0, 0] },
            { bone: 'bell', frame: 12, rotation: [0.08, 0, 0] },
            { bone: 'bell', frame: 24, rotation: [0, 0, 0] }
          ] } },
          { op: 'add_camera', args: { name: 'Camera', location: [2.4, -2.2, 1.4], lookAt: [0, 0, 0.6] } },
          { op: 'add_light', args: { name: 'Sun', kind: 'SUN', location: [2, -1, 4] } }
        ]
      });
      assert.equal(jelly.status, 'ok');
      assert.equal(jelly.observation.objects.find(item => item.name === 'Bell')?.vertices > 0, true);
      assert.equal(jelly.observation.objects.find(item => item.name === 'Core')?.vertices > 0, true);
      assert.equal(jelly.structuralVerification.status, 'passed');
      assert.equal(jelly.structuralVerification.bindings.find(item => item.part === 'ribbon')?.observed, 4);
      const visual = await jellyTools.application_visual_observe.execute({
        views: ['front', 'side'],
        requirements: JELLY,
        expectedSceneDigest: jelly.sceneDigest
      });
      assert.equal(visual.structuralVerification.status, 'passed');
      assert.equal(Array.isArray(visual.renders) && visual.renders.length >= 1, true);
    } finally {
      await rm(jellyWorkspace, { recursive: true, force: true });
    }
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});
