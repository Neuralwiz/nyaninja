import test from 'node:test';
import assert from 'node:assert/strict';
import { deriveCreativeRequirements } from '../src/core/creative-identity.mjs';
import {
  creativeStructureDigest,
  deriveCreativeGeometryStructure,
  evaluateCreativeStructureSatisfaction,
  planCreativeConstructionComposition
} from '../src/core/creative-geometry-structure.mjs';
import { selectCreativeConstructionMethod } from '../src/core/creative-construction-method.mjs';
import { constructionFinishGuard } from '../src/core/construction-finish-guard.mjs';
import { createAlgorithmContract } from '../src/core/algorithm-contract.mjs';
import { proposeTargetedRepairs, groundVisualDefects } from '../src/core/creative-visual-repair.mjs';

const UNSEEN = 'Build an original asymmetric tide-crawler: a low mechanical hull offset to the left, three uneven articulated stilts, a translucent organic sail on the right, rusted metal on the hull, wet hide on the sail, the sail must stay above the hull, and a slow scanning motion of the sail spar.';

const measured = (name, location, extras = {}) => ({
  name,
  type: 'MESH',
  location,
  worldLocation: location,
  vertices: extras.vertices ?? 24,
  meshIdentity: extras.meshIdentity ?? (name.toLowerCase().replace(/[^a-z0-9]/g, '') + '0'.repeat(64)).slice(0, 64),
  materials: extras.materials ?? ['Surface'],
  vertexGroups: extras.vertexGroups ?? ['hull', 'stiltA', 'stiltB', 'stiltC', 'spar'],
  weightSummary: extras.weightSummary ?? [{ group: extras.group ?? 'hull', sampledVertices: 8, meanWeight: 1 }],
  worldBounds: extras.worldBounds ?? {
    min: [location[0] - 0.12, location[1] - 0.12, location[2] - 0.12],
    max: [location[0] + 0.12, location[1] + 0.12, location[2] + 0.12],
    center: location,
    size: [0.24, 0.24, 0.24]
  }
});

const tideRig = {
  name: 'Rig',
  type: 'ARMATURE',
  bones: [
    { name: 'hull', worldHead: [-0.25, 0, 0.2], worldTail: [-0.25, 0, 0.5] },
    { name: 'stiltA', parent: 'hull', worldHead: [-0.4, -0.1, 0.28], worldTail: [-0.55, -0.18, 0.02] },
    { name: 'stiltB', parent: 'hull', worldHead: [-0.1, 0.12, 0.26], worldTail: [-0.1, 0.22, 0.02] },
    { name: 'stiltC', parent: 'hull', worldHead: [0.08, -0.06, 0.24], worldTail: [0.18, -0.12, 0.02] },
    { name: 'spar', parent: 'hull', worldHead: [0.1, 0.05, 0.55], worldTail: [0.42, 0.08, 1.15] }
  ]
};

const tideMotion = [
  { frame: 1, bones: [{ name: 'spar', head: [0.1, 0.05, 0.55], tail: [0.42, 0.08, 1.15] }] },
  { frame: 16, bones: [{ name: 'spar', head: [0.12, 0.08, 0.55], tail: [0.48, 0.16, 1.12] }] }
];

test('requirement tokens do not treat original or right as rig evidence', () => {
  const crate = deriveCreativeRequirements('a simple original crate on the right');
  assert.deepEqual(crate.requested.articulation, []);
  const derived = deriveCreativeRequirements(UNSEEN);
  assert.equal(derived.requested.articulation.includes('original'), false);
  assert.equal(derived.requested.articulation.includes('right'), false);
  assert.equal(derived.requested.articulation.includes('articulated'), true);
  assert.equal(derived.requested.limbCount, 3);
});

