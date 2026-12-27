import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { bindStoredGlbDna } from '../src/asset3d/stored-glb-dna.mjs';
import { compileAssetGraph } from '../src/asset3d/asset-graph.ts';

const graph = () => ({
  schema: 'nyaninja.asset-graph/v1', name: 'stored-source', cell: 0.08,
  materials: [{ name: 'alloy', color: [0.3, 0.5, 0.7], metallic: 0.8, roughness: 0.3 }],
  joints: [{ name: 'base', parent: -1, head: [0, 0, 0] }, { name: 'arm', parent: 0, head: [0.4, 0, 0] }],
  primitives: [
    { kind: 'ellipsoid', c: [0, 0, 0], r: [0.5, 0.3, 0.3], joint: 0, material: 0, k: 0.02 },
    { kind: 'capsule', a: [0.3, 0, 0], b: [0.9, 0.4, 0], ra: 0.12, rb: 0.08, joint: 1, material: 0, k: 0.02 }
  ],
  clips: [{ name: 'reach', duration: 1, tracks: [{ joint: 1, euler: [[0, 0, 0], [0, 0, 1]] }] }]
});

test('stored GLB DNA binds bytes without fabricating a creature graph', async () => {
  const bytes = compileAssetGraph(graph());
  const glbSha256 = createHash('sha256').update(bytes).digest('hex');
  const bound = await bindStoredGlbDna({
    projectId: 'proj-dna',
    assetId: 'candidate-dna',
    bytes,
    sceneDigest: 'a'.repeat(64),
    blendSha256: 'b'.repeat(64)
  });
  assert.equal(bound.revision.glbSha256, glbSha256);
  assert.equal(bound.provenance.creatureGraph, null);
  assert.equal(bound.provenance.schema, 'nyaninja/blender-construction-source/v1');
  assert.equal(bound.dna.schema, 'nyaninja.asset-dna/v1');
  assert.equal(bound.dna.revision.glbSha256, glbSha256);
  assert.equal(bound.independentVerification, 'not_run');
  assert.equal(bound.format.reason, 'validator_unavailable');
  assert.equal(bound.dna.verification.visual, 'not_run');
});

test('parent revision is retained when supplied', async () => {
  const bytes = compileAssetGraph(graph());
  const parent = 'c'.repeat(64);
  const bound = await bindStoredGlbDna({
    projectId: 'proj-dna', assetId: 'candidate-dna', bytes, parentVersionId: parent
  });
  assert.equal(bound.revision.parentVersionId, parent);
});
