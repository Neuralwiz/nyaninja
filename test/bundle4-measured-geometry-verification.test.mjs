import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createLocalBlenderRunner } from '../src/adapters/blender/local-blender-runner.mjs';
import { constructionFinishGuard } from '../src/core/construction-finish-guard.mjs';
import { creativeStructureDigest } from '../src/core/creative-geometry-structure.mjs';
import { judgeCreativeRevision } from '../src/core/creative-revision-loop.mjs';
import { verifyStructuralRequirements } from '../src/core/creative-structural-verification.mjs';
import { CREATIVE_CRITIC_DIMENSIONS, assessCreativeVisualsIndependently } from '../src/core/creative-visual-critic.mjs';
import { compileAssetGraph } from '../src/asset3d/asset-graph.ts';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const blenderAvailable = await createLocalBlenderRunner({
  workspace: tmpdir(),
  scriptPath: path.join(repoRoot, 'src/core/blender-bridge.py')
}).observe().then(observation => observation.blenderAvailable === true).catch(() => false);

const gothic = 'Build a gothic arch on two pillars that stand on the ground.';
const sha = 'a'.repeat(64);

function json(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return JSON.parse(new TextDecoder().decode(bytes.subarray(20, 20 + view.getUint32(12, true))));
}

test('jointed graph assets are custom, not mislabeled humanoid', () => {
  const bytes = compileAssetGraph({
    schema: 'nyaninja.asset-graph/v1',
    name: 'asymmetric machine',
    cell: 0.08,
    materials: [{ name: 'alloy', color: [0.3, 0.5, 0.7], metallic: 0.8, roughness: 0.3 }],
    joints: [{ name: 'base', parent: -1, head: [0, 0, 0] }, { name: 'arm', parent: 0, head: [0.4, 0, 0] }],
    primitives: [
      { kind: 'ellipsoid', c: [0, 0, 0], r: [0.5, 0.3, 0.3], joint: 0, material: 0, k: 0.02 },
      { kind: 'capsule', a: [0.3, 0, 0], b: [0.9, 0.4, 0], ra: 0.12, rb: 0.08, joint: 1, material: 0, k: 0.02 }
    ],
    clips: [{ name: 'reach', duration: 1, tracks: [{ joint: 1, euler: [[0, 0, 0], [0, 0, 1]] }] }]
  });
  assert.equal(json(bytes).asset.extras.recipe.kind, 'custom');
});

test('visual critic dimensions apply to architecture and props, not only creatures', () => {
  assert.equal(CREATIVE_CRITIC_DIMENSIONS.includes('formCoherence'), true);
  assert.equal(CREATIVE_CRITIC_DIMENSIONS.includes('anatomicalCoherence'), false);
  const renders = [{ view: 'front', sha256: 'b'.repeat(64) }];
  const assessed = assessCreativeVisualsIndependently({
    renders,
    sceneDigest: 'c'.repeat(64),
    workspaceRevision: 1,
    assessment: {
      visualQuality: 'passed',
      dimensions: Object.fromEntries(CREATIVE_CRITIC_DIMENSIONS.map(name => [name, name === 'articulation' ? 'not_applicable' : 'passed']))
    },
    assessedRenders: renders,
    assessmentSceneDigest: 'c'.repeat(64),
    assessmentWorkspaceRevision: 1,
    assessorId: 'independent-critic',
    generatorId: 'operator'
  });
  assert.equal(assessed.visualQuality, 'passed');
});

test('revision loop never claims visual quality passed while visualQuality is not_run', () => {
  const measured = judgeCreativeRevision({
    before: { defects: [{ kind: 'faceted_surface' }, { kind: 'weak_silhouette' }] },
    after: { defects: [{ kind: 'weak_silhouette' }] }
  });
  assert.equal(measured.accepted, false);
  assert.equal(measured.decision, 'measured_only');
  assert.equal(measured.status, 'needs_human');
  assert.equal(measured.visualQuality, 'not_run');
  assert.notEqual(measured.visualQuality, 'passed');
});

test('unchecked structural measurements never silently pass the finish guard', () => {
  const candidate = {
    kind: 'tool', name: 'chat_asset_import_engine_manifest', status: 'ok',
    output: { status: 'candidate_stored', chatAsset: { assetId: 'candidate', sha256: sha } }
  };
  const unchecked = {
    kind: 'tool', name: 'application_observe', status: 'ok',
    output: {
      requirementSatisfaction: {
        status: 'not_run',
        reason: 'MESH_CONTACT_UNMEASURED',
        structureDigest: creativeStructureDigest(gothic),
        glbSha256: sha
      }
    }
  };
  const missedRegexGoal = 'Finish the stored scene.';
  assert.equal(constructionFinishGuard([candidate, unchecked], { goal: gothic }).reason, 'MODEL_STRUCTURE_EVIDENCE_INCOMPLETE');
  assert.equal(constructionFinishGuard([candidate, unchecked], { goal: missedRegexGoal }).reason, 'MODEL_STRUCTURE_EVIDENCE_INCOMPLETE');
});

