import test from 'node:test';
import assert from 'node:assert/strict';
import { deriveCreativeRequirements, deriveStructuralRequirements } from '../src/core/creative-identity.mjs';
import {
  creativeStructureDigest,
  deriveCreativeGeometryStructure,
  evaluateCreativeStructureSatisfaction,
  planCreativeConstructionComposition
} from '../src/core/creative-geometry-structure.mjs';
import { selectCreativeConstructionMethod } from '../src/core/creative-construction-method.mjs';
import { constructionFinishGuard } from '../src/core/construction-finish-guard.mjs';
import { createAlgorithmContract } from '../src/core/algorithm-contract.mjs';

const UNSEEN = 'Build an original asymmetric tide-crawler: a low mechanical hull offset to the left, three uneven articulated stilts, a translucent organic sail on the right, rusted metal on the hull, wet hide on the sail, the sail must stay above the hull, and a slow scanning motion of the sail spar.';

test('requirement tokens do not treat original or right as rig evidence', () => {
  const crate = deriveCreativeRequirements('a simple original crate on the right');
  assert.deepEqual(crate.requested.articulation, []);
  const derived = deriveCreativeRequirements(UNSEEN);
  assert.equal(derived.requested.articulation.includes('original'), false);
  assert.equal(derived.requested.articulation.includes('right'), false);
  assert.equal(derived.requested.articulation.includes('articulated'), true);
  assert.equal(derived.requested.limbCount, 3);
});

test('an assembly name before the colon is not a required mesh when the body names the parts', () => {
  const tide = deriveStructuralRequirements(UNSEEN);
  assert.deepEqual(tide.parts.map(part => part.name), ['hull', 'stilt', 'sail', 'spar']);
  const fen = deriveStructuralRequirements('Build an original asymmetric fen-warden: a low chitin carapace offset to the left, three uneven articulated stilts, two feelers on the left, one claw on the right, a translucent vane above the carapace, the vane must stay above the carapace, and a slow scanning motion of the vane.');
  assert.deepEqual(fen.parts.map(part => part.name), ['carapace', 'stilt', 'feeler', 'claw', 'vane']);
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
  assert.equal(blob.missing.includes('stilt'), true);

  const matched = evaluateCreativeStructureSatisfaction({
    requirements: UNSEEN,
    doctorStatus: 'passed',
    observation: {
      sceneDigest: 'c'.repeat(64),
      objects: [
        { name: 'Hull', type: 'MESH', location: [-0.25, 0, 0.35], worldLocation: [-0.25, 0, 0.35], materials: ['RustHull'] },
        { name: 'StiltA', type: 'MESH', location: [-0.55, -0.18, 0.18], worldLocation: [-0.55, -0.18, 0.18], materials: ['StiltMetal'] },
        { name: 'StiltB', type: 'MESH', location: [-0.1, 0.22, 0.16], worldLocation: [-0.1, 0.22, 0.16], materials: ['StiltMetal'] },
        { name: 'StiltC', type: 'MESH', location: [0.18, -0.12, 0.15], worldLocation: [0.18, -0.12, 0.15], materials: ['StiltMetal'] },
        { name: 'Sail', type: 'MESH', location: [0.42, 0.08, 0.95], worldLocation: [0.42, 0.08, 0.95], materials: ['WetHide'] },
        { name: 'Rig', type: 'ARMATURE', bones: [{ name: 'hull' }, { name: 'spar', parent: 'hull', worldTail: [0.42, 0.08, 1.15] }] }
      ],
      actions: [{ name: 'Scan' }]
    }
  });
  assert.notEqual(matched.status, 'passed');
  assert.equal(matched.visualQuality, 'not_run');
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
  assert.equal(mixed.parts.find(part => part.role === 'leg')?.count, 2);
  const swaying = deriveCreativeGeometryStructure('Create a 3D model with a hull and a sail, with a slow swaying motion.');
  assert.equal(swaying.needs.animation, true);
  const staticScene = evaluateCreativeStructureSatisfaction({
    requirements: 'Create a 3D model with a hull and a sail, with a slow swaying motion.',
    observation: {
      objects: [
        { name: 'Hull', type: 'MESH', worldLocation: [0, 0, 0.2], materials: ['Hull'] },
        { name: 'Sail', type: 'MESH', worldLocation: [0.2, 0, 0.8], materials: ['Sail'] }
      ],
      actions: []
    }
  });
  assert.notEqual(staticScene.status, 'passed');
  assert.equal(staticScene.verification.unchecked.some(item => item.reason === 'MOTION_NOT_MEASURED') || staticScene.status === 'failed', true);
});

test('spatial relations use world coordinates rather than parent-local placement', () => {
  const inverted = evaluateCreativeStructureSatisfaction({
    requirements: 'a hull above the shell',
    observation: {
      objects: [
        { name: 'Hull', type: 'MESH', location: [0, 0, 2], worldLocation: [0, 0, -8], materials: ['Hull'] },
        { name: 'Shell', type: 'MESH', location: [0, 0, 0], worldLocation: [0, 0, 0], materials: ['Shell'] }
      ]
    }
  });
  assert.equal(inverted.status, 'failed');
  assert.equal(inverted.failedRelations.includes('hull_above_shell'), true);
});

test('Swedish delivery and suspension verbs do not become required meshes', () => {
  const request = deriveStructuralRequirements('Bygg ett fyrbent stentorn med tre hängande lyktor i kedjor. Alla fyra ben ska stå på marken och lyktorna ska hänga fritt. Leverera en 3D-modell.');
  assert.deepEqual(request.parts.map(part => part.name).sort(), ['ben', 'kedj', 'lykt', 'stentorn']);
  assert.equal(request.parts.find(part => part.name === 'lykt').count, 3);
  assert.equal(request.parts.find(part => part.name === 'ben').count, 4);
  assert.ok(request.constraints.some(row => row.kind === 'suspended' && row.subject === 'lykt' && row.via === 'kedj'));
  assert.ok(request.constraints.some(row => row.kind === 'ground_contact' && row.subject === 'ben'));
});
