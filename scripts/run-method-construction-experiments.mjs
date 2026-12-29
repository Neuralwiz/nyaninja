#!/usr/bin/env node
/**
 * Three fixture-driven /api/chat experiments that carry verified algorithm
 * methods into real Blender constructions. Saves renders, GLB files and
 * measurements. Model responses are scripted, so this is not autonomous evidence.
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { PROJECT_ID } from '../test/support/algorithm-chat-harness.mjs';
import * as chain from '../test/support/method-construction-chain.mjs';

const { invoke, observe, opResult, script, deliver, exportGlb, driveChat, stage } = chain;
const out = process.env.NYANINJA_EXPERIMENT_DIR || '/opt/cursor/artifacts/method-construction';
rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });

const ok = (value, status = 'ok') => {
  assert.equal(value?.status, status, JSON.stringify(value).slice(0, 900));
  return value;
};
const close = (a, b, tolerance = 1e-6) => assert.ok(Math.abs(a - b) <= tolerance * Math.max(1, Math.abs(b)), a + ' != ' + b);
const searchSummary = s => ({
  status: s.status, outcome: s.outcome, strategy: s.strategy ?? 'halton', evaluated: s.evaluated, refined: s.refined ?? 0, stopped: s.stopped ?? null,
  baseline: s.baseline, selected: s.selected, selectedDigest: s.selectedDigest, replayed: s.replayed,
  rejected: s.rejected, paretoFront: s.paretoFront?.length ?? null
});

const context = await chain.chainContext();
const artifacts = [];
function capture(dir, label) {
  const renders = path.join(context.execution.workspace, 'assets/application/renders');
  if (!existsSync(renders)) return;
  for (const name of readdirSync(renders).filter(file => file.endsWith('.png'))) {
    const target = path.join(dir, label + '-' + name);
    copyFileSync(path.join(renders, name), target);
    artifacts.push(target);
  }
}
async function saveDelivered(dir, delivered) {
  ok(delivered, 'candidate_stored');
  const asset = await context.coordinator.getProjectAsset({ projectId: PROJECT_ID, assetId: delivered.chatAsset.assetId });
  const bytes = new Uint8Array(await (await context.bucket.get(asset.objectKey)).arrayBuffer());
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  assert.equal(sha256, delivered.chatAsset.sha256);
  const target = path.join(dir, 'delivered.glb');
  writeFileSync(target, bytes);
  artifacts.push(target);
  return { assetId: asset.assetId, sha256, bytes: bytes.byteLength };
}
function folder(name) {
  const dir = path.join(out, name);
  mkdirSync(dir, { recursive: true });
  return dir;
}
const visual = value => ({ sceneDigest: value.sceneDigest, visualQuality: value.visualQuality, defects: value.visual?.defects ?? [],
  views: (value.visual?.views ?? []).map(v => ({ view: v.view, occupancy: v.occupancy, cropped: v.cropped, subjectMask: v.subjectMask ?? null })), objectRegions: value.objectRegions ?? [],
  comparison: value.visualComparison ? { status: value.visualComparison.status } : null, preservation: value.preservation ?? null });

const report = { schema: 'nyaninja/method-construction-experiments/v1',
  commit: spawnSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).stdout.trim(),
  evidence: 'fixture_verified', autonomousProblemSolving: 'not_run', paidModelCalls: 0, experiments: [] };

try {
  // 1. Develop a method, reject a wrong hypothesis, search, and build the winner.
  const one = folder('1-loaded-arm');
  const armContext = { length: 0.6, load: 40, modulus: 69, density: 2700 };
  const armSearch = { context: armContext, baseline: { radius: 0.02 }, parameters: [{ name: 'radius', min: 0.004, max: 0.025 }],
    objective: { metric: 'mass', direction: 'minimize' }, invariants: [{ metric: 'deflection', op: 'lte', value: 6 }, { metric: 'stress', op: 'lte', value: 80 }],
    tradeoffs: [{ metric: 'deflection', direction: 'minimize' }], adaptive: true, budget: 20 };
  const base = [{ op: 'add_primitive', args: { kind: 'cube', name: 'Mount', location: [-0.05, 0, 0.3], scale: [0.05, 0.08, 0.3] } }];
  const material = { op: 'add_material', args: { name: 'Alloy', object: 'Arm', color: [0.7, 0.72, 0.75], metallic: 0.8, roughness: 0.35 } };
  let shots = 0;
  const first = await driveChat(context, 'exp-arm', 'Build a 3D model in Blender of a mount and an arm. Develop and verify an algorithm for the arm stiffness, search for the lightest radius that stays within the deflection limit, and construct that arm.', [
    () => ({ name: 'algorithm_evaluate', args: { algorithmId: 'rod_stiffness', language: 'python', source: chain.wrongRodSource,
      alternatives: [{ algorithmId: 'rod_stiffness', source: chain.rodSource }], reference: { source: chain.rodReference, language: 'javascript' },
      tolerance: 1e-6, ...chain.rodSuite(0), properties: chain.rodProperties, persistMethod: true, applicability: ['cantilever_rod'],
      limitations: ['euler_bernoulli_small_deflection', 'solid_circular_section'], search: armSearch } }),
    developed => invoke([...base, script('arm', developed.storedMethod.identity, chain.armScript, { inputs: { ...armContext, ...armSearch.baseline } }), material, ...stage([0.3, 0, 0.4])], { resetScene: true }),
    () => observe(),
    (_, all) => invoke([...base, script('arm', all[0].storedMethod.identity, chain.armScript, { selectedDigest: all[0].search.selectedDigest }), material, ...stage([0.3, 0, 0.4]), exportGlb], { resetScene: true }),
    () => observe(),
    (_, all) => deliver(all[3])
  ], { onStep: (call, value) => { if (call.name === 'application_visual_observe' && value.status === 'ok') capture(one, shots++ ? 'after' : 'before'); } });
  const [developed, baselineArm, beforeArm, builtArm, afterArm, deliveredArm] = first.results;
  ok(developed, 'passed');
  assert.equal(developed.attempts[0].status, 'failed');
  assert.equal(developed.differential.status, 'passed');
  ok(baselineArm);
  ok(builtArm);
  const armResult = opResult(builtArm, 'run_isolated_script').result;
  assert.equal(builtArm.usedMethods[0].selectedDigest, developed.search.selectedDigest);
  close(armResult.radius, developed.search.selected.parameters.radius);
  close(armResult.metrics.mass, developed.search.selected.metrics.mass);
  const expectedVolume = Math.PI * armResult.radius ** 2 * armContext.length;
  const armDelivery = await saveDelivered(one, deliveredArm);
  assert.equal(armDelivery.sha256, builtArm.delivery.glbSha256);
  report.experiments.push({
    id: 'loaded-arm', capabilities: ['algorithm_evaluate', 'application_invoke', 'application_visual_observe', 'chat_asset_import_engine_manifest'],
    workingMethod: 'develop method with alternative and differential reference, adaptive parameter search, bind selectedDigest into Blender',
    failedHypotheses: developed.attempts.filter(item => item.status !== 'passed'),
    verification: { independent: developed.independentVerification.status, differential: developed.differential.status, structure: builtArm.constructionSummary.structure?.status ?? null, deliveredHashMatchesExport: true },
    search: searchSummary(developed.search),
    quality: { baselineMassKg: developed.search.baseline.metrics.mass, selectedMassKg: armResult.metrics.mass, deflectionMm: armResult.metrics.deflection,
      closed: armResult.closed, meshVolume: armResult.volume, analyticVolume: expectedVolume },
    visual: { before: visual(beforeArm), after: visual(afterArm) },
    delivery: armDelivery, reusableKnowledge: { algorithmId: 'rod_stiffness', identity: developed.storedMethod.identity },
    runs: [first.metrics]
  });

  // 2. Reuse the arm method inside a new composition for a vibrating mast.
  const two = folder('2-vibrating-mast');
  const rodId = developed.storedMethod.identity;
  const mastContext = { length: 0.8, load: 20, tipMass: 1.5, modulus: 200, density: 7850 };
  const mastSearch = { context: mastContext, baseline: { radius: 0.025 }, parameters: [{ name: 'radius', min: 0.008, max: 0.03 }],
    objective: { metric: 'mass', direction: 'minimize' }, invariants: [{ metric: 'frequency', op: 'gte', value: 8 }, { metric: 'stress', op: 'lte', value: 100 }],
    tradeoffs: [{ metric: 'frequency', direction: 'maximize' }], adaptive: true, budget: 20 };
  shots = 0;
  const second = await driveChat(context, 'exp-mast', 'Build a 3D model in Blender of a mast. Reuse the stored rod stiffness algorithm method, compose it with a resonance method, search for a light mast above the minimum frequency, and animate its vibration.', [
    () => ({ name: 'algorithm_method_reuse', args: { action: 'discover' } }),
    () => ({ name: 'algorithm_evaluate', args: { algorithmId: 'tip_resonance', language: 'python', source: chain.resonanceSource, tolerance: 1e-6,
      ...chain.resonanceSuite, properties: chain.resonanceProperties, persistMethod: true, applicability: ['single_mode_resonance'] } }),
    resonance => ({ name: 'algorithm_method_reuse', args: { action: 'compose', algorithmId: 'mast_resonance', tolerance: 1e-6,
      steps: [{ identity: rodId }, { identity: resonance.storedMethod.identity }], expose: ['mass', 'stress'],
      ...chain.mastSuite(0), properties: chain.mastProperties, persistMethod: true, applicability: 'vibrating_mast', search: mastSearch } }),
    composed => invoke([script('mast', composed.storedMethod.identity, chain.mastScript, { inputs: { ...mastContext, ...mastSearch.baseline } }), ...stage([0, 0, 0.4])], { resetScene: true }),
    () => observe(),
    (_, all) => invoke([script('mast', all[2].storedMethod.identity, chain.mastScript, { selectedDigest: all[2].search.selectedDigest }),
      { op: 'bind_mesh', args: { mesh: 'Mast', armature: 'Rig' } },
      { op: 'add_material', args: { name: 'Steel', object: 'Mast', color: [0.4, 0.45, 0.5], metallic: 0.9, roughness: 0.3 } },
      ...stage([0, 0, 0.4]), { op: 'sample_motion', args: { armature: 'Rig' } }, exportGlb], { resetScene: true }),
    () => observe(),
    (_, all) => deliver(all[5])
  ], { onStep: (call, value) => { if (call.name === 'application_visual_observe' && value.status === 'ok') capture(two, shots++ ? 'after' : 'before'); } });
  const [discovered, resonance, composed, baselineMast, beforeMast, builtMast, afterMast, deliveredMast] = second.results;
  assert.ok(discovered.methods.some(item => item.identity === rodId && item.reuse.reusable));
  ok(resonance, 'passed');
  ok(composed, 'passed');
  ok(baselineMast);
  ok(builtMast);
  const mastResult = opResult(builtMast, 'run_isolated_script').result;
  close(mastResult.metrics.frequency, composed.search.selected.metrics.frequency);
  const motion = builtMast.motionSamples?.[0];
  assert.ok(motion?.frames?.length > 1, JSON.stringify(builtMast.motionSamples).slice(0, 400));
  const mastDelivery = await saveDelivered(two, deliveredMast);
  report.experiments.push({
    id: 'vibrating-mast', capabilities: ['algorithm_method_reuse', 'algorithm_evaluate', 'application_invoke', 'application_visual_observe', 'chat_asset_import_engine_manifest'],
    workingMethod: 'discover stored method, develop one new stage, compose and independently verify, search on the composition, build and animate',
    reused: { identity: rodId, from: 'loaded-arm', avoidedRedevelopment: true },
    verification: { composition: composed.status, parentVerificationInherited: composed.parentVerificationInherited,
      independent: composed.verification.independentVerification.status, motionEvidence: 'kinematic_keyframes_from_analytic_frequency', physicsSimulation: 'not_run' },
    search: searchSummary(composed.search),
    quality: { baselineMassKg: composed.search.baseline.metrics.mass, selectedMassKg: mastResult.metrics.mass, frequencyHz: mastResult.metrics.frequency,
      periodFrames: mastResult.periodFrames, playbackSlowdown: mastResult.slowdown, sampledFrames: motion.frames.length },
    visual: { before: visual(beforeMast), after: visual(afterMast) },
    delivery: mastDelivery, reusableKnowledge: { algorithmId: 'mast_resonance', identity: composed.storedMethod.identity, parents: composed.composition.parents.map(p => p.algorithmId) },
    runs: [second.metrics]
  });

  // 3. Local edit of an existing organic shell, with a rejected candidate, interruption and resume.
  const three = folder('3-local-shell-edit');
  const scope = { objects: ['Shell'], region: { center: [0, 0, 1.02], radius: 0.35 }, preserve: ['topology', 'placement', 'materials'] };
  const rippleInputs = { x: 0, amplitude: 0.06, frequency: 6, damping: 1.5 };
  const third = await driveChat(context, 'exp-shell', 'Build a 3D model in Blender of an organic shell on a plinth. Develop and verify a ripple algorithm and use it to edit only the top region of the shell.', [
    () => invoke([
      { op: 'run_isolated_script', args: { path: 'assets/application/scripts/shell.py', source: chain.shellScript } },
      { op: 'add_primitive', args: { kind: 'cylinder', name: 'Plinth', location: [0, 0, 0.1], scale: [0.45, 0.45, 0.1] } },
      { op: 'shade_smooth', args: { name: 'Plinth' } },
      { op: 'add_material', args: { name: 'Clay', object: 'Shell', color: [0.62, 0.42, 0.3], roughness: 0.7 } },
      ...stage([0, 0, 0.6])
    ], { resetScene: true }),
    () => observe(),
    () => ({ name: 'algorithm_evaluate', args: { algorithmId: 'damped_ripple', language: 'python', source: chain.rippleSource, tolerance: 1e-9,
      ...chain.rippleSuite(0), properties: chain.rippleProperties, persistMethod: true, applicability: ['surface_profile'] } }),
    (ripple, all) => invoke([script('ripple', ripple.storedMethod.identity, chain.rippleScript + 'bpy.data.objects["Plinth"].location.z += 0.1\n', { inputs: rippleInputs })],
      { expectedSceneDigest: all[0].constructionSummary.sceneDigest, changeScope: scope })
  ], { onStep: (call, value) => { if (call.name === 'application_visual_observe' && value.status === 'ok') capture(three, 'before'); } });
  const [shell, beforeShell, rippleMethod, rejected] = third.results;
  ok(shell);
  ok(rippleMethod, 'passed');
  ok(rejected, 'rolled_back');
  const rippleId = rippleMethod.storedMethod.identity;
  const shellDigest = shell.constructionSummary.sceneDigest;
  const resumed = await driveChat(context, 'exp-shell', 'Continue the local edit of the shell with the stored ripple algorithm method.', [
    () => ({ name: 'application_observe', args: {} }),
    () => invoke([script('ripple', rippleId, chain.rippleScript, { inputs: rippleInputs })], { expectedSceneDigest: shellDigest, changeScope: scope }),
    () => ({ name: 'algorithm_method_reuse', args: { action: 'reuse', identity: rippleId, applicability: 'surface_profile', ...chain.rippleSuite(0.02) } }),
    () => invoke([script('ripple', rippleId, chain.rippleScript, { inputs: rippleInputs })], { expectedSceneDigest: 'e'.repeat(64), changeScope: scope }),
    () => invoke([script('ripple', rippleId, chain.rippleScript, { inputs: rippleInputs })], { expectedSceneDigest: shellDigest, changeScope: scope }),
    () => observe(),
    () => invoke([exportGlb]),
    exported => deliver(exported)
  ], { onStep: (call, value) => { if (call.name === 'application_visual_observe' && value.status === 'ok') capture(three, 'after'); } });
  const [restored, unverified, reused, stale, edited, afterShell, exported, deliveredShell] = resumed.results;
  assert.equal(restored.sceneDigest, shellDigest);
  assert.equal(unverified.reason, 'ALGORITHM_METHOD_NOT_REVERIFIED');
  ok(reused, 'passed');
  assert.notEqual(stale.status, 'ok');
  ok(edited);
  const edit = opResult(edited, 'run_isolated_script').result;
  assert.ok(edit.movedVertices > 0);
  ok(exported);
  const shellDelivery = await saveDelivered(three, deliveredShell);
  report.experiments.push({
    id: 'local-shell-edit', capabilities: ['application_invoke', 'application_visual_observe', 'algorithm_evaluate', 'algorithm_method_reuse', 'application_observe', 'chat_asset_import_engine_manifest'],
    workingMethod: 'adaptive field meshing, method-driven scoped local deformation, guarded commit after resume',
    failedHypotheses: [{ reason: rejected.reason, status: rejected.status }, { reason: unverified.reason }, { reason: stale.reason ?? stale.status, status: stale.status }],
    verification: { changeScope: edited.changeScope, independent: rippleMethod.independentVerification.status, reuse: reused.status },
    preserved: { sceneAfterRejection: rejected.sceneDigest === shellDigest, resumedScene: restored.sceneDigest === shellDigest, outsidePreserved: edit.outsidePreserved },
    quality: { shell: opResult(shell, 'run_isolated_script').result, movedVertices: edit.movedVertices, maxDisplacement: edit.maxDisplacement },
    visual: { before: visual(beforeShell), after: visual(afterShell) },
    delivery: shellDelivery, reusableKnowledge: { algorithmId: 'damped_ripple', identity: rippleId },
    runs: [third.metrics, resumed.metrics]
  });
} finally {
  report.artifacts = artifacts.map(file => path.relative(out, file));
  writeFileSync(path.join(out, 'report.json'), JSON.stringify(report, null, 2) + '\n');
  context.execution.cleanup();
}
console.log(JSON.stringify(report.experiments.map(item => ({ id: item.id, quality: item.quality, wallMs: item.runs.reduce((s, r) => s + r.wallMs, 0) })), null, 2));
