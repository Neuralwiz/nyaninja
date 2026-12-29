import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { compareStructuralRevisions, verifyStructuralRequirements } from '../src/core/creative-structural-verification.mjs';
import { createApplicationBridgeTools } from '../src/core/application-bridge-tools.mjs';
import { createLocalBlenderRunner } from '../src/adapters/blender/local-blender-runner.mjs';
import { groundVisualDefects, proposeTargetedRepairs } from '../src/core/creative-visual-repair.mjs';
import { discoverApplications } from '../src/core/application-discovery.mjs';

const sha = value => value.repeat(64);

test('named meshes without measured identity cannot silently satisfy structure', () => {
  const result = verifyStructuralRequirements({
    requirements: {
      sourceText: 'hull and sail',
      parts: [{ name: 'hull', count: 1 }, { name: 'sail', count: 1 }],
      constraints: [{ kind: 'elevation', subject: 'sail', relation: 'above', object: 'hull' }]
    },
    observation: {
      objects: [
        { name: 'Hull', type: 'MESH', semanticId: 'hull', vertices: 24, bounds: { min: [-0.5, -0.3, 0], max: [0.5, 0.3, 0.4], size: [1, 0.6, 0.4] } },
        { name: 'Sail', type: 'MESH', semanticId: 'sail', vertices: 16, bounds: { min: [0.2, -0.1, 0.6], max: [0.6, 0.1, 1.2], size: [0.4, 0.2, 0.6] } }
      ]
    }
  });
  assert.notEqual(result.status, 'passed');
  assert.equal(result.reason, 'GEOMETRY_UNMEASURED');
});

test('measured identity and world bounds can satisfy a previously unnamed construction', () => {
  const result = verifyStructuralRequirements({
    requirements: {
      sourceText: 'plinth and cap',
      parts: [{ name: 'plinth', count: 1 }, { name: 'cap', count: 1 }],
      constraints: [{ kind: 'elevation', subject: 'cap', relation: 'above', object: 'plinth' }]
    },
    observation: {
      objects: [
        {
          name: 'Plinth', type: 'MESH', semanticId: 'plinth', vertices: 8, meshIdentity: sha('a'),
          worldBounds: { min: [-0.4, -0.4, 0], max: [0.4, 0.4, 0.2], size: [0.8, 0.8, 0.2] }
        },
        {
          name: 'Cap', type: 'MESH', semanticId: 'cap', vertices: 8, meshIdentity: sha('b'),
          worldBounds: { min: [-0.2, -0.2, 0.28], max: [0.2, 0.2, 0.5], size: [0.4, 0.4, 0.22] }
        }
      ]
    }
  });
  assert.equal(result.status, 'passed');
});

test('parented meshes without sampled weights cannot pass articulation', () => {
  const result = verifyStructuralRequirements({
    requirements: {
      sourceText: 'articulated boom',
      parts: [{ name: 'boom', count: 1 }],
      articulations: ['boom']
    },
    observation: {
      objects: [
        {
          name: 'Boom', type: 'MESH', semanticId: 'boom', vertices: 12, meshIdentity: sha('c'), parent: 'Rig',
          worldBounds: { min: [0, -0.05, 0.4], max: [1, 0.05, 0.5], size: [1, 0.1, 0.1] },
          vertexGroups: ['boom'],
          weightSummary: [{ group: 'boom', sampledVertices: 0, meanWeight: 0 }]
        },
        { name: 'Rig', type: 'ARMATURE', bones: [{ name: 'boom' }] }
      ]
    }
  });
  assert.equal(result.status, 'failed');
  assert.equal(result.unsatisfied.some(item => item.reason === 'SUBJECT_WEIGHTS_UNBOUND'), true);
});

test('stale repair evidence cannot propose a connection move', () => {
  const observation = {
    sceneDigest: sha('d'),
    workspaceRevision: 4,
    objects: [
      { name: 'Core', type: 'MESH', location: [0, 0, 0], meshIdentity: sha('a'), worldBounds: { min: [-0.5, -0.5, -0.5], max: [0.5, 0.5, 0.5] } },
      { name: 'Arm', type: 'MESH', location: [2, 0, 0], meshIdentity: sha('b'), worldBounds: { min: [1.9, -0.1, -0.1], max: [2.1, 0.1, 0.1] } }
    ]
  };
  const grounded = groundVisualDefects({
    defects: [{ kind: 'unnatural_connection', object: 'Arm', parent: 'Core' }],
    observation,
    sceneDigest: observation.sceneDigest,
    workspaceRevision: 4
  });
  assert.equal(proposeTargetedRepairs({ grounded, observation }).operations.length, 1);
  assert.deepEqual(proposeTargetedRepairs({
    grounded,
    observation: { ...observation, sceneDigest: sha('e') }
  }).operations, []);
});

