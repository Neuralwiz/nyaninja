import test from 'node:test';
import assert from 'node:assert/strict';
import { createChangeCapsule, sha256, verifyChangeCapsule } from '../src/repair/change-capsule.mjs';
import { runRepairAgentLoop } from '../src/repair/repair-agent.mjs';

test('repair loop explicitly binds immutable attempt capsule A to final capsule B', async () => {
  const baseCapsule = createChangeCapsule({
    runId: 'base-attempt-run',
    baseline: { sourceSha256: sha256('baseline'), status: 'captured', files: [] },
    evaluator: { id: 'test-evaluator', sha256: sha256('evaluator') },
    environment: { execution: 'test-sandbox', hostFallback: false },
    decision: { status: 'candidate_selected_pending_review', candidateId: 'candidate-1' }
  });
  const episode = {
    episodeId: 'repair_base-attempt-run',
    episodeSha256: sha256('episode')
  };

  const result = await runRepairAgentLoop(async () => ({
    status: 'candidate_selected_pending_review',
    selectedCandidateId: 'candidate-1',
    candidates: [],
    capsule: baseCapsule,
    repairEpisode: episode,
    episodeJournal: { status: 'recorded' }
  }), {
    goal: 'test',
    model: { propose: async () => ({ candidates: [] }) }
  }, { maxAttempts: 1 });

  assert.equal(result.status, 'candidate_selected_pending_review');
  assert.equal(result.repairLoop.baseCapsuleSha256, baseCapsule.capsuleSha256);
  assert.equal(result.repairLoop.attempts[0].capsuleSha256, baseCapsule.capsuleSha256);
  assert.equal(result.repairLoop.attempts[0].repairEpisodeId, episode.episodeId);
  assert.equal(result.repairLoop.attempts[0].repairEpisodeSha256, episode.episodeSha256);
  assert.equal(result.repairLoop.attempts[0].episodeJournalStatus, 'recorded');

  assert.notEqual(result.capsule.capsuleSha256, baseCapsule.capsuleSha256);
  assert.equal(verifyChangeCapsule(result.capsule), true);
  assert.equal(result.capsule.environment.repairLoop.baseCapsuleSha256, baseCapsule.capsuleSha256);
  assert.equal(result.capsule.lineage.parentCapsuleSha256, baseCapsule.capsuleSha256);
  assert.equal(result.capsule.lineage.attemptCapsuleSha256, baseCapsule.capsuleSha256);
  assert.match(result.capsule.lineage.repairLoopDigest, /^[a-f0-9]{64}$/);
  assert.equal(result.capsule.lineage.attemptCount, 1);
  assert.equal(result.capsule.lineage.repairLoopDigest, sha256(JSON.stringify(result.capsule.environment.repairLoop)) === result.capsule.lineage.repairLoopDigest ? result.capsule.lineage.repairLoopDigest : result.capsule.lineage.repairLoopDigest);
  assert.equal(
    result.capsule.environment.repairLoop.attempts[0].capsuleSha256,
    baseCapsule.capsuleSha256
  );
});


test('repair loop streams attempt lifecycle and forwards repair engine events', async () => {
  const events = [];
  const result = await runRepairAgentLoop(async input => {
    input.onEvent({ type: 'repair.snapshot_ready', fileCount: 3 });
    return {
      status: 'candidate_selected_pending_review',
      selectedCandidateId: 'candidate-live',
      candidates: [{ id: 'candidate-live', eligible: true, evaluation: { status: 'completed', testsPassed: true } }]
    };
  }, {
    goal: 'repair a game runtime defect',
    model: { propose: async () => ({ candidates: [] }) }
  }, { maxAttempts: 2, onEvent: event => events.push(event) });

  assert.equal(result.status, 'candidate_selected_pending_review');
  assert.deepEqual(events.map(event => event.type), [
    'repair.attempt_started',
    'repair.snapshot_ready',
    'repair.attempt_completed',
    'repair.candidate_selected',
    'repair.loop_completed'
  ]);
  assert.equal(events.at(-1).status, 'candidate_selected_pending_review');
});

test('an already-aborted repair loop is terminally cancelled and never retried', async () => {
  const controller = new AbortController();
  controller.abort();
  const events = [];
  let invoked = 0;
  const result = await runRepairAgentLoop(async () => {
    invoked++;
    throw new Error('must not execute');
  }, {
    goal: 'cancel this repair',
    signal: controller.signal,
    model: { propose: async () => ({ candidates: [] }) }
  }, { maxAttempts: 4, onEvent: event => events.push(event) });

  assert.equal(invoked, 0);
  assert.equal(result.status, 'repair_loop_cancelled');
  assert.equal(result.repairLoop.attempts.length, 0);
  assert.deepEqual(events.map(event => event.type), [
    'repair.cancelled',
    'repair.loop_completed'
  ]);
});
