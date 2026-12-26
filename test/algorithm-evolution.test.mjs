import test from 'node:test';
import assert from 'node:assert/strict';
import { createAlgorithmContract, verifyAlgorithmContract, assertAlgorithmLineage } from '../src/core/algorithm-contract.mjs';
import { compareAlgorithmCandidates, dominates, paretoFront } from '../src/core/algorithm-comparison.mjs';
import { planAlgorithmComposition, verifyAlgorithmComposition } from '../src/core/algorithm-composition.mjs';
import { createAlgorithmGenomeVault } from '../src/core/algorithm-genome.mjs';
import { verifyPlantMeasurement } from '../src/core/plant-algorithm-benchmark.mjs';
import { evaluateSchedulingReplay, replaySchedule, historicalReplayPlans } from '../src/core/scheduling-replay-benchmark.mjs';
import { runSchedulingAlgorithmExperiment } from '../src/core/algorithm-experiment.mjs';
import { createExecutableCapabilityPackage, verifyExecutableCapabilityPackage } from '../src/core/capability-package.mjs';
import { digestValue, deriveEnvironmentDigest } from '../src/core/capability-identity.mjs';
import { PLANT_FREEZE_CHEAT_SOURCE, PLANT_TOPOLOGY_SOURCE } from '../src/core/algorithm-candidates.mjs';
import { evaluatePlantCandidate } from '../src/core/plant-algorithm-benchmark.mjs';
import { spawnSync } from 'node:child_process';
import { runBlenderPlantFixture } from '../src/adapters/blender/plant-fixture-runner.mjs';

const digest = 'a'.repeat(64);

function contract(extra = {}) {
  return createAlgorithmContract({
    algorithmId: 'plant_topology_select_v1',
    version: '1.0.0',
    sourceDigest: digest,
    inputSchema: { type: 'object', required: ['solver'], properties: { solver: { type: 'string' } } },
    outputSchema: { type: 'object', required: ['solver'], properties: { solver: { type: 'string' } } },
    preconditions: ['solver_selected'],
    postconditions: ['solver_selected'],
    benchmarkDigest: digest,
    holdoutDigest: digest,
    acceptanceDigest: digest,
    verificationStatus: 'passed',
    status: 'verified',
    ...extra
  });
}

test('algorithm contracts cannot grant authority or change frozen acceptance', () => {
  assert.throws(() => createAlgorithmContract({
    algorithmId: 'plant_topology_select_v1', sourceDigest: digest, grantsPermission: true
  }), /ALGORITHM_AUTHORITY_DENIED/);
  const created = contract();
  assert.equal(verifyAlgorithmContract(created, { acceptanceDigest: digest }), true);
  assert.equal(verifyAlgorithmContract({ ...created, acceptanceDigest: 'b'.repeat(64) }, { acceptanceDigest: digest }), false);
  assert.throws(() => assertAlgorithmLineage(contract({
    parentLineage: [{ algorithmId: 'missing_parent', contractDigest: 'c'.repeat(64) }]
  }), [digest]), /ALGORITHM_LINEAGE_BROKEN/);
});

test('pareto comparison keeps non-dominated candidates and does not force a winner', () => {
  const baseline = { algorithmId: 'baseline', eligible: true, metrics: { correctness: 0.2, precision: 0.2, runtimeMs: 10, robustness: 0.2, generalization: 0, cost: 3 } };
  const comparison = compareAlgorithmCandidates({
    baseline,
    candidates: [
      { algorithmId: 'fast', eligible: true, independentVerification: true, metrics: { correctness: 0.2, precision: 0.2, runtimeMs: 4, robustness: 0.2, generalization: 0, cost: 3 } },
      { algorithmId: 'accurate', eligible: true, independentVerification: true, metrics: { correctness: 0.9, precision: 0.9, runtimeMs: 12, robustness: 0.8, generalization: 1, cost: 3 } }
    ]
  });
  assert.equal(comparison.outcome, 'candidate_improved');
  assert.equal(comparison.forcedWinner, false);
  assert.ok(comparison.pareto.includes('accurate'));
  const none = compareAlgorithmCandidates({
    baseline,
    candidates: [{ algorithmId: 'same', eligible: true, independentVerification: true, metrics: baseline.metrics }]
  });
  assert.equal(none.outcome, 'no_improvement');
  assert.equal(none.selectedAlgorithmId, null);
  const front = paretoFront([
    { algorithmId: 'a', eligible: true, metrics: { correctness: 1, runtimeMs: 5 } },
    { algorithmId: 'b', eligible: true, metrics: { correctness: 0.5, runtimeMs: 1 } }
  ]);
  assert.equal(front.length, 2);
});

