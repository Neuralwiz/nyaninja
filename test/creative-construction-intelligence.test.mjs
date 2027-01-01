import test from 'node:test';
import assert from 'node:assert/strict';
import { projectCreativeAcceptanceLevels } from '../src/core/creative-acceptance-levels.mjs';
import { deriveCreativeIdentity, deriveCreativeRequirements, deriveStructuralRequirements, projectCreativeProductionIntent } from '../src/core/creative-identity.mjs';
import { selectCreativeConstructionMethod, selectGeometryAlgorithms, constructionMethodUsesRecipe } from '../src/core/creative-construction-method.mjs';
import { discoverNeuralGeometryProviders, selectNeuralGeometryProvider } from '../src/core/neural-geometry-provider.mjs';
import { composeCreativeProductionPreflight } from '../src/core/creative-production-preflight.mjs';
import { groundVisualDefects, proposeTargetedRepairs } from '../src/core/creative-visual-repair.mjs';
import { measureAnimationObservation, selectAdaptiveMotionFrames } from '../src/core/creative-animation-observation.mjs';
import { compareVisualCandidates, measureRenderedView, observeCreativeVisuals } from '../src/core/creative-visual-observation.mjs';
import { proposeCreativeTechnique } from '../src/core/application-learning.mjs';
import { encodePng } from '../src/core/game-asset-raster-tools.mjs';

test('acceptance levels do not collapse technical validity into visual or autonomous quality', () => {
  const collapsed = projectCreativeAcceptanceLevels({
    applicationExecution: 'passed',
    technicalArtifactValidity: 'passed',
    autonomousConstruction: 'passed',
    visualQuality: 'passed',
    animationQuality: 'not_run',
    productionReadiness: 'passed',
    modelCalls: 0,
    ordinaryChat: 'not_run',
    independentVisualAssessment: 'not_run'
  });
  assert.equal(collapsed.levels.technicalArtifactValidity, 'passed');
  assert.equal(collapsed.levels.visualQuality, 'not_run');
  assert.equal(collapsed.levels.autonomousConstruction, 'not_run');
  assert.equal(collapsed.levels.productionReadiness, 'not_run');
  assert.equal(collapsed.claimsAaa, false);
  assert.equal(collapsed.triangleCountIsNotVisualQuality, true);
});

test('creative requirements do not assume humanoid anatomy or named recipes', () => {
  const derived = deriveCreativeRequirements('Create an original dark fantasy boss with six limbs and an obsidian hide');
  assert.equal(derived.assumedHumanoid, false);
  assert.equal(derived.requested.limbCount, 6);
  assert.equal(derived.recipeRejected, false);
  const identity = deriveCreativeIdentity({
    requirements: 'a hovering radial organism with crystal plates',
    observation: {
      objects: [
        { name: 'Core', type: 'MESH', materials: ['Crystal'], modifiers: ['SUBSURF'], uvLayers: ['UVMap'] },
        { name: 'Rig', type: 'ARMATURE', bones: [{ name: 'core', parent: null }, { name: 'spokeA', parent: 'core' }] }
      ],
      bounds: { width: 2, depth: 2, height: 1.2 },
      actions: [{ name: 'Pulse' }]
    }
  });
  assert.equal(identity.anatomy.assumedHumanoid, false);
  assert.equal(identity.creativeIdentity.recipeUsed, false);
  assert.equal(identity.visualQuality, 'not_run');
  assert.equal(identity.articulation.joints.includes('spokeA'), true);
});

test('production intent stays a projection of mission requirements and Asset DNA', () => {
  const intent = projectCreativeProductionIntent({
    requirements: 'Create an original ancient abyssal final boss with a distinctive nonhumanoid anatomy, intricate organic armor, layered cinematic materials and a powerful attack animation.',
    dna: {
      schema: 'nyaninja.asset-dna/v1',
      revision: { assetId: 'boss-1', glbSha256: 'a'.repeat(64) },
      joints: [{ name: 'root' }],
      clips: [{ name: 'Attack' }],
      materials: [{ name: 'Armor' }]
    }
  });
  assert.equal(intent.authority, 'mission_requirements');
  assert.equal(intent.recipeUsed, false);
  assert.equal(intent.assumedHumanoid, false);
  assert.equal(intent.neuralRequired, true);
  assert.equal(intent.preserve.assetId, 'boss-1');
  assert.equal(intent.preserve.clips.includes('Attack'), true);
});

