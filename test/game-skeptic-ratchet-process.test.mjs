import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { evaluateGameSkepticRatchetIsolated } from '../src/reality/game-skeptic-ratchet-process.mjs';

const sha = value => createHash('sha256').update(value).digest('hex');

function packet(id, { genuine = true, mutantCaught = true } = {}) {
  const sourceDigest = sha('source:' + id);
  const artifactSha256 = sha('artifact:' + id);
  return {
    schema: 'nyaninja/game-skeptic-proof/v1',
    runId: id,
    sourceDigest,
    artifactSha256,
    checks: ['desktop', 'mobile'].map(device => ({
      device,
      status: genuine ? 'passed' : 'failed',
      sourceDigest,
      artifactSha256,
      replayDigest: sha(id + ':genuine:' + device),
      inputEffect: genuine ? 0.4 : 0,
      loaded: true,
      consoleErrors: []
    })),
    mutants: ['desktop', 'mobile'].map(device => ({
      device,
      mutation: 'input_capture_block',
      sourceDigest,
      artifactSha256,
      loaded: true,
      interceptedInputs: 2,
      status: mutantCaught ? 'failed' : 'passed',
      reason: mutantCaught ? 'GAME_INPUT_IGNORED' : null,
      mutantReplayDigest: sha(id + ':mutant:' + device)
    }))
  };
}

const input = () => ({
  goodCorpus: [{ id: 'known-good', artifact: packet('known-good') }],
  exploitCorpus: [{ id: 'historical-exploit', artifact: packet('historical-exploit', { genuine: false }) }],
  newExploit: { id: 'new-blindspot', artifact: packet('new-blindspot', { mutantCaught: false }) },
  epoch: 2,
  maxRunMs: 1000
});

test('game skeptic ratchet executes in a separate process and returns a verifiable capsule', async () => {
  const result = await evaluateGameSkepticRatchetIsolated(input(), { timeoutMs: 10_000 });
  assert.equal(result.acceptedForReview, true);
  assert.equal(result.process.status, 'completed');
  assert.equal(result.process.exitCode, 0);
  assert.equal(result.capsule.checks.v1BlindspotConfirmed, true);
  assert.equal(result.capsule.checks.v2NewExploitBlocked, true);
});

test('unresponsive ratchet child is SIGKILLed and remains not_run', async () => {
  const result = await evaluateGameSkepticRatchetIsolated(input(), { timeoutMs: 1 });
  assert.equal(result.status, 'not_run');
  assert.equal(result.acceptedForReview, false);
  assert.equal(result.reason, 'GAME_SKEPTIC_RATCHET_PROCESS_TIMEOUT');
  assert.equal(result.process.status, 'killed');
  assert.equal(result.process.signal, 'SIGKILL');
});
