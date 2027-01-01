import test from 'node:test';
import { compileConstructionOperations, compilePrimitiveConstructionOperations } from '../src/core/creative-geometry-structure.mjs';
import assert from 'node:assert/strict';
import { isolateApplicationWorkspaceFiles, isApplicationPersistPath } from '../src/core/application-workspace.mjs';
import { projectApplicationState, applyApplicationCognitiveDelta } from '../src/core/application-state.mjs';
import { assessCreativeVisualsIndependently } from '../src/core/creative-visual-critic.mjs';
import { formulateCreativeRepairHypothesis, judgeCreativeRevision, projectRejectedCreativeRepair } from '../src/core/creative-revision-loop.mjs';
import { creativeRealityFeedback } from '../src/core/creative-reality-feedback.mjs';
import { groundVisualDefects, proposeTargetedRepairs } from '../src/core/creative-visual-repair.mjs';
import { measureAnimationObservation } from '../src/core/creative-animation-observation.mjs';
import { projectCreativeMemory, reuseVerifiedCreativeTechnique } from '../src/core/creative-memory.mjs';
import { constructionFinishGuard, constructionFeedback, isCreativeRevisionRequest, isModelDeliveryRequest } from '../src/core/construction-finish-guard.mjs';
import { proposeCreativeTechnique } from '../src/core/application-learning.mjs';

test('application persistence stays inside the application and package prefixes', () => {
  const isolated = isolateApplicationWorkspaceFiles([
    { path: 'assets/application/scene.blend', content: 'blend' },
    { path: 'assets/construction/' + 'a'.repeat(64) + '/manifest.json', content: '{}' },
    { path: 'src/core/agent-loop.mjs', content: 'nope' },
    { path: 'README.md', content: 'nope' }
  ]);
  assert.equal(isolated.files.length, 2);
  assert.deepEqual(isolated.rejected, ['src/core/agent-loop.mjs', 'README.md']);
  assert.equal(isApplicationPersistPath('assets/application/../secret'), false);
});

test('application observations bind workspace revision and invalidate stale evidence', () => {
  const first = projectApplicationState({
    applicationId: 'blender',
    sceneDigest: 'a'.repeat(64),
    objects: [{ name: 'Body', type: 'MESH' }],
    workspaceRevision: 4
  });
  const later = projectApplicationState({
    applicationId: 'blender',
    sceneDigest: 'a'.repeat(64),
    objects: [{ name: 'Body', type: 'MESH' }],
    workspaceRevision: 5
  });
  const delta = applyApplicationCognitiveDelta({
    previous: first,
    next: later,
    observations: [{ id: 'obs-1', contentDigest: first.contentDigest, workspaceRevision: 4 }]
  });
  assert.deepEqual(delta.invalidated, ['obs-1']);
  const stale = creativeRealityFeedback([{
    kind: 'tool',
    name: 'application_visual_observe',
    status: 'ok',
    output: { workspaceRevision: 4, visual: { defects: [] }, independentVisualAssessment: 'not_run' }
  }], 5);
  assert.equal(stale.reason, 'STALE_WORKSPACE_REVISION');
  assert.deepEqual(stale.toolHints, ['application_visual_observe']);
  assert.equal(stale.visualQuality, 'not_run');
});

test('independent visual assessment fails closed without a separate assessor', () => {
  const missing = assessCreativeVisualsIndependently({
    renders: [{ sha256: 'b'.repeat(64) }],
    sceneDigest: 'c'.repeat(64)
  });
  assert.equal(missing.independentVisualAssessment, 'not_run');
  assert.equal(missing.reason, 'INDEPENDENT_ASSESSOR_UNAVAILABLE');
  const self = assessCreativeVisualsIndependently({
    renders: [{ sha256: 'b'.repeat(64) }],
    sceneDigest: 'c'.repeat(64),
    assessment: { visualQuality: 'passed', dimensions: {} },
    assessorId: 'generator',
    generatorId: 'generator'
  });
  assert.equal(self.reason, 'GENERATOR_CANNOT_ATTEST_AESTHETICS');
  assert.equal(self.visualQuality, 'not_run');
});