test('construction method prefers targeted repair and never selects a recipe', () => {
  const repair = selectCreativeConstructionMethod({
    blenderAvailable: true,
    priorCandidateValid: true,
    observedVisualDefects: [{ kind: 'weak_silhouette' }]
  });
  assert.equal(repair.method, 'targeted_blender_repair');
  assert.equal(repair.regenerateEntireAsset, false);
  assert.equal(constructionMethodUsesRecipe(repair), false);
  const neural = discoverNeuralGeometryProviders({ observation: { toolchain: [] } });
  assert.equal(neural.selected, null);
  assert.equal(neural.providers.some(item => item.id === 'local.neural-geometry' && item.available === false), true);
  assert.equal(neural.providers.some(item => item.id === 'fal-ai/trellis-2' && item.available === false), true);
  const unauthorized = selectCreativeConstructionMethod({
    requirements: 'original organic dark fantasy boss',
    blenderAvailable: true,
    creativeComputeAvailable: true,
    falConfigured: true,
    paidBudgetAuthorized: false,
    remainingUsd: 5
  });
  assert.equal(unauthorized.method, 'structured_blender');
  assert.equal(unauthorized.primitiveFallback, false);
  assert.equal(unauthorized.selectedProvider, null);
  assert.equal(unauthorized.candidateMethods.some(item => item.method === 'hybrid_creative_compute_then_blender' && item.feasible === false), true);
  const hybrid = selectCreativeConstructionMethod({
    requirements: 'original organic dark fantasy boss',
    blenderAvailable: true,
    creativeComputeAvailable: true,
    falConfigured: true,
    imageProviderConfigured: true,
    paidBudgetAuthorized: true,
    remainingUsd: 5
  });
  assert.equal(hybrid.method, 'structured_blender');
  assert.equal(hybrid.recipeFallback, false);
  assert.equal(hybrid.primitiveFallback, false);
  assert.equal(hybrid.operatorPath.includes('application_invoke'), true);
  assert.equal(constructionMethodUsesRecipe(hybrid), false);
  assert.equal(hybrid.selectedProvider, null);
  const voyagerOnly = selectCreativeConstructionMethod({
    requirements: 'original organic dark fantasy boss',
    blenderAvailable: true,
    creativeComputeAvailable: true,
    voyagerConfigured: true,
    imageProviderConfigured: true,
    paidBudgetAuthorized: true,
    remainingUsd: 2
  });
  assert.equal(voyagerOnly.method, 'structured_blender');
  assert.equal(voyagerOnly.selectedProvider, null);
  const tight = selectNeuralGeometryProvider({
    providers: discoverNeuralGeometryProviders({
      observation: { toolchain: [] },
      falConfigured: true,
      voyagerConfigured: true,
      paidBudgetAuthorized: true,
      remainingUsd: 0.1
    }).providers,
    remainingUsd: 0.1,
    qualityRequirements: 'high'
  });
  assert.equal(tight, null);
  const bothHigh = selectNeuralGeometryProvider({
    providers: discoverNeuralGeometryProviders({
      observation: { toolchain: [] },
      falConfigured: true,
      voyagerConfigured: true,
      paidBudgetAuthorized: true,
      remainingUsd: 2
    }).providers,
    remainingUsd: 2,
    qualityRequirements: 'high'
  });
  assert.equal(bothHigh, null);
  const voyagerHigh = selectCreativeConstructionMethod({
    requirements: 'Create an original nonhumanoid dark-fantasy final boss with layered cinematic materials.',
    blenderAvailable: true,
    creativeComputeAvailable: true,
    voyagerConfigured: true,
    imageProviderConfigured: true,
    paidBudgetAuthorized: true,
    remainingUsd: 2
  });
  assert.equal(voyagerHigh.method, 'structured_blender');
  assert.equal(voyagerHigh.selectedProvider, null);
  assert.equal(voyagerHigh.feasibility.cinematicRequirement, 'unmet');
  const none = selectNeuralGeometryProvider({
    providers: discoverNeuralGeometryProviders({
      observation: { toolchain: [] },
      falConfigured: false,
      voyagerConfigured: false,
      paidBudgetAuthorized: true,
      remainingUsd: 2
    }).providers,
    remainingUsd: 2,
    qualityRequirements: 'high'
  });
  assert.equal(none, null);
  const preflight = composeCreativeProductionPreflight({
    falConfigured: true,
    voyagerConfigured: false,
    remainingUsd: 2,
    maxMissionUsd: 2,
    ownerAuthorized: true,
    paidBudgetAuthorized: true,
    falPricingVerified: true,
    trellisLicenseVerified: true
  });
  assert.equal(preflight.oneNeuralProviderSufficient, false);
  assert.equal(preflight.secretValuesExposed, false);
  assert.equal(preflight.selectedProvider, null);
  assert.equal(preflight.status, 'needs_human');
  const nativeReady = composeCreativeProductionPreflight({
    xaiConfigured: true,
    falConfigured: false,
    voyagerConfigured: false,
    gameAssetsBound: true,
    blenderAvailable: true,
    blenderVersion: '4.0.2',
    criticConfigured: true,
    remainingUsd: 2,
    maxMissionUsd: 2,
    ownerAuthorized: true,
    paidBudgetAuthorized: true,
    candidateSha: 'a'.repeat(40),
    deployedSha: 'a'.repeat(40)
  });
  assert.equal(nativeReady.checks.find(item => item.id === 'neural_provider').status, 'not_required');
  assert.equal(nativeReady.checks.find(item => item.id === 'blender_runtime').status, 'available');
  assert.equal(nativeReady.status, 'ready');
  assert.equal(JSON.stringify(preflight).includes('sk-'), false);
  assert.equal(JSON.stringify(preflight).includes('fal-test'), false);
  const unobserved = composeCreativeProductionPreflight({
    xaiConfigured: null,
    falConfigured: null,
    voyagerConfigured: null,
    gameAssetsDeclared: true,
    blenderAvailable: true,
    blenderVersion: '4.0.2',
    criticConfigured: null
  });
  assert.equal(unobserved.checks.find(item => item.id === 'xai_api_key').status, 'unobserved');
  assert.equal(unobserved.checks.find(item => item.id === 'neural_provider').status, 'not_required');
  assert.equal(unobserved.checks.find(item => item.id === 'independent_critic').status, 'unobserved');
  assert.equal(unobserved.checks.find(item => item.id === 'game_assets').status, 'declared_unverified_live');
  assert.equal(unobserved.secretValuesExposed, false);
  const forbidden = discoverNeuralGeometryProviders({
    observation: { toolchain: [] },
    localGeometryModels: [{ id: 'tencent/hunyuan3d-2.1', available: true, paid: true }]
  });
  assert.equal(forbidden.providers.some(item => item.reason === 'CREATIVE_MODEL_LICENSE_FORBIDDEN' && item.authorized === false), true);
});