test('hangingBelowTop does not pass an unattached floating payload', () => {
  const observation = {
    sceneDigest: 'e'.repeat(64),
    objects: [
      { name: 'Bell', type: 'MESH', semanticId: 'bell', vertices: 24, bounds: { min: [-0.4, -0.4, 0.6], max: [0.4, 0.4, 1.3], size: [0.8, 0.8, 0.7] } },
      { name: 'Lantern', type: 'MESH', semanticId: 'lantern', vertices: 16, bounds: { min: [-0.1, -0.1, 0.7], max: [0.1, 0.1, 1.05], size: [0.2, 0.2, 0.35] } }
    ],
    geometryMeasurements: {
      status: 'measured',
      pairs: [{ kind: 'non_penetration', subject: 'Lantern', object: 'Bell', a: 'Lantern', b: 'Bell', penetrating: false, distance: 0.18 }]
    }
  };
  const failed = verifyStructuralRequirements({
    requirements: {
      sourceText: 'lantern below bell',
      parts: [{ name: 'bell', count: 1 }, { name: 'lantern', count: 1 }],
      constraints: [{ kind: 'elevation', subject: 'lantern', relation: 'below', object: 'bell' }]
    },
    observation
  });
  assert.notEqual(failed.status, 'passed');
  assert.equal(failed.unsatisfied.some(item => item.reason === 'HANGING_PART_UNATTACHED' || item.kind === 'elevation'), true);
});

test('floating disconnected islands fail structural verification even when the fused body touches z=0', () => {
  const observation = {
    sceneDigest: 'd'.repeat(64),
    objects: [{
      name: 'Body',
      type: 'MESH',
      semanticId: 'arch',
      vertices: 48,
      bounds: { min: [-1, -0.2, 0], max: [1, 0.2, 2.4], size: [2, 0.4, 2.4] }
    }],
    geometryMeasurements: {
      status: 'measured',
      instances: [{ name: 'Body', islands: 2, floatingIslands: 1, lowestZ: 0, wholeObjectLowestZ: 0 }],
      pairs: [{
        kind: 'ground_contact',
        subject: 'Body',
        object: 'ground',
        contact: false,
        gap: 1.8,
        floatingIslands: 1,
        wholeObjectLowestZ: 0,
        measurement: 'per_island_evaluated_vertex'
      }],
      connected: { status: 'measured', connected: true, gaps: [] }
    }
  };
  const failed = verifyStructuralRequirements({ requirements: gothic, observation });
  assert.notEqual(failed.status, 'passed');
  assert.equal(failed.unsatisfied.some(item => item.kind === 'ground_contact' || item.reason === 'FLOATING_DISCONNECTED_COMPONENT'), true);
});