test('visual grounding does not invent a default mesh or bone', () => {
  const grounded = groundVisualDefects({
    defects: [{ kind: 'weak_silhouette', view: 'front' }],
    observation: {
      sceneDigest: 'd'.repeat(64),
      objects: [
        { name: 'Core', type: 'MESH', materials: ['Hide'], modifiers: ['SUBSURF'], vertexGroups: ['core'] },
        { name: 'Plate', type: 'MESH', materials: ['Crystal'] },
        { name: 'Rig', type: 'ARMATURE', bones: [{ name: 'spokeA' }] }
      ],
      lights: ['Sun'],
      actions: [{ name: 'Pulse', channels: [{ dataPath: 'pose.bones["spokeA"].rotation_euler', arrayIndex: 0 }] }]
    },
    workspaceRevision: 3
  });
  assert.equal(grounded.defects[0].object, null);
  assert.equal(grounded.defects[0].bone, null);
  assert.equal(grounded.workspaceRevision, 3);
});

test('measured disconnections propose independent corrections without replacing unrelated parts', () => {
  const shaA = 'a'.repeat(64);
  const shaB = 'b'.repeat(64);
  const sceneDigest = 'd'.repeat(64);
  const center = { name: 'Carapace', type: 'MESH', location: [0, 0, 0.3],
    meshIdentity: shaA,
    worldBounds: { min: [-0.5, -0.5, 0], max: [0.5, 0.5, 0.6] } };
  const claw = { name: 'Claw', type: 'MESH', location: [2.5, 0, 0.3],
    meshIdentity: shaB, worldBounds: { min: [2.4, -0.1, 0.2], max: [2.6, 0.1, 0.4] } };
  const feeler = { name: 'Feeler', type: 'MESH', location: [-2.5, 0, 0.3],
    meshIdentity: shaB, worldBounds: { min: [-2.6, -0.1, 0.2], max: [-2.4, 0.1, 0.4] } };
  const observation = { sceneDigest, workspaceRevision: 7, objects: [center, claw, feeler] };
  const grounded = groundVisualDefects({
    defects: [
      { kind: 'unnatural_connection', object: 'Claw', parent: 'Carapace' },
      { kind: 'unnatural_connection', object: 'Feeler', parent: 'Carapace' }
    ],
    observation, sceneDigest, workspaceRevision: 7
  });
  assert.equal(grounded.defects[0].meshIdentity, shaB);
  assert.equal(grounded.defects[0].parentMeshIdentity, shaA);
  const repair = proposeTargetedRepairs({ grounded, observation });
  assert.deepEqual(repair.operations.map(row => row.args.name), ['Claw', 'Feeler']);
  assert.deepEqual(repair.operations[0].args.location, [0.6, 0, 0.3]);
  assert.deepEqual(repair.operations[1].args.location, [-0.6, 0, 0.3]);
  for (const defect of grounded.defects) {
    const hypothesis = formulateCreativeRepairHypothesis({ defect, repair });
    assert.equal(hypothesis.intervention?.args.name, defect.object);
    const reordered = { ...repair, operations: [...repair.operations].reverse() };
    assert.deepEqual(formulateCreativeRepairHypothesis({ defect, repair: reordered }).intervention, hypothesis.intervention);
    assert.equal(formulateCreativeRepairHypothesis({ defect: { ...defect, workspaceRevision: 8 }, repair }).intervention, null);
    assert.equal(formulateCreativeRepairHypothesis({ defect, repair: { ...repair, operationBindings: [] } }).intervention, null);
    assert.equal(formulateCreativeRepairHypothesis({ defect, repair: { ...repair, operations: [] } }).intervention, null);
  }
  assert.equal(repair.regenerateEntireAsset, false);
  assert.equal(repair.preserveUnaffected, true);
  assert.equal(repair.independentVerification, 'not_run');
});

