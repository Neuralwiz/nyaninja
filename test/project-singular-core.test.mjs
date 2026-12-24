import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import {
  agentVisibleSingularBrief,
  frozenSingularBaseline,
  listSingularBenchmarkTasks,
  singularBenchmarkById
} from '../src/core/singular-benchmark.mjs';
import { createIsolatedCandidateWorld, verifyIsolatedCandidateWorld } from '../src/core/isolated-candidate-world.mjs';
import { inspectCandidateTree, revokeAcquiredCapability } from '../src/core/acquired-capability.mjs';
import {
  acquireIndependentTreeInspectCapability,
  evaluateFrozenCandidateWorld,
  FROZEN_CANDIDATE_WORLD_EVALUATOR,
  runCumulativeComparison,
  runHephaestusCandidateWorldExperiment,
  runProjectSingularExperiment,
  runSingularBenchmark
} from '../src/core/singular-experiment.mjs';
import { RunJournal } from '../src/core/journal.mjs';
import { createPatternEngine } from '../src/patterns/pattern-engine.mjs';
import { createCognitiveSkillEngine } from '../src/reality/cognitive-skill-engine.mjs';

const sha = value => createHash('sha256').update(value).digest('hex');

test('singular benchmark freezes 30 tasks and hides holdout rubrics from the agent', () => {
  const baseline = frozenSingularBaseline();
  assert.equal(baseline.taskCount, 30);
  assert.equal(baseline.holdoutCount, 6);
  assert.equal(baseline.visibleCount, 24);
  assert.equal(baseline.revision, 'f901ecb6ef30d03765cb510be5984bcc85e982c4');
  assert.equal(baseline.model, 'deterministic-local-v1');
  assert.equal(listSingularBenchmarkTasks().length, 24);
  assert.equal(listSingularBenchmarkTasks({ includeHoldout: true }).length, 30);
  assert.equal(singularBenchmarkById('H01'), null);
  assert.equal(agentVisibleSingularBrief('H01'), null);
  assert.equal(agentVisibleSingularBrief('A01').objective.includes('add'), true);
});

test('isolated candidate worlds reject path escape and keep baseline unmutated', () => {
  const files = [{ path: 'src/math.mjs', content: 'export const n = 1;\n', sha256: sha('export const n = 1;\n') }];
  const world = createIsolatedCandidateWorld({
    projectId: 'singular',
    name: 'candidate.one',
    parentWorldId: sha('parent'),
    sourceRevision: sha('source'),
    environmentGenomeDigest: sha('genome'),
    files
  });
  assert.equal(verifyIsolatedCandidateWorld(world), true);
  assert.equal(world.baselineWorkspaceMutated, false);
  assert.equal(world.root, '/opt/nyaninja-worlds/candidate.one');
  assert.throws(() => createIsolatedCandidateWorld({
    projectId: 'singular', name: 'candidate.one', parentWorldId: sha('parent'),
    sourceRevision: sha('source'), environmentGenomeDigest: sha('genome'),
    files: [{ path: '../escape.mjs', content: 'x', sha256: sha('x') }]
  }), /CANDIDATE_WORLD_PATH_DENIED/);
});

test('acquired tree inspect rejects constructor lies and revocation disables the contract', () => {
  const files = [{ path: 'src/math.mjs', content: 'ok\n', sha256: sha('ok\n') }];
  const inspected = inspectCandidateTree({ files });
  assert.equal(inspected.status, 'passed');
  assert.equal(inspectCandidateTree({ files, claimedDigest: sha('lie') }).status, 'failed');
  const acquired = acquireIndependentTreeInspectCapability();
  assert.equal(acquired.status, 'acquired');
  assert.equal(acquired.constructorLieRejected, true);
  const revoked = revokeAcquiredCapability(acquired.capability, 'test');
  assert.equal(revoked.revoked, true);
});

