import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createLocalBlenderRunner } from '../src/adapters/blender/local-blender-runner.mjs';
import { createApplicationBridgeTools } from '../src/core/application-bridge-tools.mjs';
import { evaluateCreativeStructureSatisfaction } from '../src/core/creative-geometry-structure.mjs';
import { verifyStructuralRequirements } from '../src/core/creative-structural-verification.mjs';
import { proposeTargetedRepairs, groundVisualDefects } from '../src/core/creative-visual-repair.mjs';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const blenderAvailable = await createLocalBlenderRunner({
  workspace: '/tmp',
  scriptPath: path.join(repoRoot, 'src/core/blender-bridge.py')
}).observe().then(observation => observation.blenderAvailable === true).catch(() => false);

const FEN = 'Build an original asymmetric fen-warden: a low chitin carapace offset to the left, three uneven articulated stilts, two feelers on the left, one claw on the right, a translucent vane above the carapace, the vane must stay above the carapace, and a slow scanning motion of the vane.';
const identity = suffix => ({ h: 'a', v: 'b', c: 'c' }[suffix] ?? 'd').repeat(64);

function measured(name, extras = {}) {
  return {
    name,
    type: 'MESH',
    vertices: 8,
    meshIdentity: identity(name[0].toLowerCase()),
    bounds: { min: [-0.2, -0.2, 0], max: [0.2, 0.2, 0.4], size: [0.4, 0.4, 0.4] },
    worldBounds: { min: [-0.2, -0.2, 0], max: [0.2, 0.2, 0.4], size: [0.4, 0.4, 0.4], center: [0, 0, 0.2] },
    worldLocation: [0, 0, 0.2],
    location: [0, 0, 0.2],
    ...extras
  };
}

test('name and location alone do not satisfy a measured spatial requirement', () => {
  const result = evaluateCreativeStructureSatisfaction({
    requirements: 'a hull above the shell',
    observation: {
      sceneDigest: 'a'.repeat(64),
      objects: [
        { name: 'Hull', type: 'MESH', location: [0, 0, 2], worldLocation: [0, 0, 2] },
        { name: 'Shell', type: 'MESH', location: [0, 0, 0], worldLocation: [0, 0, 0] }
      ]
    }
  });
  assert.equal(result.status, 'not_run');
  assert.equal(result.verification.unchecked.some(item => item.reason === 'GEOMETRY_UNMEASURED'), true);
});

test('parenting without matching weights does not satisfy articulation', () => {
  const result = verifyStructuralRequirements({
    requirements: 'an articulated hull',
    observation: {
      objects: [
        measured('Hull', {
          parent: 'Rig',
          vertexGroups: [],
          weightSummary: [],
          weightSummaryComplete: true
        }),
        {
          name: 'Rig',
          type: 'ARMATURE',
          bones: [{ name: 'hull', worldHead: [0, 0, 0.1], worldTail: [0, 0, 0.4] }]
        }
      ]
    }
  });
  assert.equal(result.status, 'failed');
  assert.equal(result.unsatisfied.some(item => item.reason === 'SUBJECT_NOT_BOUND_TO_ARMATURE'), true);
});

test('truncated weight evidence stays not_run instead of unbound', () => {
  const result = verifyStructuralRequirements({
    requirements: 'an articulated hull',
    observation: {
      objects: [
        measured('Hull', {
          parent: 'Rig',
          vertexGroups: ['hull', 'spare'],
          weightSummary: [{ group: 'spare', sampledVertices: 0, meanWeight: 0 }],
          weightSummaryComplete: false
        }),
        {
          name: 'Rig',
          type: 'ARMATURE',
          bones: [{ name: 'hull', worldHead: [0, 0, 0.1], worldTail: [0, 0, 0.4] }]
        }
      ]
    }
  });
  assert.equal(result.status, 'not_run');
  assert.equal(result.unchecked.some(item => item.reason === 'RIG_WEIGHTS_UNMEASURED'), true);
});

