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
  assert.equal(
    result.capsule.environment.repairLoop.attempts[0].capsuleSha256,
    baseCapsule.capsuleSha256
  );
});
