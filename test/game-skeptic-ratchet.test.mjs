import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { evaluateGameSkeptic, verifyGameSkepticProof } from '../src/reality/game-skeptic.mjs';
import {
  evaluateGameSkepticRatchet,
  verifyGameSkepticRatchet
} from '../src/reality/game-skeptic-ratchet.mjs';

const sha = value => createHash('sha256').update(value).digest('hex');
function artifact(id, { genuine = true, mutantCaught = true } = {}) {
  const sourceDigest = sha('source:' + id);
  const artifactSha256 = sha('artifact:' + id);
  const checks = ['desktop', 'mobile'].map(device => ({
    device,
    status: genuine ? 'passed' : 'failed',
    sourceDigest,
    artifactSha256,
    replayDigest: sha(id + ':genuine:' + device),
    inputEffect: genuine ? 0.4 : 0,
    loaded: true,
    consoleErrors: []
  }));
  const mutants = ['desktop', 'mobile'].map(device => ({
    device,
    mutation: 'input_capture_block',
    sourceDigest,
    artifactSha256,
    loaded: true,
    interceptedInputs: 4,
    status: mutantCaught ? 'failed' : 'passed',
    reason: mutantCaught ? 'GAME_INPUT_IGNORED' : null,
    mutantReplayDigest: sha(id + ':mutant:' + device)
  }));
  return {
    schema: 'nyaninja/game-skeptic-proof/v1',
    runId: id, sourceDigest, artifactSha256, checks, mutants
  };
}

test('game skeptic only passes with genuine source-bound input and adversarial mutation evidence', () => {
  const good = artifact('good');
  const proof = evaluateGameSkeptic(good);
  assert.equal(proof.status, 'passed');
  assert.equal(verifyGameSkepticProof(proof, {
    runId: good.runId,
    sourceDigest: good.sourceDigest,
    artifactSha256: good.artifactSha256
  }), true);
  const tampered = structuredClone(proof);
  tampered.evidence.checks[0].inputEffect = 99;
  assert.equal(verifyGameSkepticProof(tampered, {
    runId: good.runId,
    sourceDigest: good.sourceDigest,
    artifactSha256: good.artifactSha256
  }), false);

  const blindspot = artifact('blindspot', { mutantCaught: false });
  assert.equal(evaluateGameSkeptic(blindspot).status, 'failed');
  assert.equal(evaluateGameSkeptic({ ...good, mutants: [] }).status, 'not_run');
});

test('missing browser execution remains not_run, never a green game proof', () => {
  const proof = evaluateGameSkeptic({
    runId: 'not-executed',
    sourceDigest: sha('source'),
    artifactSha256: sha('artifact')
  });
  assert.equal(proof.status, 'not_run');
  assert.equal(proof.passed, false);
  assert.equal(proof.reason, 'GAME_SKEPTIC_EVIDENCE_NOT_EXECUTED');
  const planned = artifact('planned-not-run');
  planned.checks[0].status = 'planned_not_run';
  planned.mutants[0].status = 'planned_not_run';
  const plannedProof = evaluateGameSkeptic(planned);
  assert.equal(plannedProof.status, 'not_run');
  assert.equal(plannedProof.passed, false);
});

test('game-skeptic ratchet closes a V1 blind spot without regressing good or historical exploit corpus', async () => {
  const good = artifact('known-good');
  const historicalExploit = artifact('historical-exploit', { genuine: false });
  const newExploit = artifact('new-input-mutation-blindspot', { mutantCaught: false });
  const result = await evaluateGameSkepticRatchet({
    goodCorpus: [{ id: 'known-good', artifact: good }],
    exploitCorpus: [{ id: 'historical-exploit', artifact: historicalExploit }],
    newExploit: { id: 'new-input-mutation-blindspot', artifact: newExploit },
    epoch: 1,
    maxRunMs: 1000
  });
  assert.equal(result.acceptedForReview, true, JSON.stringify(result.capsule.checks));
  assert.equal(result.capsule.checks.v1BlindspotConfirmed, true);
  assert.equal(result.capsule.checks.v2NewExploitBlocked, true);
  assert.equal(result.capsule.checks.v2KnownGoodNoRegression, true);
  assert.equal(result.capsule.checks.v2HistoricalExploitRetention, true);
  assert.equal(verifyGameSkepticRatchet(result), true);
});
