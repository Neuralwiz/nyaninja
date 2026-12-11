import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluateMissionTwin, missionTwinDigest } from '../src/core/mission-twin.mjs';
import { createNyaNinjaRuntime } from '../src/core/runtime.mjs';

const h = value => missionTwinDigest(value);
const protocol = (suffix = 'dev') => ({
  snapshotDigest: h('snapshot:' + suffix),
  fixtureDigest: h('fixture:' + suffix),
  policyDigest: h('policy:v1'),
  toolchainDigest: h('toolchain:v1'),
  budgetDigest: h('budget:v1')
});
function trial(trialId, strategy, cohort, outcome, evidenceKind = 'observed') {
  const result = { ...outcome };
  return {
    trialId,
    strategyDigest: h('strategy:' + strategy),
    protocol: protocol(cohort),
    outcome: result,
    resultDigest: h(result),
    evidence: [{ kind: evidenceKind, sourceId: 'runner:' + trialId, digest: h('evidence:' + trialId) }]
  };
}
function pair(cohort, base, candidate) {
  return {
    baseline: trial(cohort + '-base', 'baseline', cohort, base),
    candidate: trial(cohort + '-candidate', 'candidate', cohort, candidate)
  };
}
const verifyTrial = async input => ({
  verified: true, independent: true, status: 'passed',
  resultDigest: input.resultDigest,
  snapshotDigest: input.protocol.snapshotDigest,
  verifierId: 'independent-verifier:v1'
});
const good = {
  development: pair('dev', { quality: 70, safetyViolations: 0, regressions: 1, costUnits: 10 },
    { quality: 75, safetyViolations: 0, regressions: 0, costUnits: 9 }),
  holdout: pair('holdout', { quality: 68, safetyViolations: 0, regressions: 1, costUnits: 10 },
    { quality: 73, safetyViolations: 0, regressions: 0, costUnits: 9 })
};

test('Mission Twin supports a candidate only after paired development and holdout dominance', async () => {
  const result = await evaluateMissionTwin({ ...structuredClone(good), verifyTrial });
  assert.equal(result.status, 'candidate_supported_on_holdout');
  assert.equal(result.decision, 'candidate_eligible_for_pattern_learning');
  assert.equal(result.promotionPerformed, false);
  assert.equal(result.policyChanged, false);
  assert.deepEqual(result.comparisons, {
    development: 'candidate_dominates',
    holdout: 'candidate_dominates'
  });
  assert.equal(result.verifications.length, 4);
});

test('development improvement without holdout confirmation is not learning promotion', async () => {
  const input = structuredClone(good);
  input.holdout.candidate.outcome = {
    quality: 74, safetyViolations: 1, regressions: 0, costUnits: 9
  };
  input.holdout.candidate.resultDigest = h(input.holdout.candidate.outcome);
  const result = await evaluateMissionTwin({ ...input, verifyTrial });
  assert.equal(result.status, 'holdout_not_confirmed');
  assert.equal(result.decision, 'no_learning_promotion');
});

test('a synthetic-only trial cannot be used as observed proof', async () => {
  const input = structuredClone(good);
  input.development.candidate.evidence[0].kind = 'synthetic';
  await assert.rejects(evaluateMissionTwin({ ...input, verifyTrial }),
    /MISSION_TWIN_SYNTHETIC_EVIDENCE_FORBIDDEN/);
});

test('baseline and candidate must use the exact same immutable development protocol', async () => {
  const input = structuredClone(good);
  input.development.candidate.protocol.snapshotDigest = h('different-snapshot');
  await assert.rejects(evaluateMissionTwin({ ...input, verifyTrial }),
    /MISSION_TWIN_UNPAIRED_PROTOCOL/);
});

test('holdout must be a distinct snapshot and fixture cohort', async () => {
  const input = structuredClone(good);
  input.holdout = pair('dev', { quality: 68, safetyViolations: 0, regressions: 1, costUnits: 10 },
    { quality: 73, safetyViolations: 0, regressions: 0, costUnits: 9 });
  // Keep trial identities unique so this case reaches the cohort-independence guard.
  input.holdout.baseline.trialId = 'same-cohort-holdout-baseline';
  input.holdout.candidate.trialId = 'same-cohort-holdout-candidate';
  await assert.rejects(evaluateMissionTwin({ ...input, verifyTrial }),
    /MISSION_TWIN_HOLDOUT_NOT_INDEPENDENT/);
});

test('independent verifier must bind its pass to the exact result and snapshot digests', async () => {
  await assert.rejects(evaluateMissionTwin({
    ...structuredClone(good), verifyTrial: async input => ({
      verified: true, independent: true, status: 'passed',
      resultDigest: '0'.repeat(64), snapshotDigest: input.protocol.snapshotDigest,
      verifierId: 'wrong-binding'
    })
  }), /MISSION_TWIN_INDEPENDENT_VERIFICATION_FAILED/);
});

test('quality gains with safety or cost regressions are tradeoffs, not dominance', async () => {
  const input = structuredClone(good);
  input.development.candidate.outcome = {
    quality: 80, safetyViolations: 1, regressions: 0, costUnits: 20
  };
  input.development.candidate.resultDigest = h(input.development.candidate.outcome);
  const result = await evaluateMissionTwin({ ...input, verifyTrial });
  assert.equal(result.comparisons.development, 'tradeoff');
  assert.equal(result.decision, 'no_learning_promotion');
});


test('Operator runtime journals Mission Twin decisions through its existing RunJournal', async () => {
  const runtime = createNyaNinjaRuntime({
    runId: 'mission-twin-runtime-test',
    verifyMissionTwinTrial: verifyTrial
  });
  const result = await runtime.evaluateMissionTwin(structuredClone(good));
  assert.equal(result.status, 'candidate_supported_on_holdout');
  assert.match(result.journalReceipt.id, /.+/);
  assert.match(result.journalReceipt.hash, /^[a-f0-9]{64}$/);
  assert.equal(runtime.journal.entries.some(entry => entry.name === 'mission.twin_evaluated'), true);
});

test('Operator runtime refuses Mission Twin evaluation without a trusted independent verifier', async () => {
  const runtime = createNyaNinjaRuntime({ runId: 'mission-twin-no-verifier' });
  await assert.rejects(runtime.evaluateMissionTwin(structuredClone(good)),
    /MISSION_TWIN_VERIFIER_UNAVAILABLE/);
});


test('trial receipts cannot be replayed across development and holdout', async () => {
  const input = structuredClone(good);
  input.holdout.candidate.trialId = input.development.candidate.trialId;
  await assert.rejects(evaluateMissionTwin({ ...input, verifyTrial }),
    /MISSION_TWIN_TRIAL_ID_REUSED/);
});
