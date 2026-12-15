import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { evaluatePairedCapabilityRuns, verifyPairedCapabilityEvaluation } from '../src/core/capability-paired-evaluation.mjs';

const hash = value => createHash('sha256').update(value).digest('hex');
const taskSetDigest = tasks => hash(JSON.stringify(tasks.map(task => ({
  id: task.id, caseDigest: hash(JSON.stringify(task.args))
})).sort((a, b) => a.id.localeCompare(b.id))));
function makeRun(arm, partition, digest, tasks, successIds) {
  return {
    arm, partition, environmentDigest: digest, taskSetDigest: taskSetDigest(tasks),
    outcomes: tasks.map(task => ({
      taskId: task.id, caseDigest: hash(JSON.stringify(task.args)),
      ok: successIds.has(task.id), evidenceDigest: hash(arm + ':' + partition + ':' + task.id),
      costUnits: null, latencyMs: null, regressions: successIds.has(task.id) ? 0 : 1
    }))
  };
}
test('paired evaluator compares exact same development and holdout tasks', () => {
  const baselineDigest = hash('baseline'), candidateDigest = hash('candidate');
  const development = [{ id: 'd1', args: [1] }, { id: 'd2', args: [2] }];
  const holdout = [{ id: 'h1', args: [10] }, { id: 'h2', args: [20] }];
  const runs = [
    makeRun('baseline', 'development', baselineDigest, development, new Set(['d1'])),
    makeRun('candidate', 'development', candidateDigest, development, new Set(['d1', 'd2'])),
    makeRun('baseline', 'holdout', baselineDigest, holdout, new Set(['h1'])),
    makeRun('candidate', 'holdout', candidateDigest, holdout, new Set(['h1', 'h2']))
  ];
  const result = evaluatePairedCapabilityRuns({
    experimentId: 'paired-test', baselineDigest, candidateDigest,
    evaluatorDigest: hash('evaluator'), holdoutCommitment: taskSetDigest(holdout), runs
  });
  assert.equal(result.verdict, 'capability_gain_supported');
  assert.equal(result.comparisons.holdout.pairedSuccessDelta, 1);
  assert.equal(result.comparisons.holdout.candidateMeanLatencyMs, null);
  assert.equal(result.evidence.sameTaskIdentityPerArm, true);
  assert.equal(result.evidence.hashesProveIntegrityNotAuthenticity, true);
  assert.equal(result.authority.candidateAccepted, false);
  assert.equal(verifyPairedCapabilityEvaluation(result), true);
});
test('paired evaluator rejects a different task set between baseline and candidate', () => {
  const baselineDigest = hash('baseline'), candidateDigest = hash('candidate');
  const development = [{ id: 'd1', args: [1] }];
  const holdout = [{ id: 'h1', args: [10] }];
  const altered = [{ id: 'h1', args: [11] }];
  const runs = [
    makeRun('baseline', 'development', baselineDigest, development, new Set()),
    makeRun('candidate', 'development', candidateDigest, development, new Set()),
    makeRun('baseline', 'holdout', baselineDigest, holdout, new Set()),
    makeRun('candidate', 'holdout', candidateDigest, altered, new Set())
  ];
  assert.throws(() => evaluatePairedCapabilityRuns({
    experimentId: 'paired-mismatch', baselineDigest, candidateDigest,
    evaluatorDigest: hash('evaluator'), holdoutCommitment: taskSetDigest(holdout), runs
  }), /CAPABILITY_PAIRED_TASK_SET_MISMATCH|CAPABILITY_HOLDOUT_COMMITMENT_MISMATCH/);
});
test('paired evaluator rejects missing arms and duplicate task identities', () => {
  const baselineDigest = hash('baseline'), candidateDigest = hash('candidate');
  const tasks = [{ id: 'd1', args: [1] }];
  const holdout = [{ id: 'h1', args: [2] }];
  const runs = [
    makeRun('baseline', 'development', baselineDigest, tasks, new Set()),
    makeRun('candidate', 'development', candidateDigest, tasks, new Set()),
    makeRun('baseline', 'holdout', baselineDigest, holdout, new Set())
  ];
  assert.throws(() => evaluatePairedCapabilityRuns({
    experimentId: 'paired-missing', baselineDigest, candidateDigest,
    evaluatorDigest: hash('evaluator'), holdoutCommitment: taskSetDigest(holdout), runs
  }), /CAPABILITY_PAIRED_EXPERIMENT_INVALID/);
  const duplicate = makeRun('candidate', 'holdout', candidateDigest, holdout, new Set());
  duplicate.outcomes.push({ ...duplicate.outcomes[0] });
  assert.throws(() => evaluatePairedCapabilityRuns({
    experimentId: 'paired-duplicate', baselineDigest, candidateDigest,
    evaluatorDigest: hash('evaluator'), holdoutCommitment: taskSetDigest(holdout),
    runs: [...runs, duplicate]
  }), /CAPABILITY_PAIRED_TASK_DUPLICATE/);
});