test('missing required metrics and incomplete verification cannot win comparison', () => {
  const metrics = { correctness: 0.2, precision: 0.2, runtimeMs: 10, robustness: 0.2, generalization: 0, cost: 3 };
  const baseline = { algorithmId: 'baseline', eligible: true, metrics };
  const sparse = { algorithmId: 'sparse', eligible: true, independentVerification: true, metrics: { correctness: 0.95 } };
  assert.equal(dominates(sparse, baseline), false);
  const incomplete = compareAlgorithmCandidates({ baseline, candidates: [sparse] });
  assert.equal(incomplete.outcome, 'no_improvement');
  assert.equal(incomplete.selectedAlgorithmId, null);
  assert.deepEqual(incomplete.improvers, []);
  const unverified = compareAlgorithmCandidates({
    baseline,
    candidates: [{
      algorithmId: 'ghost',
      eligible: true,
      independentVerification: false,
      metrics: { correctness: 1, precision: 1, runtimeMs: 1, robustness: 1, generalization: 1, cost: 0 }
    }]
  });
  assert.equal(unverified.selectedAlgorithmId, null);
  assert.equal(unverified.outcome, 'no_improvement');
  const verifiedSame = compareAlgorithmCandidates({
    baseline,
    candidates: [{ algorithmId: 'same', eligible: true, independentVerification: true, metrics }]
  });
  assert.equal(verifiedSame.outcome, 'no_improvement');
  assert.equal(verifiedSame.selectedAlgorithmId, null);
});

test('composition requires compatible contracts and independent re-verification', () => {
  const first = contract({
    algorithmId: 'support_discover_v1',
    outputSchema: { type: 'object', required: ['solver'], properties: { solver: { type: 'string' } } },
    postconditions: ['solver_selected']
  });
  const second = contract({
    algorithmId: 'plant_topology_select_v1',
    inputSchema: { type: 'object', required: ['solver'], properties: { solver: { type: 'string' } } },
    preconditions: ['solver_selected']
  });
  const plan = planAlgorithmComposition({
    steps: [
      { contract: first, independentlyVerified: true },
      { contract: second, independentlyVerified: true }
    ],
    resourceBudget: { timeoutMs: 30_000 }
  });
  assert.equal(plan.parentVerificationInherited, false);
  const rejected = verifyAlgorithmComposition({
    plan,
    verification: { status: 'passed', independent: true, compositionDigest: plan.compositionDigest, constructorId: 'same', evaluatorId: 'same' }
  });
  assert.equal(rejected.status, 'failed');
  assert.throws(() => planAlgorithmComposition({
    steps: [
      { contract: first, independentlyVerified: true },
      { contract: contract({ preconditions: ['missing_precondition'], inputSchema: { type: 'string' } }), independentlyVerified: true }
    ]
  }), /ALGORITHM_COMPOSITION_/);
});

test('object output does not satisfy required input properties by type alone', () => {
  const producer = contract({
    algorithmId: 'support_discover_v1',
    outputSchema: { type: 'object', properties: { note: { type: 'string' } } },
    postconditions: ['solver_selected']
  });
  const consumer = contract({
    algorithmId: 'plant_topology_select_v1',
    inputSchema: { type: 'object', required: ['solver'], properties: { solver: { type: 'string' } } },
    preconditions: ['solver_selected']
  });
  assert.throws(() => planAlgorithmComposition({
    steps: [
      { contract: producer, independentlyVerified: true },
      { contract: consumer, independentlyVerified: true }
    ]
  }), /ALGORITHM_COMPOSITION_IO_INCOMPATIBLE/);
  const typed = contract({
    algorithmId: 'support_discover_v1',
    outputSchema: { type: 'object', required: ['solver'], properties: { solver: { type: 'number' } } },
    postconditions: ['solver_selected']
  });
  assert.throws(() => planAlgorithmComposition({
    steps: [
      { contract: typed, independentlyVerified: true },
      { contract: consumer, independentlyVerified: true }
    ]
  }), /ALGORITHM_COMPOSITION_IO_INCOMPATIBLE/);
});

test('plant evaluator rejects self-score, frozen cheats and mutated originals', () => {
  const cheat = verifyPlantMeasurement({
    trial: { status: 'measured', applied: false, driftReduced: true, reviewable: true, regressions: [], after: { maxDrift: 0, contactFrames: 8 } },
    beforeDigest: digest,
    afterDigest: digest,
    candidateOutput: { reviewable: true, freezeAnimation: true }
  });
  assert.equal(cheat.reason, 'CANDIDATE_SELF_SCORE_REJECTED');
  const mutated = verifyPlantMeasurement({
    trial: { status: 'measured', applied: false, driftReduced: true, reviewable: true, regressions: [], after: { maxDrift: 0, contactFrames: 8 } },
    beforeDigest: digest,
    afterDigest: 'b'.repeat(64),
    candidateOutput: { solver: 'translate' }
  });
  assert.equal(mutated.reason, 'ORIGINAL_MUTATED');
  const frozen = verifyPlantMeasurement({
    trial: { status: 'measured', applied: false, driftReduced: true, reviewable: false, regressions: ['FROZEN_POSE'], after: { maxDrift: 0, contactFrames: 8 } },
    beforeDigest: digest,
    afterDigest: digest,
    candidateOutput: { solver: 'translate' }
  });
  assert.equal(frozen.reviewable, false);
});

