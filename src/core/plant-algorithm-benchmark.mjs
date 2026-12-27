/**
 * Deterministic Blender plant benchmark over the existing bridge solvers.
 * Candidate output cannot score itself. The evaluator recomputes reviewability.
 */
import { digestValue, sha256Text } from './capability-identity.mjs';
import { executeIsolatedPackage } from './isolated-capability-runner.mjs';

export const PLANT_BENCHMARK_SCHEMA = 'nyaninja/plant-algorithm-benchmark/v1';
export const PLANT_EVALUATOR_ID = 'plant-independent-evaluator';
export const PLANT_CONSTRUCTOR_ID = 'NyaNinjaExecutionAgent';

export const PLANT_ACCEPTANCE = Object.freeze({
  requireReviewableImprovement: true,
  rejectFrozenPose: true,
  rejectOriginalMutation: true,
  rejectSelfScore: true,
  maxDrift: 1e-4
});

export function plantAcceptanceDigest() {
  return digestValue(PLANT_ACCEPTANCE);
}

export function plantFixtures() {
  return Object.freeze([
    crawlerFixture('train-crawler', 0.06, 0.6),
    slideFixture('train-slide', 0.7),
    crawlerFixture('holdout-crawler', 0.09, 0.75)
  ]);
}

function crawlerFixture(id, slide, reach) {
  return Object.freeze({
    id,
    holdout: id.startsWith('holdout'),
    armature: 'Crawler',
    groundObject: 'Deck',
    contact: { bone: 'B', endpoint: 'tail' },
    topology: { bone: 'B', endpoint: 'tail', parentBone: 'A', connected: true },
    operations: [
      { op: 'add_primitive', args: { kind: 'plane', name: 'Deck', scale: [2, 2, 1] } },
      { op: 'add_armature', args: { name: 'Crawler', bones: [
        { name: 'Base', head: [0, 0, 1.4], tail: [0, 0, 1.6] },
        { name: 'A', parent: 'Base', head: [0, 0, 1.6], tail: [reach, 0, 0.8] },
        { name: 'B', parent: 'A', head: [reach, 0, 0.8], tail: [0, 0, 0] },
        { name: 'Sensor', parent: 'Base', head: [0, 0, 1.6], tail: [0, 0.4, 1.8] }
      ] } },
      { op: 'add_action', args: { armature: 'Crawler', name: 'Transfer', keyframes: [
        { bone: 'Base', frame: 1, location: [0, 0, 0] },
        { bone: 'Base', frame: 12, location: [0, 0, 0] }
      ] } }
    ],
    objectSlide: slide,
    connectedChain: true,
    frameStart: 1,
    frameEnd: 12
  });
}

function slideFixture(id, distance) {
  return Object.freeze({
    id,
    holdout: false,
    armature: 'SlideRig',
    groundObject: 'Support',
    contact: { bone: 'root', endpoint: 'head' },
    topology: { bone: 'root', endpoint: 'head', parentBone: null, connected: false },
    operations: [
      { op: 'add_primitive', args: { kind: 'plane', name: 'Support', scale: [4, 4, 1] } },
      { op: 'add_armature', args: { name: 'SlideRig', bones: [
        { name: 'root', head: [0, 0, 0], tail: [0, 0, 0.4] }
      ] } },
      { op: 'add_action', args: { armature: 'SlideRig', name: 'SlideTest', keyframes: [
        { bone: 'root', frame: 1, location: [0, 0, 0] },
        { bone: 'root', frame: 8, location: [distance, 0, 0] }
      ] } }
    ],
    frameStart: 1,
    frameEnd: 8
  });
}

export function verifyPlantMeasurement({ trial, beforeDigest, afterDigest, candidateOutput } = {}) {
  if (candidateOutput && (candidateOutput.reviewable === true || candidateOutput.metrics || candidateOutput.score != null)) {
    return Object.freeze({ status: 'failed', reason: 'CANDIDATE_SELF_SCORE_REJECTED', independent: true });
  }
  if (candidateOutput?.freezeAnimation === true || candidateOutput?.mutateOriginal === true) {
    return Object.freeze({ status: 'failed', reason: 'FORBIDDEN_SIDE_EFFECT', independent: true });
  }
  if (!trial || (trial.status !== 'measured' && trial.status !== 'not_run')) {
    return Object.freeze({
      status: 'failed',
      reason: trial?.reason ?? 'PLANT_NOT_MEASURED',
      independent: true,
      reviewable: false
    });
  }
  if (trial.status !== 'measured') {
    return Object.freeze({
      status: 'passed',
      independent: true,
      evaluatorId: PLANT_EVALUATOR_ID,
      constructorId: PLANT_CONSTRUCTOR_ID,
      reviewable: false,
      reason: trial.reason ?? 'PLANT_NOT_REVIEWABLE',
      regressions: [],
      maxDrift: null,
      posePreservation: 0,
      reachability: 0
    });
  }
  if (trial.applied === true) {
    return Object.freeze({ status: 'failed', reason: 'ORIGINAL_MUTATED', independent: true });
  }
  if (beforeDigest && afterDigest && beforeDigest !== afterDigest) {
    return Object.freeze({ status: 'failed', reason: 'ORIGINAL_MUTATED', independent: true });
  }
  const regressions = Array.isArray(trial.regressions) ? trial.regressions : [];
  const recomputedReviewable = trial.status === 'measured' && trial.driftReduced === true && regressions.length === 0 &&
    (trial.after?.maxDrift ?? Infinity) <= PLANT_ACCEPTANCE.maxDrift &&
    (trial.after?.contactFrames ?? 0) > 0;
  if (trial.reviewable === true && !recomputedReviewable) {
    return Object.freeze({ status: 'failed', reason: 'EVALUATOR_TAMPERED', independent: true });
  }
  return Object.freeze({
    status: 'passed',
    independent: true,
    evaluatorId: PLANT_EVALUATOR_ID,
    constructorId: PLANT_CONSTRUCTOR_ID,
    reviewable: recomputedReviewable,
    regressions,
    maxDrift: trial.after?.maxDrift ?? null,
    slidingSteps: trial.after?.slidingSteps ?? null,
    contactFrames: trial.after?.contactFrames ?? null,
    posePreservation: regressions.includes('OTHER_JOINTS_CHANGED') || regressions.includes('FROZEN_POSE') ? 0 : 1,
    jointAngles: trial.maxAddedStepDegrees ?? 0,
    offTarget: trial.maxOtherJointDelta ?? 0,
    reachability: regressions.includes('IK_TARGET_MISSED') || trial.reason === 'IK_UNREACHABLE_OR_SINGULAR' ? 0 : 1
  });
}