test('visual repair stays targeted and preserves unaffected objects', () => {
  const observation = {
    sceneDigest: 'a'.repeat(64), workspaceRevision: 1,
    objects: [
      { name: 'Core', type: 'MESH', materials: ['Hide'], scale: [1, 1, 1] },
      { name: 'Plate', type: 'MESH', materials: ['Crystal'], scale: [1, 1, 1] }
    ]
  };
  const grounded = groundVisualDefects({
    defects: [{ kind: 'weak_silhouette', object: 'Core', view: 'front' }],
    observation, workspaceRevision: 1
  });
  assert.equal(grounded.defects[0].object, 'Core');
  assert.deepEqual(grounded.defects[0].preservedObjects, ['Plate']);
  const repair = proposeTargetedRepairs({ grounded, observation });
  assert.equal(repair.regenerateEntireAsset, false);
  assert.equal(repair.operations.length, 0);
  assert.ok(repair.investigations.some(item => item.kind === 'weak_silhouette' && item.object === 'Core' && item.preserveUnaffected === true));
});

test('animation quality is not inferred from clip existence', () => {
  const missing = measureAnimationObservation({ clipPresent: true, samples: [] });
  assert.equal(missing.animationQuality, 'not_run');
  const frozen = measureAnimationObservation({
    clipPresent: true,
    samples: [
      { frame: 1, bones: [{ name: 'root', head: [0, 0, 0] }] },
      { frame: 2, bones: [{ name: 'root', head: [0, 0, 0] }] }
    ]
  });
  assert.equal(frozen.frozenMotion, true);
  assert.equal(frozen.animationQuality, 'not_run');
  assert.deepEqual(selectAdaptiveMotionFrames({ frameStart: 1, frameEnd: 24, suspicious: [12] }).includes(12), true);
});