test('application discovery reports observed numpy and mujoco without inventing missing packages', () => {
  const discovered = discoverApplications({
    observation: {
      toolchain: [
        { name: 'python3', available: true, version: 'Python 3.12.3' },
        { name: 'numpy', available: true, version: '1.26.4' },
        { name: 'mujoco', available: false, version: null }
      ]
    }
  });
  assert.equal(discovered.libraries.find(item => item.name === 'numpy')?.status, 'available');
  assert.equal(discovered.libraries.find(item => item.name === 'mujoco')?.status, 'unavailable');
  assert.equal(discovered.libraries.some(item => item.name === 'trimesh'), false);
  const unobserved = discoverApplications({ observation: { toolchain: [] } });
  assert.equal(unobserved.libraries.find(item => item.name === 'numpy')?.status, 'not_run');
});

test('structural revision comparison rejects regressions and stale evidence', () => {
  const requirements = {
    sourceText: 'arm connected to core',
    parts: [{ name: 'core', count: 1 }, { name: 'arm', count: 1 }],
    constraints: [{ kind: 'connected', subject: 'arm', relation: 'touches', object: 'core' }]
  };
  const scene = (digest, distance, marker = 0) => ({
    sceneDigest: sha(digest),
    objects: [
      { name: 'Core', type: 'MESH', vertices: 8, meshIdentity: sha('a'), worldBounds: { min: [0, 0, 0], max: [1, 1, 1] } },
      { name: 'Arm', type: 'MESH', vertices: 8, meshIdentity: sha('b'), worldBounds: { min: [1 + distance, 0, 0], max: [2 + distance, 1, 1] } },
      { name: 'Marker', type: 'MESH', vertices: 8, meshIdentity: sha('c'), worldBounds: { min: [marker, 3, 0], max: [marker + 1, 4, 1] } }
    ],
    geometryMeasurements: { pairs: [{ kind: 'non_penetration', a: 'Arm', b: 'Core', distance, penetrating: false }] }
  });
  const compare = (before, after) => compareStructuralRevisions({
    before: verifyStructuralRequirements({ requirements, observation: before }),
    after: verifyStructuralRequirements({ requirements, observation: after }),
    beforeObservation: before, afterObservation: after, targetedObjects: ['Arm'], artifactSha256: sha('f')
  });
  const improved = compare(scene('1', 1), scene('2', 0));
  assert.equal(improved.status, 'improved');
  assert.equal(improved.changes[0].after, 0);
  assert.equal(improved.artifactSha256, sha('f'));
  assert.equal(compare(scene('1', 1), scene('2', 2)).status, 'regressed');
  const collateral = compare(scene('1', 1), scene('2', 0, 0.5));
  assert.equal(collateral.status, 'regressed');
  assert.deepEqual(collateral.regressions, ['Marker']);
  const before = scene('1', 1);
  const stale = compareStructuralRevisions({
    before: verifyStructuralRequirements({ requirements, observation: before }),
    after: verifyStructuralRequirements({ requirements, observation: scene('2', 0) }),
    beforeObservation: scene('3', 1), afterObservation: scene('2', 0)
  });
  assert.equal(stale.reason, 'STALE_REVISION_EVIDENCE');
});

const scriptPath = fileURLToPath(new URL('../src/core/blender-bridge.py', import.meta.url));
const blenderAvailable = await createLocalBlenderRunner({ workspace: tmpdir(), scriptPath })
  .observe().then(observation => observation.blenderAvailable === true).catch(() => false);

test('application_invoke reports a measured structural revision against the resumed scene', { skip: !blenderAvailable }, async () => {
  const workspace = await mkdtemp(path.join(tmpdir(), 'nyaninja-revision-'));
  try {
    const tools = Object.fromEntries(createApplicationBridgeTools({
      localBlender: createLocalBlenderRunner({ workspace, scriptPath }),
      projectId: 'revision', missionRequirements: 'a hull above the shell'
    }).map(tool => [tool.name, tool]));
    const built = await tools.application_invoke.execute({
      applicationId: 'blender', resetScene: true,
      operations: [
        { op: 'reset_scene', args: {} },
        { op: 'add_primitive', args: { kind: 'cube', name: 'Shell', location: [0, 0, 0.5], scale: [0.3, 0.3, 0.3] } },
        { op: 'add_primitive', args: { kind: 'cube', name: 'Hull', location: [0, 0, -0.5], scale: [0.2, 0.2, 0.2] } }
      ]
    });
    assert.equal(built.structuralVerification.status, 'failed');
    assert.equal(built.structuralRevision, null);
    const fixed = await tools.application_invoke.execute({
      applicationId: 'blender', expectedSceneDigest: built.sceneDigest,
      operations: built.structuralRepair.operations
    });
    assert.equal(fixed.structuralVerification.status, 'passed');
    assert.equal(fixed.structuralRevision.status, 'improved');
    assert.equal(fixed.structuralRevision.beforeSceneDigest, built.sceneDigest);
    assert.equal(fixed.structuralRevision.afterSceneDigest, fixed.sceneDigest);
    assert.equal(fixed.structuralRevision.artifactSha256, fixed.blendSha256);
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});