test('scheduling replay stays simulated and rejects false completion', () => {
  const replay = evaluateSchedulingReplay();
  const cheat = replay.candidates.find(item => item.heuristic === 'cheat_complete');
  assert.equal(cheat.eligible, false);
  assert.equal(cheat.metrics.correctness, 0);
  assert.equal(replay.livePerformance, 'not_asserted');
  const plan = historicalReplayPlans()[0];
  const baseline = replaySchedule({ plan, heuristic: 'compiled' });
  const unlock = replaySchedule({ plan, heuristic: 'unlock_first' });
  assert.equal(baseline.missedDependencies, 0);
  assert.equal(unlock.missedDependencies, 0);
  assert.equal(baseline.unfinished, 0);
  assert.equal(unlock.unfinished, 0);
  assert.ok(unlock.unlockLatency < baseline.unlockLatency);
  const experiment = runSchedulingAlgorithmExperiment();
  assert.equal(experiment.productionPromoted, false);
  assert.equal(experiment.livePerformance, 'not_asserted');
});

test('package identity stays stable unless an algorithm contract is bound', () => {
  const files = [{ path: 'plant-select.mjs', content: PLANT_TOPOLOGY_SOURCE }];
  const env = deriveEnvironmentDigest({ isolation: 'bubblewrap' });
  const base = {
    name: 'plant_solver_select',
    files,
    entrypoint: 'plant-select.mjs',
    runtimeType: 'isolated_node',
    environmentDigest: env,
    projectId: 'project-algorithm',
    verificationContractDigest: digest,
    evidenceDigest: digest
  };
  const plain = createExecutableCapabilityPackage(base);
  const bound = createExecutableCapabilityPackage({ ...base, algorithmContractDigest: digest });
  assert.equal(verifyExecutableCapabilityPackage(plain), true);
  assert.notEqual(plain.identity, bound.identity);
  assert.equal(bound.algorithmContractDigest, digest);
  assert.equal(plain.grantsPermission, false);
});

test('genome vault projects admission and revocation without a second store', async () => {
  const records = [];
  const vault = createAlgorithmGenomeVault({
    projectId: 'project-algorithm',
    projectMemoryStore: {
      async list() { return records; },
      async remember(entry) { records.push({ status: 'active', metadata: entry.metadata, projectId: entry.projectId }); }
    }
  });
  await vault.record({
    algorithmId: 'plant_topology_select_v1',
    version: '1.0.0',
    contractDigest: digest,
    sourceDigest: digest,
    status: 'admitted'
  }, { runId: 'run-a', receiptId: 'r1', receiptHash: digest });
  await vault.hydrate();
  assert.equal(vault.discover().selected.algorithmId, 'plant_topology_select_v1');
  await vault.record({
    algorithmId: 'plant_topology_select_v1',
    version: '1.0.0',
    contractDigest: digest,
    sourceDigest: digest,
    status: 'revoked'
  }, { runId: 'run-a', receiptId: 'r2', receiptHash: digest });
  assert.equal(vault.discover().selected, null);
});

test('holdout identities and resource limits fail closed', async () => {
  const leaked = await evaluatePlantCandidate({
    candidateId: 'leak',
    files: [{ path: 'plant-select.mjs', content: PLANT_TOPOLOGY_SOURCE + '\n// holdout-crawler\n' }],
    environmentDigest: digestValue('env'),
    fixtures: [{ id: 'holdout-crawler', holdout: true, topology: {} }],
    runFixture: runBlenderPlantFixture
  });
  assert.equal(leaked.reason, 'HOLDOUT_LEAKAGE');
  const blender = spawnSync('blender', ['--version'], { encoding: 'utf8' });
  if (blender.status !== 0) return;
  const cheat = await evaluatePlantCandidate({
    candidateId: 'plant_freeze_cheat',
    files: [{ path: 'plant-select.mjs', content: PLANT_FREEZE_CHEAT_SOURCE }],
    environmentDigest: deriveEnvironmentDigest({ isolation: 'bubblewrap' }),
    fixtures: [{
      id: 'train-slide',
      holdout: false,
      armature: 'SlideRig',
      groundObject: 'Support',
      contact: { bone: 'root', endpoint: 'head' },
      topology: { bone: 'root', endpoint: 'head', parentBone: null, connected: false },
      operations: [
        { op: 'add_primitive', args: { kind: 'plane', name: 'Support', scale: [4, 4, 1] } },
        { op: 'add_armature', args: { name: 'SlideRig', bones: [{ name: 'root', head: [0, 0, 0], tail: [0, 0, 0.4] }] } },
        { op: 'add_action', args: { armature: 'SlideRig', name: 'SlideTest', keyframes: [
          { bone: 'root', frame: 1, location: [0, 0, 0] },
          { bone: 'root', frame: 8, location: [0.7, 0, 0] }
        ] } }
      ],
      frameStart: 1,
      frameEnd: 8
    }],
    runFixture: runBlenderPlantFixture
  });
  assert.equal(cheat.runs[0].verification.reason, 'CANDIDATE_SELF_SCORE_REJECTED');
});