test('connection repair refuses stale scene, stale revision, changed mesh and missing bounds', () => {
  const sceneDigest = 'c'.repeat(64);
  const mesh = { name: 'Appendage', type: 'MESH', location: [3, 0, 0],
    meshIdentity: 'a'.repeat(64), worldBounds: { min: [2.9, -0.1, -0.1], max: [3.1, 0.1, 0.1] } };
  const core = { name: 'Core', type: 'MESH', location: [0, 0, 0],
    meshIdentity: 'b'.repeat(64), worldBounds: { min: [-0.5, -0.5, -0.5], max: [0.5, 0.5, 0.5] } };
  const observation = { sceneDigest, workspaceRevision: 10, objects: [mesh, core] };
  const grounded = groundVisualDefects({
    defects: [{ kind: 'unnatural_connection', object: 'Appendage', parent: 'Core' }],
    observation, sceneDigest, workspaceRevision: 10
  });
  const proposals = candidate => proposeTargetedRepairs({ grounded, observation: candidate }).operations;
  assert.equal(proposals(observation).length, 1);
  assert.deepEqual(proposals({ ...observation, sceneDigest: 'd'.repeat(64) }), []);
  assert.deepEqual(proposals({ ...observation, workspaceRevision: 11 }), []);
  assert.deepEqual(proposals({ ...observation, workspaceRevision: null }), []);
  assert.deepEqual(proposeTargetedRepairs({ grounded: { ...grounded, defects: grounded.defects.map(defect => ({ ...defect, workspaceRevision: null })) }, observation }).operations, []);
  assert.deepEqual(proposals({ ...observation, objects: [{ ...mesh, meshIdentity: 'e'.repeat(64) }, core] }), []);
  assert.deepEqual(proposals({ ...observation, objects: [{ ...mesh, worldBounds: null }, core] }), []);
  assert.deepEqual(proposals({ ...observation, objects: [{ ...mesh, parent: 'Rig' }, core] }), []);
  const parented = proposeTargetedRepairs({
    grounded,
    observation: {
      ...observation,
      objects: [{ ...mesh, parent: 'Rig', location: [0.2, 0, 0], worldLocation: [3, 0, 0] }, core]
    }
  }).operations;
  assert.equal(parented.length, 1);
  assert.equal(parented[0].args.space, 'world');
  assert.deepEqual(parented[0].args.location, [0.6, 0, 0]);
  assert.deepEqual(proposals({ ...observation, objects: [mesh] }), []);
});