test('pixel measurement records occupancy without claiming visual quality', async () => {
  const width = 16, height = 16;
  const data = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < data.length; i += 4) {
    data[i] = 10; data[i + 1] = 12; data[i + 2] = 16; data[i + 3] = 255;
  }
  for (let y = 4; y < 12; y++) {
    for (let x = 4; x < 12; x++) {
      const i = (y * width + x) * 4;
      data[i] = 180; data[i + 1] = 160; data[i + 2] = 90;
    }
  }
  const png = await encodePng({ width, height, data });
  const measured = await measureRenderedView({ bytes: png, view: 'front' });
  assert.equal(measured.status, 'measured');
  assert.equal(measured.visualQuality, 'not_run');
  assert.equal(measured.triangleCountUsedAsQuality, false);
  assert.equal(measured.occupancy > 0.1, true);
  const comparison = compareVisualCandidates({
    baseline: { status: 'measured', views: [measured], defects: [{ kind: 'weak_silhouette' }] },
    candidate: { status: 'measured', views: [{ ...measured, occupancy: measured.occupancy + 0.05 }], defects: [] }
  });
  assert.equal(comparison.improved, true);
  assert.equal(comparison.regressed, false);
  assert.equal(comparison.visualQuality, 'not_run');
  const occupancyOnly = compareVisualCandidates({
    baseline: { status: 'measured', views: [measured], defects: [] },
    candidate: { status: 'measured', views: [{ ...measured, occupancy: measured.occupancy + 0.05 }], defects: [] }
  });
  assert.equal(occupancyOnly.improved, false);
  const faceted = compareVisualCandidates({
    baseline: { status: 'measured', views: [{ ...measured, facetScore: 0.04 }], defects: [] },
    candidate: { status: 'measured', views: [{ ...measured, facetScore: 0.18 }], defects: [] }
  });
  assert.equal(faceted.regressed, true);
  assert.equal(faceted.surfaceBecameMoreFaceted, true);
  assert.equal(faceted.visualQuality, 'not_run');
});

test('faceted meshes are grounded as surface defects without claiming visual quality', async () => {
  const width = 16, height = 16;
  const data = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < data.length; i += 4) {
    data[i] = 10; data[i + 1] = 12; data[i + 2] = 16; data[i + 3] = 255;
  }
  for (let y = 4; y < 12; y++) {
    for (let x = 4; x < 12; x++) {
      const i = (y * width + x) * 4;
      data[i] = 180; data[i + 1] = 160; data[i + 2] = 90;
    }
  }
  const png = await encodePng({ width, height, data });
  const observed = await observeCreativeVisuals({
    renders: [{ view: 'front', path: 'front.png' }],
    objects: [{ name: 'Body', type: 'MESH', hide: false, shadeSmooth: false, polygons: 12 }],
    readBytes: async () => png
  });
  assert.equal(observed.defects.some(defect => defect.kind === 'faceted_surface' && defect.object === 'Body'), true);
  assert.equal(observed.visualQuality, 'not_run');
});

test('close-up framing is not treated as a cropped presentation defect', async () => {
  const width = 16, height = 16;
  const data = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < data.length; i += 4) {
    data[i] = 10; data[i + 1] = 12; data[i + 2] = 16; data[i + 3] = 255;
  }
  for (let y = 0; y < 12; y++) {
    for (let x = 0; x < 12; x++) {
      const i = (y * width + x) * 4;
      data[i] = 180; data[i + 1] = 160; data[i + 2] = 90;
    }
  }
  const png = await encodePng({ width, height, data });
  const closeup = await observeCreativeVisuals({
    renders: [{ view: 'closeup', path: 'closeup.png' }],
    objects: [{ name: 'Body', type: 'MESH' }],
    readBytes: async () => png
  });
  const front = await observeCreativeVisuals({
    renders: [{ view: 'front', path: 'front.png' }],
    objects: [{ name: 'Body', type: 'MESH' }],
    readBytes: async () => png
  });
  assert.equal(closeup.defects.some(defect => defect.kind === 'cropped_presentation'), false);
  assert.equal(front.defects.some(defect => defect.kind === 'cropped_presentation'), true);
  assert.equal(closeup.visualQuality, 'not_run');
});

