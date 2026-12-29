import test from 'node:test';
import assert from 'node:assert/strict';
import { verifyStructuralRequirements } from '../src/core/creative-structural-verification.mjs';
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
  assert.equal(discovered.applications.find(item => item.applicationId === 'numpy')?.available, true);
  assert.equal(discovered.applications.find(item => item.applicationId === 'mujoco')?.available, false);
  assert.equal(discovered.applications.some(item => item.applicationId === 'trimesh'), false);
});