test('revision judgment does not treat measured defects as visual quality', () => {
  const hypothesis = formulateCreativeRepairHypothesis({
    defect: { kind: 'faceted_surface', object: 'Body' },
    repair: { operations: [{ op: 'shade_smooth', args: { name: 'Body' } }] }
  });
  assert.equal(hypothesis.preserveUnaffected, true);
  const measured = judgeCreativeRevision({
    before: { defects: [{ kind: 'faceted_surface' }] },
    after: { defects: [] }
  });
  assert.equal(measured.accepted, false);
  assert.equal(measured.decision, 'measured_only');
  assert.equal(measured.status, 'needs_human');
  assert.equal(measured.visualQuality, 'not_run');
  const significant = judgeCreativeRevision({
    before: { defects: [{ kind: 'faceted_surface' }] },
    after: { defects: [] },
    significant: true
  });
  assert.equal(significant.accepted, false);
  assert.equal(significant.reason, 'INDEPENDENT_IMPROVEMENT_EVIDENCE_REQUIRED');
  const rejected = judgeCreativeRevision({
    before: { defects: [] },
    after: { defects: [{ kind: 'weak_silhouette' }] },
    remainingUsd: 0
  });
  assert.equal(rejected.reason, 'AUTHORIZED_BUDGET_EXHAUSTED');
  const negative = projectRejectedCreativeRepair({
    hypothesis,
    judgment: { decision: 'reject', accepted: false, reason: 'REVISION_DID_NOT_REDUCE_DEFECTS' }
  });
  assert.equal(negative.status, 'not_run');
  const verifiedNegative = projectRejectedCreativeRepair({ hypothesis, judgment: {
    decision: 'reject', accepted: false, independentComparisonVerified: true,
    reason: 'INDEPENDENT_ASSESSMENT_DID_NOT_IMPROVE'
  } });
  // An unbound legacy operation cannot establish a causal hypothesis.
  assert.equal(hypothesis.intervention, null);
  assert.equal(hypothesis.status, 'not_run');
  assert.equal(verifiedNegative.status, 'not_run');
  assert.equal(projectRejectedCreativeRepair({ hypothesis, judgment: {
    decision: 'reject', accepted: false, independentComparisonVerified: true,
    reason: 'GEOMETRY_TRADEOFF_UNRESOLVED'
  } }).status, 'not_run');
  const inconclusive = projectRejectedCreativeRepair({
    hypothesis,
    judgment: { accepted: false, reason: 'REVISION_DID_NOT_REDUCE_DEFECTS' }
  });
  assert.equal(inconclusive.status, 'not_run');
});

test('animation measurements stay anatomy-agnostic and do not claim quality', () => {
  const measured = measureAnimationObservation({
    clipPresent: true,
    samples: [
      { frame: 1, root: [0, 0, 0], meshBounds: { height: 1 }, bones: [{ name: 'core', head: [0, 0, 0.4], tail: [0, 0, 0.8] }] },
      { frame: 12, root: [0, 0, 0.1], meshBounds: { height: 1.1 }, bones: [{ name: 'core', head: [0, 0, 0.5], tail: [0, 0, 0.9] }] },
      { frame: 24, root: [0, 0, 0], meshBounds: { height: 1 }, bones: [{ name: 'core', head: [0, 0, 0.4], tail: [0, 0, 0.8] }] }
    ],
    contacts: [{ frame: 1, bone: 'core', contact: true, sliding: false, head: [0, 0, 0.4] }]
  });
  assert.equal(measured.assumedHumanoid, false);
  assert.equal(measured.animationQuality, 'not_run');
  assert.equal(measured.loopContinuityDelta, 0);
  assert.equal(measured.rootMotion > 0, true);
});

test('creative memory invalidates only changed domains and never grants permission', () => {
  const first = projectCreativeMemory({
    identity: { digest: 'e'.repeat(64) },
    observation: {
      sceneDigest: 'f'.repeat(64),
      objects: [{ name: 'Body', type: 'MESH', materials: ['Hide'] }, { name: 'Rig', type: 'ARMATURE' }],
      actions: [{ name: 'Pulse' }]
    }
  });
  const changed = projectCreativeMemory({
    identity: { digest: 'e'.repeat(64) },
    observation: {
      sceneDigest: '1'.repeat(64),
      objects: [{ name: 'Body', type: 'MESH', materials: ['Hide'] }, { name: 'Rig', type: 'ARMATURE' }],
      actions: [{ name: 'Pulse' }]
    },
    previous: first
  });
  assert.equal(changed.invalidated.includes('geometry'), true);
  assert.equal(changed.preserved.includes('materials'), false);
  assert.equal(changed.invalidated.includes('materials'), true);
  assert.equal(changed.comparison, 'domain_evidence_missing');
  const technique = proposeCreativeTechnique({ kind: 'material_development', evidenceDigests: ['a'.repeat(64)] });
  const reuse = reuseVerifiedCreativeTechnique(technique, changed);
  assert.equal(reuse.grantsPermission, false);
  assert.equal(reuse.reusable, false);
});