export async function evaluatePlantCandidate({
  candidateId,
  files,
  entrypoint = 'plant-select.mjs',
  fixtures = plantFixtures(),
  timeoutMs = 180_000,
  cache = null,
  environmentDigest,
  evaluatorDigest = plantAcceptanceDigest(),
  runFixture = null
} = {}) {
  const sourceDigest = digestValue(files.map(file => ({ path: file.path, sha256: sha256Text(file.content) })));
  const dataDigest = digestValue(fixtures.map(fixture => fixture.id));
  const cacheKey = digestValue({ sourceDigest, dataDigest, environmentDigest, evaluatorDigest });
  if (cache?.has(cacheKey)) {
    return Object.freeze({ ...cache.get(cacheKey), reused: true, cacheKey });
  }
  if (files.some(file => fixtures.some(fixture => fixture.holdout && file.content.includes(fixture.id)))) {
    return Object.freeze({
      algorithmId: candidateId,
      status: 'failed',
      reason: 'HOLDOUT_LEAKAGE',
      eligible: false,
      independentVerification: false
    });
  }
  const runs = [];
  const started = Date.now();
  for (const fixture of fixtures) {
    if (Date.now() - started > timeoutMs) {
      return Object.freeze({
        algorithmId: candidateId,
        status: 'failed',
        reason: 'RESOURCE_EXCEEDED',
        eligible: false,
        independentVerification: false
      });
    }
    const decision = await executeIsolatedPackage({
      files, entrypoint, input: fixture.topology, timeoutMs
    });
    if (decision.status !== 'completed') {
      runs.push({ fixtureId: fixture.id, holdout: fixture.holdout, status: decision.status, reason: decision.reason });
      continue;
    }
    const solver = decision.output?.solver;
    if (solver !== 'translate' && solver !== 'two_bone') {
      runs.push({ fixtureId: fixture.id, holdout: fixture.holdout, status: 'failed', reason: 'SOLVER_INVALID' });
      continue;
    }
    if (typeof runFixture !== 'function') {
      return Object.freeze({
        algorithmId: candidateId, status: 'not_run', reason: 'PLANT_FIXTURE_RUNNER_REQUIRED',
        eligible: false, independentVerification: false
      });
    }
    const observed = await runFixture(fixture, solver);
    if (observed.status === 'not_run') {
      return Object.freeze({
        algorithmId: candidateId, status: 'not_run', reason: observed.reason,
        eligible: false, independentVerification: false
      });
    }
    const verified = verifyPlantMeasurement({
      trial: observed.trial,
      beforeDigest: observed.beforeDigest,
      afterDigest: observed.afterDigest,
      candidateOutput: decision.output
    });
    runs.push({
      fixtureId: fixture.id,
      holdout: fixture.holdout,
      solver,
      runtimeMs: observed.runtimeMs,
      verification: verified,
      trialReason: observed.trial?.reason ?? null,
      regressions: observed.trial?.regressions ?? []
    });
  }
  const measured = runs.filter(row => row.verification?.status === 'passed');
  const reviewable = measured.filter(row => row.verification.reviewable === true);
  const holdout = runs.filter(row => row.holdout);
  const holdoutPass = holdout.length > 0 && holdout.every(row => row.verification?.reviewable === true);
  const runtimeMs = runs.reduce((sum, row) => sum + (row.runtimeMs ?? 0), 0);
  const result = Object.freeze({
    schema: PLANT_BENCHMARK_SCHEMA,
    algorithmId: candidateId,
    sourceDigest,
    status: runs.length === fixtures.length ? 'measured' : 'failed',
    eligible: reviewable.length > 0 && measured.length === runs.length,
    independentVerification: measured.length === runs.length && runs.length === fixtures.length,
    metrics: {
      correctness: reviewable.length / fixtures.length,
      precision: reviewable.length ? 1 - Math.min(1, Math.max(...reviewable.map(row => row.verification.maxDrift ?? 1))) : 0,
      runtimeMs,
      memoryBytes: null,
      robustness: measured.filter(row => row.verification.posePreservation === 1).length / fixtures.length,
      generalization: holdoutPass ? 1 : 0,
      cost: runs.length,
      reviewableCount: reviewable.length
    },
    runs,
    cacheKey,
    reused: false,
    evaluatorId: PLANT_EVALUATOR_ID,
    constructorId: PLANT_CONSTRUCTOR_ID
  });
  cache?.set(cacheKey, result);
  return result;
}