test('real headless Blender fails a grounded base with a floating disconnected arch and passes a connected grounded scene', { skip: !blenderAvailable }, async () => {
  const workspace = await mkdtemp(path.join(tmpdir(), 'nyaninja-bundle4-'));
  try {
    const runner = createLocalBlenderRunner({
      workspace,
      scriptPath: path.join(repoRoot, 'src/core/blender-bridge.py')
    });
    const floating = await runner.run({
      schema: 'nyaninja/blender-bridge-request/v1',
      resetScene: true,
      operations: [
        { op: 'reset_scene', args: {} },
        { op: 'add_primitive', args: { kind: 'cube', name: 'PillarA', location: [-0.7, 0, 1], scale: [0.15, 0.15, 1] } },
        { op: 'add_primitive', args: { kind: 'cube', name: 'PillarB', location: [0.7, 0, 1], scale: [0.15, 0.15, 1] } },
        { op: 'add_primitive', args: { kind: 'cube', name: 'Arch', location: [0, 0, 2.7], scale: [1.05, 0.15, 0.12] } },
        { op: 'join', args: { names: ['PillarA', 'PillarB', 'Arch'], name: 'Body' } },
        { op: 'measure_geometry', args: {} },
        { op: 'verify_structure', args: { name: 'Body', supports: [{ name: 'PillarA', x: -0.7, y: 0, radius: 0.15 }, { name: 'PillarB', x: 0.7, y: 0, radius: 0.15 }] } },
        { op: 'solve_ground_contact', args: { name: 'Body', groundZ: 0 } }
      ]
    });
    assert.equal(floating.status, 'ok', JSON.stringify(floating).slice(0, 800));
    const floatingMeasure = floating.result.receipts.find(item => item.op === 'measure_geometry')?.output;
    const floatingBody = floatingMeasure.pairs.find(item => item.kind === 'ground_contact' && item.subject === 'Body');
    assert.equal(floatingBody.wholeObjectLowestZ <= 0.02, true);
    assert.equal(floatingBody.floatingIslands > 0, true);
    assert.equal(floatingBody.contact, false);
    const floatingVerify = floating.result.receipts.find(item => item.op === 'verify_structure')?.output;
    assert.equal(floatingVerify.summary_pass.no_floating_components, false);
    assert.equal(floatingVerify.summary_pass.all_supports_grounded, false);
    const clamped = floating.result.receipts.find(item => item.op === 'solve_ground_contact')?.output;
    assert.equal(clamped.attachmentProven, false);
    assert.equal(clamped.clampIsNotGroundingProof, true);
    assert.equal(clamped.contact, false);

    const connected = await runner.run({
      schema: 'nyaninja/blender-bridge-request/v1',
      resetScene: true,
      operations: [
        { op: 'reset_scene', args: {} },
        { op: 'add_primitive', args: { kind: 'cube', name: 'PillarA', location: [-0.7, 0, 1], scale: [0.15, 0.15, 1] } },
        { op: 'add_primitive', args: { kind: 'cube', name: 'PillarB', location: [0.7, 0, 1], scale: [0.15, 0.15, 1] } },
        { op: 'add_primitive', args: { kind: 'cube', name: 'Arch', location: [0, 0, 2.0], scale: [1.05, 0.15, 0.12] } },
        { op: 'join', args: { names: ['PillarA', 'PillarB', 'Arch'], name: 'Body' } },
        { op: 'unify_manifold', args: { name: 'Body', voxelSize: 0.04, groundZ: 0 } },
        { op: 'measure_geometry', args: {} },
        { op: 'verify_structure', args: { name: 'Body', supports: [{ name: 'PillarA', x: -0.7, y: 0, radius: 0.15 }, { name: 'PillarB', x: 0.7, y: 0, radius: 0.15 }] } }
      ]
    });
    assert.equal(connected.status, 'ok', JSON.stringify(connected).slice(0, 800));
    const connectedMeasure = connected.result.receipts.find(item => item.op === 'measure_geometry')?.output;
    const connectedBody = connectedMeasure.pairs.find(item => item.kind === 'ground_contact' && item.subject === 'Body');
    assert.equal(connectedBody.floatingIslands, 0, JSON.stringify(connectedBody));
    assert.equal(connectedBody.contact, true);
    const connectedVerify = connected.result.receipts.find(item => item.op === 'verify_structure')?.output;
    assert.equal(connectedVerify.summary_pass.no_floating_components, true, JSON.stringify(connectedVerify.summary_pass));
    assert.equal(connectedVerify.body.connected_components, 1);
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});

test('suspension requires measured contact at both ends of the same chain', () => {
  const mesh = (name, bottom, top) => ({
    name, type: 'MESH', semanticId: name.toLowerCase(), meshIdentity: 'a'.repeat(64), vertices: 24,
    bounds: { min: [0, 0, bottom], max: [1, 1, top], size: [1, 1, top-bottom] }
  });
  const requirements = {
    parts: [{ name: 'tower', count: 1 }, { name: 'lamp', count: 1 }, { name: 'chain', count: 2 }],
    constraints: [
      { kind: 'suspended', subject: 'lamp', object: 'tower', via: 'chain' },
      { kind: 'elevation', subject: 'lamp', relation: 'below', object: 'tower' }
    ]
  };
  const pair = (a,b,distance) => ({ kind: 'non_penetration', a, b, distance, penetrating: false });
  const check = extra => verifyStructuralRequirements({ requirements, observation: {
    sceneDigest: 'f'.repeat(64),
    objects: [mesh('Tower',0,3), mesh('Lamp',1.5,2), mesh('ChainA',2,3), mesh('ChainB',2,3)],
    geometryMeasurements: { status: 'measured', pairs: [
      pair('Lamp','Tower',0.6), pair('Lamp','ChainA',0.003), ...extra
    ] }
  } });
  assert.equal(check([pair('ChainA','Tower',0.005)]).status, 'passed');
  for (const extra of [[], [pair('ChainA','Tower',0.4)], [pair('ChainB','Tower',0.005)]]) {
    assert.notEqual(check(extra).status, 'passed');
  }
});
