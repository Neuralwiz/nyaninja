import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import {
  runGameSkepticRatchetBridge,
  verifyGameSkepticRatchetBridge
} from '../src/reality/game-skeptic-ratchet-bridge.mjs';

const sha = value => createHash('sha256').update(value).digest('hex');

function packet(id, { genuine = true, mutantCaught = true, planned = false } = {}) {
  const sourceDigest = sha('source:' + id);
  const artifactSha256 = sha('artifact:' + id);
  const checks = ['desktop', 'mobile'].map(device => ({
    device,
    status: planned ? 'planned_not_run' : genuine ? 'passed' : 'failed',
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
    status: planned ? 'planned_not_run' : mutantCaught ? 'failed' : 'passed',
    reason: planned ? null : mutantCaught ? 'GAME_INPUT_IGNORED' : null,
    mutantReplayDigest: sha(id + ':mutant:' + device)
  }));
  return {
    schema: 'nyaninja/game-skeptic-proof/v1',
    runId: id, sourceDigest, artifactSha256, checks, mutants
  };
}

test('trusted skeptic evidence reaches the ratchet and closes a V1 blind spot', async () => {
  const result = await runGameSkepticRatchetBridge({
    goodCorpus: [{ id: 'known-good', artifact: packet('known-good') }],
    exploitCorpus: [{ id: 'historical-exploit', artifact: packet('historical-exploit', { genuine: false }) }],
    newExploit: { id: 'new-blindspot', artifact: packet('new-blindspot', { mutantCaught: false }) },
    epoch: 3,
    maxRunMs: 1000
  });

  assert.equal(result.status, 'eligible_for_tcb_review');
  assert.equal(result.acceptedForReview, true);
  assert.equal(result.ratchet.checks.v1BlindspotConfirmed, true);
  assert.equal(result.ratchet.checks.v2NewExploitBlocked, true);
  assert.equal(verifyGameSkepticRatchetBridge(result), true);

  const tampered = structuredClone(result);
  tampered.evidence.newExploit.runId = 'substituted-run';
  assert.equal(verifyGameSkepticRatchetBridge(tampered), false);
});

test('planned_not_run browser evidence cannot enter or advance the ratchet', async () => {
  const result = await runGameSkepticRatchetBridge({
    goodCorpus: [{ id: 'not-yet-run', artifact: packet('not-yet-run', { planned: true }) }],
    exploitCorpus: [{ id: 'historical-exploit', artifact: packet('historical-exploit', { genuine: false }) }],
    newExploit: { id: 'new-blindspot', artifact: packet('new-blindspot', { mutantCaught: false }) }
  });

  assert.equal(result.status, 'not_run');
  assert.equal(result.passed, false);
  assert.equal(result.acceptedForReview, false);
  assert.equal(result.reason, 'GAME_SKEPTIC_BROWSER_EVIDENCE_NOT_EXECUTED');
  assert.equal(result.ratchet, undefined);
});

test('missing browser evidence remains not_run rather than a synthetic pass', async () => {
  const result = await runGameSkepticRatchetBridge();
  assert.equal(result.status, 'not_run');
  assert.equal(result.passed, false);
  assert.equal(result.acceptedForReview, false);
});
