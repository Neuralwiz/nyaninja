import test from 'node:test';
import assert from 'node:assert/strict';
import {
  EXPERIMENT_STOP_POLICY,
  decideExperimentStop,
  assertExperimentMayContinue,
  appendExperimentStopDecision
} from '../src/core/experiment-stop-policy.mjs';
import { RunJournal, memoryJournalStore } from '../src/core/journal.mjs';

const scopeDigest = 'a'.repeat(64);
const subjectDigest = 'b'.repeat(64);
const receipt = (role, overrides = {}) => ({
  role, status: 'passed', claimId: 'tenant-isolation-broken',
  scopeDigest, subjectDigest, evidenceDigest: 'c'.repeat(64),
  runId: role + '-run', producerId: role + '-producer',
  trustDomain: role + '-domain', ...overrides
});
const input = overrides => ({
  schema: EXPERIMENT_STOP_POLICY, missionId: 'mission-1',
  experimentId: 'experiment-1', scopeDigest, subjectDigest,
  boundaryViolation: false, emergency: false, ...overrides
});
const proven = () => decideExperimentStop(input({
  proof: {
    claimId: 'tenant-isolation-broken',
    reproduction: receipt('reproduction'),
    independentVerification: receipt('independent_verification', {
      evidenceDigest: 'd'.repeat(64), runId: 'verifier-run',
      producerId: 'verifier-producer', trustDomain: 'verifier-domain'
    })
  }
}));

test('stops only after matching, independently reproduced proof', () => {
  const decision = proven();
  assert.equal(decision.stop, true);
  assert.equal(decision.reason, 'proof_stop');
  assert.equal(decision.evidenceDigests.length, 2);
  assert.throws(() => assertExperimentMayContinue(decision), /EXPERIMENT_ALREADY_STOPPED/);
});

test('does not proof-stop on missing, mismatched or non-independent evidence', () => {
  const cases = [
    {},
    { proof: { claimId: 'tenant-isolation-broken', reproduction: receipt('reproduction') } },
    { proof: {
      claimId: 'tenant-isolation-broken',
      reproduction: receipt('reproduction'),
      independentVerification: receipt('independent_verification', {
        runId: 'reproduction-run', producerId: 'different', trustDomain: 'other'
      })
    } },
    { proof: {
      claimId: 'tenant-isolation-broken',
      reproduction: receipt('reproduction'),
      independentVerification: receipt('independent_verification', { scopeDigest: 'e'.repeat(64) })
    } }
  ];
  for (const extra of cases) {
    const decision = decideExperimentStop(input(extra));
    assert.equal(decision.stop, false);
    assert.equal(decision.reason, 'proof_not_established');
    assert.equal(assertExperimentMayContinue(decision), true);
  }
});

test('boundary and emergency signals stop immediately without waiting for proof', () => {
  const boundary = decideExperimentStop(input({ boundaryViolation: true }));
  assert.equal(boundary.reason, 'boundary_stop');
  assert.equal(boundary.stop, true);
  const emergency = decideExperimentStop(input({ emergency: true }));
  assert.equal(emergency.reason, 'emergency_stop');
  assert.equal(emergency.stop, true);
});

test('tampered or absent stop decisions fail closed', () => {
  assert.throws(() => assertExperimentMayContinue(null), /EXPERIMENT_STOP_DECISION_REQUIRED/);
  const decision = decideExperimentStop(input({}));
  assert.throws(() => assertExperimentMayContinue({ ...decision, action: 'continue_anyway' }),
    /EXPERIMENT_STOP_DECISION_INVALID/);
});

test('records a non-stop decision in the existing fenced run journal', async () => {
  const journal = new RunJournal({
    runId: 'run-1', missionId: 'mission-1', store: memoryJournalStore()
  });
  const decision = decideExperimentStop(input({}));
  const receiptEntry = await appendExperimentStopDecision(journal, decision, {
    runId: 'run-1', missionId: 'mission-1', experimentId: 'experiment-1'
  });
  assert.equal(receiptEntry.name, 'experiment.stop_decision');
  assert.equal(receiptEntry.status, 'not_run');
  assert.equal(await journal.verify(), true);
  assert.equal(journal.entries.length, 1);
});

test('journal bridge rejects identity mismatches', async () => {
  const journal = new RunJournal({ runId: 'run-1', store: memoryJournalStore() });
  const decision = decideExperimentStop(input({}));
  await assert.rejects(() => appendExperimentStopDecision(journal, decision, {
    runId: 'other-run', missionId: 'mission-1', experimentId: 'experiment-1'
  }), /EXPERIMENT_STOP_JOURNAL_FENCE_MISMATCH/);
});

test('persists a terminal proof-stop decision without allowing continuation', async () => {
  const journal = new RunJournal({
    runId: 'reproduction-run', missionId: 'mission-1', store: memoryJournalStore()
  });
  const decision = proven();
  const entry = await appendExperimentStopDecision(journal, decision, {
    runId: 'reproduction-run', missionId: 'mission-1', experimentId: 'experiment-1'
  });
  assert.equal(entry.name, 'experiment.stop_decision');
  assert.equal(entry.status, 'failed');
  assert.equal(entry.output.decision.reason, 'proof_stop');
  assert.equal(await journal.verify(), true);
  assert.throws(() => assertExperimentMayContinue(entry.output.decision), /EXPERIMENT_ALREADY_STOPPED/);
});