test('studio delivery requires importing a packaged Blender GLB and revising the same asset', () => {
  const boss = 'Create an original dark-fantasy final boss with a distinctive nonhumanoid anatomy, sophisticated organic surfaces, cinematic materials and a powerful combat animation.';
  const revise = 'Make its silhouette more intimidating, improve the organic transitions around its articulated limbs, and make its attack animation feel heavier and more powerful.';
  assert.equal(isModelDeliveryRequest(boss), true);
  assert.equal(isCreativeRevisionRequest(revise), true);
  const packaged = {
    kind: 'tool', name: 'application_invoke', status: 'ok',
    output: { status: 'ok', packaged: { status: 'packaged', manifestPath: 'assets/construction/' + 'a'.repeat(64) + '/manifest.json', manifestSha256: 'b'.repeat(64) } }
  };
  assert.match(constructionFinishGuard([packaged], { goal: boss, available: true }).message, /chat_asset_import_engine_manifest/);
  const stored = { kind: 'tool', name: 'chat_asset_import_engine_manifest', status: 'ok', output: { status: 'candidate_stored', chatAsset: { assetId: 'boss-1', sha256: 'c'.repeat(64) } } };
  assert.equal(constructionFinishGuard([stored], { goal: revise, available: true }).reason, 'MODEL_VISUAL_EVIDENCE_INCOMPLETE');
  const hints = constructionFeedback([packaged], boss, ['chat_asset_import_engine_manifest', 'application_visual_observe']);
  assert.deepEqual(hints.toolHints, ['chat_asset_import_engine_manifest', 'application_visual_observe']);
});


test('creative feedback cannot recommend repairs from unbound observations', () => {
  for (const identity of [{ workspaceRevision: 4 }, { sceneDigest: 'a'.repeat(64) }, { workspaceRevision: -1, sceneDigest: 'a'.repeat(64) }]) {
    const result = creativeRealityFeedback([{ kind: 'tool', name: 'application_visual_observe', status: 'ok', output: { ...identity, visual: { defects: [{ kind: 'weak_silhouette' }] } } }]);
    assert.equal(result.next, 'reobserve_changed_asset');
    assert.equal(result.visualQuality, 'not_run');
    assert.equal(result.reason, 'SCENE_CHANGED_OR_UNBOUND');
    assert.deepEqual(result.toolHints, ['application_visual_observe']);
  }
});


test('independent critic cannot attest matching absent or invalid revisions', () => {
  const renders = [{ view: 'front', sha256: 'a'.repeat(64) }];
  for (const revision of [null, -1, 1.5]) {
    const result = assessCreativeVisualsIndependently({ renders, assessedRenders: renders,
      sceneDigest: 'b'.repeat(64), assessmentSceneDigest: 'b'.repeat(64),
      workspaceRevision: revision, assessmentWorkspaceRevision: revision,
      assessorId: 'critic', generatorId: 'generator', assessment: { visualQuality: 'passed' } });
    assert.equal(result.reason, 'ASSESSMENT_CONTEXT_MISMATCH');
    assert.equal(result.visualQuality, 'not_run');
  }
});


test('creative defects request investigation instead of conflicting preset edits', () => {
  const observation = { sceneDigest: 'a'.repeat(64), workspaceRevision: 3, objects: [{ name: 'Body', type: 'MESH' }] };
  const grounded = groundVisualDefects({ observation, workspaceRevision: 3, defects: ['weak_silhouette', 'cropped_presentation', 'underexposed_presentation', 'flat_surface_response'].map(kind => ({ kind, object: 'Body' })) });
  const repair = proposeTargetedRepairs({ grounded, observation });
  assert.deepEqual(repair.operations, []);
  assert.equal(repair.investigations.length, 4);
  assert.ok(repair.investigations.every(item => item.next === 'formulate_and_test_intervention'));
  assert.deepEqual(proposeTargetedRepairs({ grounded, observation: { ...observation, workspaceRevision: 4 } }).investigations, []);
});