test('creative techniques reuse evidence and never store a creative outcome', () => {
  const technique = proposeCreativeTechnique({
    kind: 'targeted_refinement',
    evidenceDigests: ['b'.repeat(64)]
  });
  assert.equal(technique.grantsPermission, false);
  assert.equal(technique.inheritsVerification, false);
  assert.equal(technique.creativeOutcome, null);
});

test('unparsed creative briefs do not silently become default primitive geometry', () => {
  const unknown = selectGeometryAlgorithms({
    requirements: '',
    blenderAvailable: true
  });
  assert.deepEqual(unknown.parts, []);
  assert.deepEqual(unknown.operations, []);
  assert.equal(unknown.composition.status, 'rejected');
  assert.equal(unknown.composition.reason, 'NO_METHOD');

  const authored = selectGeometryAlgorithms({
    requirements: 'Create a pavilion with four columns and a roof',
    blenderAvailable: true
  });
  assert.ok(authored.parts.length > 0);
  assert.ok(authored.parts.every(part => part.part !== null));
});


test('method language must not erase a later physical non-penetration constraint', () => {
  const sameSentence = deriveStructuralRequirements('Build a base and a bracket using an algorithm, and the bracket must not intersect the base.');
  const separately = deriveStructuralRequirements('Build a base and a bracket. The bracket must not intersect the base.');
  const isNonPenetration = row => row.kind === 'non_penetration' && row.subject === 'bracket' && row.object === 'base';
  assert.equal(sameSentence.constraints.some(isNonPenetration), true);
  assert.equal(separately.constraints.some(isNonPenetration), true);
  assert.equal(sameSentence.parts.some(part => part.name === 'base'), true);
  assert.equal(sameSentence.parts.some(part => part.name === 'bracket'), true);
});


test('competing measured connections preserve a joint investigation instead of conflicting absolute moves', () => {
  const mesh = (name, x, hash) => ({ name, type: 'MESH', meshIdentity: hash.repeat(64),
    location: [x, 0, 0], worldBounds: { min: [x, 0, 0], max: [x+1, 1, 1] } });
  const observation = { sceneDigest: 'a'.repeat(64), workspaceRevision: 3,
    objects: [mesh('Child', 0, 'b'), mesh('Left', -4, 'c'), mesh('Right', 4, 'd')] };
  const defects = ['Left', 'Right'].map(parent => ({ kind: 'unnatural_connection', object: 'Child', parent }));
  const ground = defects => groundVisualDefects({ defects, observation, workspaceRevision: 3 });
  const single = proposeTargetedRepairs({ grounded: ground(defects.slice(0, 1)), observation });
  assert.equal(single.operations.length, 1);
  const joint = proposeTargetedRepairs({ grounded: ground(defects), observation });
  assert.equal(joint.operations.length, 0);
  assert.equal(joint.investigations.length, 2);
  for (const item of joint.investigations) {
    assert.deepEqual(item.jointConstraintParents, ['Left', 'Right']);
    assert.equal(item.translationRegion.status, 'infeasible_translation');
    assert.equal(item.translationRegion.contactVerified, false);
  }
  observation.objects = [mesh('Child', 0, 'b'), mesh('Left', 2, 'c'), mesh('Right', 3, 'd')];
  const feasible = proposeTargetedRepairs({ grounded: ground(defects), observation });
  assert.equal(feasible.operations.length, 0);
  for (const item of feasible.investigations) {
    assert.equal(item.translationRegion.status, 'candidate_region');
    assert.deepEqual(item.translationRegion.candidateDelta, [2, 0, 0]);
    assert.equal(item.translationRegion.contactVerified, false);
  }
});