test('weighted rig binding requires the matching bone near the mesh', () => {
  const bound = verifyStructuralRequirements({
    requirements: 'an articulated hull',
    observation: {
      objects: [
        measured('Hull', {
          parent: 'Rig',
          vertexGroups: ['hull'],
          weightSummary: [{ group: 'hull', sampledVertices: 8, meanWeight: 1 }],
          weightSummaryComplete: true
        }),
        {
          name: 'Rig',
          type: 'ARMATURE',
          bones: [{ name: 'hull', worldHead: [0, 0, 0.05], worldTail: [0, 0, 0.35] }]
        }
      ]
    }
  });
  assert.equal(bound.status, 'passed');

  const distant = verifyStructuralRequirements({
    requirements: 'an articulated hull',
    observation: {
      objects: [
        measured('Hull', {
          parent: 'Rig',
          vertexGroups: ['hull'],
          weightSummary: [{ group: 'hull', sampledVertices: 8, meanWeight: 1 }],
          weightSummaryComplete: true
        }),
        {
          name: 'Rig',
          type: 'ARMATURE',
          bones: [{ name: 'hull', worldHead: [4, 0, 0], worldTail: [4, 0, 0.4] }]
        }
      ]
    }
  });
  assert.equal(distant.status, 'failed');
  assert.equal(distant.unsatisfied.some(item => item.reason === 'JOINT_AWAY_FROM_MESH'), true);
});

test('mesh translation counts as measured motion even when bones stay still', () => {
  const observation = {
    objects: [
      measured('Vane', { worldLocation: [0.4, 0, 0.9], location: [0.4, 0, 0.9] }),
      measured('Carapace', { worldLocation: [-0.2, 0, 0.2], location: [-0.2, 0, 0.2] })
    ],
    motionMeasurement: {
      status: 'measured',
      sampleCount: 2,
      displaced: true,
      samples: [
        { bones: [{ name: 'vane', head: [0, 0, 0], tail: [0, 0, 1] }], objects: [{ name: 'Vane', worldLocation: [0.4, 0, 0.9] }] },
        { bones: [{ name: 'vane', head: [0, 0, 0], tail: [0, 0, 1] }], objects: [{ name: 'Vane', worldLocation: [0.7, 0, 0.9] }] }
      ]
    }
  };
  const moved = verifyStructuralRequirements({
    requirements: 'a slow scanning motion of the vane',
    observation
  });
  assert.equal(moved.unsatisfied.some(item => item.reason === 'MOTION_STATIC'), false);
});