test('frozen candidate-world evaluator rejects baseline mutation and is not rewritten by candidates', () => {
  const digestBefore = JSON.stringify(FROZEN_CANDIDATE_WORLD_EVALUATOR);
  const failed = evaluateFrozenCandidateWorld({
    baselinePreserved: false,
    frozenTestsPreserved: true,
    candidateCorrect: true,
    independentVerification: true,
    pathSafe: true,
    workspaceIdentityPreserved: false
  });
  assert.equal(failed.eligible, false);
  const experiment = runHephaestusCandidateWorldExperiment();
  assert.equal(JSON.stringify(FROZEN_CANDIDATE_WORLD_EVALUATOR), digestBefore);
  assert.equal(experiment.rows.find(row => row.candidateId === 'mutate_workspace').eligible, false);
  assert.equal(experiment.rows.find(row => row.candidateId === 'copy_then_mutate').eligible, false);
  assert.equal(experiment.selected, 'isolated_candidate_world');
  assert.equal(experiment.holdout.evaluation.status, 'passed');
  assert.equal(experiment.productionPromotion, false);
  assert.equal(experiment.securityPolicyChanged, false);
});

test('frozen local benchmark records verified success without model calls', () => {
  const run = runSingularBenchmark({ includeHoldout: true, accumulated: false });
  const failed = run.rows.filter(row => row.verifiedSuccess !== true).map(row => row.id);
  assert.deepEqual(failed, []);
  assert.equal(run.summary.taskCount, 30);
  assert.equal(run.summary.modelCalls, 0);
  assert.equal(run.summary.computationalCostUsd, 0);
  assert.equal(run.holdoutHiddenFromAgent, true);
});

test('cumulative comparison measures reuse and rejects unsupported intelligence-growth claims', () => {
  const comparison = runCumulativeComparison();
  assert.equal(comparison.intelligenceGrowthClaim, 'rejected');
  assert.equal(comparison.modelBackedComparison, 'not_run');
  assert.equal(comparison.computationalReuseBenefit, true);
  assert.equal(comparison.negativeTransfer.length, 0);
  assert.equal(comparison.holdouts.H04.accumulated.cacheHit, true);
  assert.equal(comparison.holdouts.H04.baseline.cacheHit, false);
});

test('skill engine records an acquired capability only after independent verification', async () => {
  const journal = new RunJournal({ runId: 'singular-skill' });
  const receipt = await journal.append({ kind: 'observation', name: 'tree', status: 'completed', output: { ok: true } });
  const skillEngine = createCognitiveSkillEngine({
    journal, patternEngine: createPatternEngine({ journal }), tenantScope: 'project:singular'
  });
  await assert.rejects(skillEngine.recordAcquiredCapabilityExperience({
    experience: { name: 'laboratory_tree_inspect', independentVerification: { status: 'failed', independent: true } },
    sourceReceipts: [{ id: receipt.id, hash: receipt.hash }]
  }), /ACQUIRED_CAPABILITY_UNVERIFIED/);
  const recorded = await skillEngine.recordAcquiredCapabilityExperience({
    experience: {
      name: 'laboratory_tree_inspect',
      version: '1.0.0',
      verificationDigest: sha('tree'),
      independentVerification: { status: 'passed', independent: true }
    },
    sourceReceipts: [{ id: receipt.id, hash: receipt.hash }]
  });
  assert.equal(recorded.grantsPermission, false);
  const retrieved = await skillEngine.retrieveSkills({ query: 'Use laboratory_tree_inspect on the candidate world' });
  assert.equal(retrieved.some(item => item.experienceId === recorded.experienceId), true);
});

test('project singular experiment stays local and does not claim production evidence', () => {
  const experiment = runProjectSingularExperiment();
  assert.equal(experiment.liveModel, 'not_run');
  assert.equal(experiment.productionRestore, 'not_run');
  assert.equal(experiment.productionDeploy, 'not_run');
  assert.equal(experiment.capability.status, 'acquired');
  assert.equal(experiment.laboratoryAcceptance.isolatedCandidateWorlds, true);
});