test('unseen brief becomes parts, counts and spatial relations', () => {
  const structure = deriveCreativeGeometryStructure(UNSEEN);
  assert.equal(structure.recipeUsed, false);
  assert.equal(structure.assumedHumanoid, false);
  assert.equal(structure.parts.find(part => part.role === 'stilt')?.count, 3);
  assert.equal(structure.parts.some(part => part.role === 'hull'), true);
  assert.equal(structure.parts.some(part => part.role === 'sail'), true);
  assert.equal(structure.relations.some(relation => relation.relation === 'above' && relation.subject === 'sail' && relation.object === 'hull'), true);
  assert.equal(structure.relations.some(relation => relation.subject === 'hull' && relation.relation === 'left_of'), true);
  const method = selectCreativeConstructionMethod({ requirements: UNSEEN, blenderAvailable: true });
  assert.equal(method.structure.parts.find(part => part.role === 'stilt')?.count, 3);
  assert.equal(method.composition.status, 'not_run');
  assert.equal(method.composition.reason, 'NO_INDEPENDENTLY_VERIFIED_CONSTRUCTION_ALGORITHMS');
  assert.equal(method.composition.phases.some(phase => phase.phase === 'construct_geometry'), true);
  assert.equal(method.composition.grantsPermission, false);
});

test('composition uses verified parent contracts and does not inherit their verification', () => {
  const digest = 'a'.repeat(64);
  const first = createAlgorithmContract({
    algorithmId: 'construct_geometry_v1',
    sourceDigest: digest,
    inputSchema: { type: 'object' },
    outputSchema: { type: 'object', required: ['mesh'], properties: { mesh: { type: 'string' } } },
    postconditions: ['mesh_present'],
    verificationStatus: 'passed',
    status: 'verified'
  });
  const second = createAlgorithmContract({
    algorithmId: 'assign_materials_v1',
    sourceDigest: digest,
    inputSchema: { type: 'object', required: ['mesh'], properties: { mesh: { type: 'string' } } },
    outputSchema: { type: 'object', required: ['mesh'], properties: { mesh: { type: 'string' } } },
    preconditions: ['mesh_present'],
    postconditions: ['materials_assigned'],
    verificationStatus: 'passed',
    status: 'verified'
  });
  const planned = planCreativeConstructionComposition({
    requirements: UNSEEN,
    algorithmSteps: [
      { contract: first, independentlyVerified: true, effects: ['workspace.write'] },
      { contract: second, independentlyVerified: true, effects: ['workspace.write'] }
    ]
  });
  assert.equal(planned.status, 'planned');
  assert.equal(planned.composition.parentVerificationInherited, false);
  assert.equal(planned.composition.requiresIndependentVerification, true);
  const unverified = planCreativeConstructionComposition({
    requirements: UNSEEN,
    algorithmSteps: [
      { contract: { ...first, verificationStatus: 'not_run' }, independentlyVerified: false },
      { contract: second, independentlyVerified: true }
    ]
  });
  assert.equal(unverified.status, 'failed');
});

test('a valid observation of the wrong structure fails requirement satisfaction', () => {
  const blob = evaluateCreativeStructureSatisfaction({
    requirements: UNSEEN,
    doctorStatus: 'passed',
    observation: {
      sceneDigest: 'b'.repeat(64),
      objects: [{ name: 'Body', type: 'MESH', location: [0, 0, 0.4], materials: ['Hide'] }],
      actions: [{ name: 'Idle' }]
    }
  });
  assert.equal(blob.status, 'failed');
  assert.equal(blob.doctorPassIsNotRequirementSatisfaction, true);
  assert.equal(blob.missing.some(item => item.startsWith('stilt:')), true);

  const matched = evaluateCreativeStructureSatisfaction({
    requirements: UNSEEN,
    doctorStatus: 'passed',
    observation: {
      sceneDigest: 'c'.repeat(64),
      objects: [
        measured('Hull', [-0.25, 0, 0.35], { materials: ['RustHull'], worldBounds: { min: [-0.95, -0.38, 0.19], max: [0.45, 0.38, 0.51], center: [-0.25, 0, 0.35], size: [1.4, 0.76, 0.32] } }),
        measured('StiltA', [-0.4, -0.12, 0.22], { materials: ['StiltMetal'] }),
        measured('StiltB', [-0.1, 0.16, 0.2], { materials: ['StiltMetal'] }),
        measured('StiltC', [0.12, -0.08, 0.2], { materials: ['StiltMetal'] }),
        measured('Sail', [0.28, 0.06, 0.62], { materials: ['WetHide'] }),
        tideRig
      ],
      actions: [{ name: 'Scan' }]
    },
    motionSamples: tideMotion
  });
  assert.equal(matched.status, 'passed');
  assert.equal(matched.visualQuality, 'not_run');
  assert.equal(matched.measurements.identities.hull[0].meshIdentity.length, 64);
});