test('scripted Blender fen-warden keeps measured parts, detects a defect and survives resume', { skip: !blenderAvailable }, async () => {
  const workspace = path.join(repoRoot, 'artifacts/geometry-rig-reconcile');
  await rm(workspace, { recursive: true, force: true });
  await mkdir(path.join(workspace, 'public/assets'), { recursive: true });
  const localBlender = createLocalBlenderRunner({
    workspace,
    scriptPath: path.join(repoRoot, 'src/core/blender-bridge.py')
  });
  const tools = Object.fromEntries(createApplicationBridgeTools({
    localBlender,
    projectId: 'geometry-rig-reconcile',
    missionRequirements: FEN,
    getMissionRunFence: () => ({ projectId: 'geometry-rig-reconcile', missionId: 'mission-fen', runId: 'run-fen' })
  }).map(tool => [tool.name, tool]));

  const constructed = await tools.application_invoke.execute({
    applicationId: 'blender',
    resetScene: true,
    operations: [
      { op: 'reset_scene', args: {} },
      { op: 'add_primitive', args: { kind: 'cube', name: 'Carapace', location: [-0.55, 0, 0.28], scale: [0.36, 0.28, 0.16], semanticId: 'carapace' } },
      { op: 'add_primitive', args: { kind: 'cylinder', name: 'StiltA', location: [-0.78, -0.16, 0.16], scale: [0.05, 0.05, 0.16], semanticId: 'stilt' } },
      { op: 'add_primitive', args: { kind: 'cylinder', name: 'StiltB', location: [-0.5, 0.18, 0.14], scale: [0.045, 0.045, 0.14], semanticId: 'stilt' } },
      { op: 'add_primitive', args: { kind: 'cylinder', name: 'StiltC', location: [-0.28, -0.12, 0.15], scale: [0.04, 0.04, 0.15], semanticId: 'stilt' } },
      { op: 'add_primitive', args: { kind: 'cylinder', name: 'FeelerA', location: [-0.92, 0.08, 0.42], scale: [0.02, 0.02, 0.16], semanticId: 'feeler' } },
      { op: 'add_primitive', args: { kind: 'cylinder', name: 'FeelerB', location: [-0.86, 0.2, 0.4], scale: [0.018, 0.018, 0.14], semanticId: 'feeler' } },
      { op: 'add_primitive', args: { kind: 'cube', name: 'Claw', location: [0.42, -0.04, 0.26], scale: [0.16, 0.08, 0.06], semanticId: 'claw' } },
      { op: 'add_primitive', args: { kind: 'cube', name: 'Vane', location: [-0.48, 0.02, 0.78], scale: [0.22, 0.04, 0.28], semanticId: 'vane' } },
      { op: 'add_material', args: { name: 'Chitin', object: 'Carapace', color: [0.28, 0.22, 0.16], roughness: 0.55 } },
      { op: 'add_material', args: { name: 'Membrane', object: 'Vane', color: [0.45, 0.62, 0.58], roughness: 0.3 } },
      { op: 'add_armature', args: { name: 'Rig', bones: [
        { name: 'carapace', head: [-0.55, 0, 0.18], tail: [-0.55, 0, 0.4] },
        { name: 'stilta', parent: 'carapace', head: [-0.78, -0.16, 0.28], tail: [-0.78, -0.16, 0.02] },
        { name: 'stiltb', parent: 'carapace', head: [-0.5, 0.18, 0.26], tail: [-0.5, 0.18, 0.02] },
        { name: 'stiltc', parent: 'carapace', head: [-0.28, -0.12, 0.26], tail: [-0.28, -0.12, 0.02] },
        { name: 'feelera', parent: 'carapace', head: [-0.92, 0.08, 0.3], tail: [-0.92, 0.08, 0.56] },
        { name: 'feelerb', parent: 'carapace', head: [-0.86, 0.2, 0.3], tail: [-0.86, 0.2, 0.52] },
        { name: 'claw', parent: 'carapace', head: [0.28, -0.04, 0.26], tail: [0.56, -0.04, 0.26] },
        { name: 'vane', parent: 'carapace', head: [-0.48, 0.02, 0.52], tail: [-0.48, 0.02, 1.02] }
      ] } },
      { op: 'bind_mesh', args: { mesh: 'Carapace', armature: 'Rig' } },
      { op: 'bind_mesh', args: { mesh: 'StiltA', armature: 'Rig' } },
      { op: 'bind_mesh', args: { mesh: 'StiltB', armature: 'Rig' } },
      { op: 'bind_mesh', args: { mesh: 'StiltC', armature: 'Rig' } },
      { op: 'bind_mesh', args: { mesh: 'FeelerA', armature: 'Rig' } },
      { op: 'bind_mesh', args: { mesh: 'FeelerB', armature: 'Rig' } },
      { op: 'bind_mesh', args: { mesh: 'Claw', armature: 'Rig' } },
      { op: 'bind_mesh', args: { mesh: 'Vane', armature: 'Rig' } },
      { op: 'add_action', args: { armature: 'Rig', name: 'Scan', keyframes: [
        { bone: 'vane', frame: 1, rotation: [0, 0, 0] },
        { bone: 'vane', frame: 16, rotation: [0.2, 0.15, 0] },
        { bone: 'vane', frame: 32, rotation: [0, 0, 0] }
      ] } },
      { op: 'add_camera', args: { name: 'Camera', location: [2.4, -2.2, 1.4], lookAt: [-0.3, 0, 0.4] } },
      { op: 'add_light', args: { name: 'Sun', kind: 'SUN', location: [3, -1, 4] } },
      { op: 'save_blend', args: { path: 'assets/application/scene.blend' } },
      { op: 'export_glb', args: { path: 'assets/application/export.glb' } }
    ]
  });
  assert.equal(constructed.status, 'ok', JSON.stringify(constructed).slice(0, 500));
  const meshes = (constructed.observation?.objects ?? []).filter(item => item.type === 'MESH');
  assert.equal(meshes.every(item => item.vertices > 0 && /^[a-f0-9]{64}$/.test(item.meshIdentity ?? '') && Array.isArray(item.worldBounds?.min)), true);
  assert.equal(constructed.structuralVerification.bindings.find(item => item.part === 'stilt')?.observed, 3);
  assert.equal(constructed.structuralVerification.bindings.find(item => item.part === 'feeler')?.observed, 2);
  assert.equal(constructed.structuralVerification.status, 'passed', JSON.stringify({
    unsatisfied: constructed.structuralVerification.unsatisfied,
    unchecked: constructed.structuralVerification.unchecked,
    missing: constructed.structuralVerification.missing,
    bindings: constructed.structuralVerification.bindings
  }));

  const broken = await tools.application_invoke.execute({
    applicationId: 'blender',
    operations: [{ op: 'transform', args: { name: 'Vane', space: 'world', location: [-0.48, 0.02, 0.12] } }]
  });
  assert.equal(broken.structuralVerification.status, 'failed');
  assert.equal(broken.structuralVerification.unsatisfied.some(item => item.kind === 'elevation'), true);
  assert.equal(broken.structuralRepair.regenerateEntireAsset, false);
  assert.equal(broken.structuralRepair.preservedObjects.includes('Carapace'), true);
  const repaired = await tools.application_invoke.execute({
    applicationId: 'blender',
    operations: broken.structuralRepair.operations
  });
  assert.equal(repaired.structuralVerification.status, 'passed', JSON.stringify(repaired.structuralVerification).slice(0, 800));
  assert.deepEqual(
    repaired.observation.objects.find(item => item.name === 'Carapace').location,
    constructed.observation.objects.find(item => item.name === 'Carapace').location
  );

  const exported = await localBlender.readBytes('assets/application/export.glb');
  assert.ok(exported?.length > 100);
  const digest = createHash('sha256').update(exported).digest('hex');
  await writeFile(path.join(workspace, 'public/assets/fen-warden.glb'), exported);
  const resumed = await tools.application_observe.execute({});
  assert.equal(resumed.status, 'observed');
  assert.equal(resumed.structuralVerification.status, 'passed', JSON.stringify(resumed.structuralVerification).slice(0, 800));
  assert.equal((resumed.observation.objects ?? []).some(item => item.name === 'Vane' && item.meshIdentity), true);
  assert.equal(digest.length, 64);

  const grounded = groundVisualDefects({
    defects: [{ kind: 'unnatural_connection', object: 'Claw', parent: 'Carapace' }],
    observation: {
      sceneDigest: 'd'.repeat(64),
      workspaceRevision: 1,
      objects: [
        { name: 'Carapace', type: 'MESH', meshIdentity: 'a'.repeat(64), worldBounds: { min: [-0.5, -0.4, 0.1], max: [0.1, 0.4, 0.45] } },
        { name: 'Claw', type: 'MESH', parent: 'Rig', location: [0.1, 0, 0], worldLocation: [1.4, 0, 0.26], meshIdentity: 'b'.repeat(64), worldBounds: { min: [1.24, -0.08, 0.2], max: [1.56, 0.08, 0.32] } }
      ]
    },
    sceneDigest: 'd'.repeat(64),
    workspaceRevision: 1
  });
  const visualRepair = proposeTargetedRepairs({
    grounded,
    observation: {
      sceneDigest: 'd'.repeat(64),
      workspaceRevision: 1,
      objects: [
        { name: 'Carapace', type: 'MESH', meshIdentity: 'a'.repeat(64), worldBounds: { min: [-0.5, -0.4, 0.1], max: [0.1, 0.4, 0.45] } },
        { name: 'Claw', type: 'MESH', parent: 'Rig', location: [0.1, 0, 0], worldLocation: [1.4, 0, 0.26], meshIdentity: 'b'.repeat(64), worldBounds: { min: [1.24, -0.08, 0.2], max: [1.56, 0.08, 0.32] } }
      ]
    }
  });
  assert.equal(visualRepair.operations[0]?.args.space, 'world');
});