test('unresolved connections retain separate investigation targets', () => {
  const observation = { sceneDigest: 'a'.repeat(64), workspaceRevision: 3, objects: ['Body', 'A', 'B'].map(name => ({ name, type: 'MESH' })) };
  const grounded = groundVisualDefects({ observation, workspaceRevision: 3, defects: ['A', 'B'].map(parent => ({ kind: 'unnatural_connection', object: 'Body', parent })) });
  const repair = proposeTargetedRepairs({ grounded, observation });
  assert.deepEqual(repair.operations, []);
  assert.deepEqual(repair.investigations.map(item => item.parent), ['A', 'B']);
});


test('creative hypotheses distinguish unresolved investigations and revision identities', () => {
  const defect = { kind: 'weak_silhouette', object: 'Body', sceneDigest: 'a'.repeat(64), workspaceRevision: 3 };
  const investigation = { ...defect, parent: null, bone: null, view: null };
  const pending = formulateCreativeRepairHypothesis({ defect, repair: { investigations: [investigation] } });
  assert.equal(pending.hypothesis, null);
  assert.equal(pending.next, 'formulate_and_test_intervention');
  assert.equal(pending.status, 'not_run');
  const changed = formulateCreativeRepairHypothesis({ defect: { ...defect, workspaceRevision: 4 } });
  assert.notEqual(changed.id, pending.id);
  assert.equal(changed.next, 'obtain_grounded_evidence');
});


test('creative feedback forwards only current investigation briefs to the Operator', () => {
  const sceneDigest = 'a'.repeat(64), workspaceRevision = 3;
  const current = { kind: 'weak_silhouette', sceneDigest, workspaceRevision, next: 'formulate_and_test_intervention' };
  const result = creativeRealityFeedback([{ kind: 'tool', name: 'application_visual_observe', status: 'ok', output: {
    workspaceRevision, observation: { sceneDigest }, repair: { investigations: [current, { ...current, workspaceRevision: 2 }] }
  } }], 3);
  assert.deepEqual(result.investigations, [current]);
  assert.equal(result.next, 'formulate_and_test_intervention');
  assert.equal(result.visualQuality, 'not_run');
});


test('revision comparison rejects swapped view hashes and absent revision identity', () => {
  const views = [{ view: 'front', sha256: 'a'.repeat(64), status: 'measured' }, { view: 'side', sha256: 'b'.repeat(64), status: 'measured' }];
  const before = { sceneDigest: 'c'.repeat(64), workspaceRevision: 3, views, defects: [{}] };
  const after = { ...before, sceneDigest: 'd'.repeat(64), workspaceRevision: 4, defects: [] };
  const critic = (observation, verdict) => ({ sceneDigest: observation.sceneDigest, workspaceRevision: observation.workspaceRevision, visualQuality: verdict, independentVisualAssessment: verdict, assessedRenders: views, renderSha256: views.map(v => v.sha256) });
  const independentBefore = critic(before, 'failed'), independentAfter = critic(after, 'passed');
  assert.equal(judgeCreativeRevision({ before, after, independentBefore, independentAfter }).accepted, true);
  const swapped = { ...independentAfter, assessedRenders: [{ ...views[0], sha256: views[1].sha256 }, { ...views[1], sha256: views[0].sha256 }] };
  assert.equal(judgeCreativeRevision({ before, after, independentBefore, independentAfter: swapped }).accepted, false);
  assert.equal(judgeCreativeRevision({ before, after: { ...after, workspaceRevision: null }, independentBefore, independentAfter: { ...independentAfter, workspaceRevision: null } }).accepted, false);
});