test('finish guard refuses a stored candidate until observed structure matches the brief', () => {
  const goal = 'Create a 3D creature model. ' + UNSEEN;
  const stored = {
    kind: 'tool',
    name: 'chat_asset_import_engine_manifest',
    status: 'ok',
    output: { status: 'candidate_stored', chatAsset: { assetId: 'candidate-1', sha256: 'a'.repeat(64) } }
  };
  assert.equal(constructionFinishGuard([stored], { goal, available: true }).reason, 'MODEL_STRUCTURE_EVIDENCE_INCOMPLETE');
  const failed = {
    kind: 'tool',
    name: 'application_observe',
    status: 'ok',
    output: { requirementSatisfaction: { status: 'failed', missing: ['stilt:1/3'], failedRelations: [], structureDigest: creativeStructureDigest(goal), glbSha256: 'a'.repeat(64) } }
  };
  assert.equal(constructionFinishGuard([failed, stored], { goal, available: true }).reason, 'MODEL_REQUIREMENT_UNSATISFIED');
  const passed = {
    kind: 'tool',
    name: 'application_observe',
    status: 'ok',
    output: { requirementSatisfaction: { status: 'passed', missing: [], failedRelations: [], structureDigest: creativeStructureDigest(goal), glbSha256: 'a'.repeat(64) } }
  };
  assert.equal(constructionFinishGuard([passed, stored], { goal, available: true }), null);
  const weaker = {
    kind: 'tool',
    name: 'application_visual_observe',
    status: 'ok',
    output: { requirementSatisfaction: { status: 'not_required', structureDigest: creativeStructureDigest('a simple cube'), glbSha256: 'a'.repeat(64) } }
  };
  assert.equal(constructionFinishGuard([weaker, stored], { goal, available: true }).reason, 'MODEL_STRUCTURE_EVIDENCE_INCOMPLETE');
  const otherAsset = {
    kind: 'tool',
    name: 'application_observe',
    status: 'ok',
    output: { requirementSatisfaction: { status: 'passed', structureDigest: creativeStructureDigest(goal), glbSha256: 'b'.repeat(64) } }
  };
  assert.equal(constructionFinishGuard([otherAsset, stored], { goal, available: true }).reason, 'MODEL_STRUCTURE_EVIDENCE_INCOMPLETE');
});

test('part counts stay bound to their own nouns and motion requests need a clip', () => {
  const mixed = deriveCreativeGeometryStructure('Create a 3D creature with four wings and two legs');
  assert.equal(mixed.parts.find(part => part.role === 'wing')?.count, 4);
  assert.equal(mixed.parts.find(part => part.role === 'stilt')?.count, 2);
  const swaying = deriveCreativeGeometryStructure('Create a 3D model with a hull and a sail, with a slow swaying motion.');
  assert.equal(swaying.needs.animation, true);
  const staticScene = evaluateCreativeStructureSatisfaction({
    requirements: 'Create a 3D model with a hull and a sail, with a slow swaying motion.',
    observation: {
      objects: [
        measured('Hull', [0, 0, 0.2], { materials: ['Hull'], vertexGroups: [] }),
        measured('Sail', [0.12, 0, 0.38], { materials: ['Sail'], vertexGroups: [] })
      ],
      actions: []
    }
  });
  assert.equal(staticScene.status, 'failed');
  assert.equal(staticScene.missing.includes('animation'), true);
});