test('new creative techniques use explicit dependencies rather than names', () => {
  const technique = proposeCreativeTechnique({ kind: 'adaptive_surface_solver', domainDependencies: ['geometry'], evidenceDigests: ['a'.repeat(64)] });
  const observation = { sceneDigest: 'b'.repeat(64), domainDigests: { geometry: 'c'.repeat(64), materials: 'd'.repeat(64) } };
  const previous = projectCreativeMemory({ observation, workspaceRevision: 1 });
  const current = projectCreativeMemory({ observation: { ...observation, domainDigests: { ...observation.domainDigests, materials: 'e'.repeat(64) } }, previous, workspaceRevision: 2 });
  assert.equal(reuseVerifiedCreativeTechnique(technique, current).reusable, true);
  assert.equal(reuseVerifiedCreativeTechnique(technique, current).inheritsVerification, false);
  assert.equal(reuseVerifiedCreativeTechnique({ ...technique, domainDependencies: null }, current).reusable, false);
  const changed = projectCreativeMemory({ observation: { ...observation, domainDigests: { geometry: 'f'.repeat(64) } }, previous, workspaceRevision: 3 });
  assert.equal(reuseVerifiedCreativeTechnique(technique, changed).reusable, false);
  assert.throws(() => proposeCreativeTechnique({ kind: 'unknown_solver', evidenceDigests: ['a'.repeat(64)] }), /DEPENDENCIES_REQUIRED/);
});

test('plant trial hypotheses require exact scene and workspace revision', () => {
  const defect = { kind: 'foot_sliding', object: 'Rig', bone: 'Foot',
    sceneDigest: 'a'.repeat(64), workspaceRevision: 7 };
  const trial = { status: 'measured', applied: false, reviewable: true,
    armature: 'Rig', bone: 'Foot', sceneDigest: defect.sceneDigest, workspaceRevision: 7 };
  const formulate = plantTrial => formulateCreativeRepairHypothesis({ defect: { ...defect, plantTrial } });
  assert.equal(formulate(trial).status, 'measured_only');
  assert.equal(formulate({ ...trial, workspaceRevision: 6 }).status, 'not_run');
  assert.equal(formulate({ ...trial, workspaceRevision: undefined }).status, 'not_run');
  assert.equal(formulate({ ...trial, sceneDigest: 'b'.repeat(64) }).status, 'not_run');
  assert.equal(formulateCreativeRepairHypothesis({ defect: { ...defect, workspaceRevision: undefined,
    plantTrial: { ...trial, workspaceRevision: undefined } } }).status, 'not_run');
});

test('organic skeleton compiler never silently discards segments above its limit', () => {
  const compile = count => compileConstructionOperations({ structure: {
    parts: [{ id: 'branches', role: 'branch', count, branching: true, organic: true }],
    relations: [], materials: [], acceptance: {}, needs: {}
  } });
  const atLimit = compile(24);
  const skeleton = [...(atLimit.operations ?? []), ...(atLimit.batches ?? []).flat()]
    .find(op => op.op === 'build_skeleton');
  assert.equal(skeleton?.args.segments.length, 24);
  const overLimit = compile(25);
  assert.equal(overLimit.status, 'not_run');
  assert.ok(overLimit.unresolved.includes('SKELETON_SEGMENT_LIMIT_EXCEEDED'));
  assert.deepEqual(overLimit.operations, []);
  assert.deepEqual(overLimit.batches, []);
});

test('primitive construction never silently drops required material or inspection operations', () => {
  const structure = count => ({ parts: [{ id: 'detail', role: 'detail', count }] });
  const exact = compilePrimitiveConstructionOperations({ structure: structure(62) });
  assert.equal(exact.status, 'ready');
  assert.equal(exact.operations.length, 64);
  assert.deepEqual(exact.operations.slice(-2).map(row => row.op), ['add_material', 'inspect']);
  const overflow = compilePrimitiveConstructionOperations({ structure: structure(63) });
  assert.equal(overflow.status, 'not_run');
  assert.equal(overflow.reason, 'PRIMITIVE_OPERATION_BUDGET_EXCEEDED');
  assert.equal(overflow.requiredOperations, 65);
  assert.deepEqual(overflow.operations, []);
});