test('spatial relations use world coordinates rather than parent-local placement', () => {
  const inverted = evaluateCreativeStructureSatisfaction({
    requirements: 'a hull above the shell',
    observation: {
      objects: [
        measured('Hull', [0, 0, -8], { materials: ['Hull'], vertexGroups: [] }),
        measured('Shell', [0, 0, 0], { materials: ['Shell'], vertexGroups: [] })
      ]
    }
  });
  assert.equal(inverted.status, 'failed');
  assert.equal(inverted.failedRelations.includes('hull_above_shell'), true);
});

test('named parts without measured geometry stay not_run rather than passed', () => {
  const namedOnly = evaluateCreativeStructureSatisfaction({
    requirements: UNSEEN,
    observation: {
      objects: [
        { name: 'Hull', type: 'MESH', worldLocation: [-0.25, 0, 0.35], materials: ['RustHull'], vertexGroups: ['hull'] },
        { name: 'StiltA', type: 'MESH', worldLocation: [-0.4, -0.12, 0.22], materials: ['StiltMetal'], vertexGroups: ['stiltA'] },
        { name: 'StiltB', type: 'MESH', worldLocation: [-0.1, 0.16, 0.2], materials: ['StiltMetal'], vertexGroups: ['stiltB'] },
        { name: 'StiltC', type: 'MESH', worldLocation: [0.12, -0.08, 0.2], materials: ['StiltMetal'], vertexGroups: ['stiltC'] },
        { name: 'Sail', type: 'MESH', worldLocation: [0.28, 0.06, 0.62], materials: ['WetHide'], vertexGroups: ['spar'] },
        tideRig
      ],
      actions: [{ name: 'Scan' }]
    },
    motionSamples: tideMotion
  });
  assert.equal(namedOnly.status, 'not_run');
  assert.equal(namedOnly.reason, 'GEOMETRY_UNMEASURED');
});

test('a disconnected appendage fails geometric connection even when names match', () => {
  const disconnected = evaluateCreativeStructureSatisfaction({
    requirements: UNSEEN,
    observation: {
      objects: [
        measured('Hull', [-0.25, 0, 0.35], { materials: ['RustHull'], worldBounds: { min: [-0.95, -0.38, 0.19], max: [0.45, 0.38, 0.51], center: [-0.25, 0, 0.35], size: [1.4, 0.76, 0.32] } }),
        measured('StiltA', [-0.4, -0.12, 0.22], { materials: ['StiltMetal'] }),
        measured('StiltB', [-0.1, 0.16, 0.2], { materials: ['StiltMetal'] }),
        measured('StiltC', [0.12, -0.08, 0.2], { materials: ['StiltMetal'] }),
        measured('Sail', [2.8, 0.06, 0.62], { materials: ['WetHide'] }),
        tideRig
      ],
      actions: [{ name: 'Scan' }]
    },
    motionSamples: tideMotion
  });
  assert.equal(disconnected.status, 'failed');
  assert.equal(disconnected.failedConnections.some(item => item.startsWith('Sail_connected_to_Hull')), true);
  assert.equal(disconnected.repairDefects[0].object, 'Sail');
});

test('targeted repair can address the same defect kind on two objects', () => {
  const observation = {
    objects: [
      measured('FeelerA', [-0.6, 0, 0.3]),
      measured('Claw', [2.4, 0, 0.3]),
      measured('Carapace', [0, 0, 0.3], { worldBounds: { min: [-0.4, -0.3, 0.1], max: [0.4, 0.3, 0.5], center: [0, 0, 0.3], size: [0.8, 0.6, 0.4] } })
    ]
  };
  const grounded = groundVisualDefects({
    defects: [
      { kind: 'unnatural_connection', object: 'FeelerA', parent: 'Carapace' },
      { kind: 'unnatural_connection', object: 'Claw', parent: 'Carapace' }
    ],
    observation
  });
  const repair = proposeTargetedRepairs({ grounded, observation });
  assert.equal(repair.operations.filter(item => item.op === 'transform').length, 2);
  assert.deepEqual(repair.operations.map(item => item.args.name).sort(), ['Claw', 'FeelerA']);
});
