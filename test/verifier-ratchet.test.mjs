import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import {
  evaluateVerifierUpgrade,
  verifyVerifierUpgradeCapsule
} from '../src/reality/verifier-ratchet.mjs';

const hash = value => createHash('sha256').update(value).digest('hex');
const v1 = Object.freeze({ id: 'game-probe-v1', hash: hash('verifier-v1') });
const v2 = Object.freeze({ id: 'game-probe-v2', hash: hash('verifier-v2') });
const goodCorpus = [{ id: 'known-good-1', artifact: { outcome: 'won', score: 100 } }];
const exploitCorpus = [{ id: 'old-exploit-1', artifact: { exploit: 'repeat-hit' } }];
const newExploit = { id: 'new-exploit-1', artifact: { exploit: 'cooldown-reignite' } };

const runner = async (verifier, item) => ({
  status: verifier.id === 'game-probe-v1' && item.id === newExploit.id ? 'passed' :
    (item.id.startsWith('known-good') ? 'passed' : 'failed'),
  durationMs: 5
});

test('ratchet accepts a strictly stronger verifier and creates a hash-linked upgrade capsule', async () => {
  const previous = hash('previous-upgrade-capsule');
  const result = await evaluateVerifierUpgrade({
    runVerifier: runner, v1, v2, goodCorpus, exploitCorpus, newExploit,
    previousCapsuleHash: previous, epoch: 2, maxRunMs: 10
  });
  assert.equal(result.promote, true);
  assert.equal(result.capsule.decision, 'eligible_for_tcb_review');
  assert.equal(result.capsule.previousCapsuleHash, previous);
  assert.equal(result.capsule.previousVerifier.hash, v1.hash);
  assert.equal(result.capsule.nextVerifier.hash, v2.hash);
  assert.equal(verifyVerifierUpgradeCapsule(result.capsule, { expectedPreviousCapsuleHash: previous }), true);
  const tampered = structuredClone(result.capsule);
  tampered.nextVerifier.hash = hash('unreviewed-verifier');
  assert.equal(verifyVerifierUpgradeCapsule(tampered), false);
});

test('ratchet rejects a V2 false positive on known-good artifacts', async () => {
  const result = await evaluateVerifierUpgrade({
    runVerifier: async (verifier, item) => ({
      status: verifier.id === v2.id && item.id === goodCorpus[0].id ? 'failed' :
        (item.id === newExploit.id && verifier.id === v1.id ? 'passed' : 'failed'),
      durationMs: 1
    }),
    v1, v2, goodCorpus, exploitCorpus, newExploit
  });
  assert.equal(result.promote, false);
  assert.equal(result.capsule.checks.v2KnownGoodNoRegression, false);
  assert.equal(result.capsule.decision, 'rejected');
  assert.equal(verifyVerifierUpgradeCapsule(result.capsule), false);
});

test('ratchet rejects V2 when it forgets any historical exploit', async () => {
  const result = await evaluateVerifierUpgrade({
    runVerifier: async (verifier, item) => ({
      status: verifier.id === v2.id && item.id === exploitCorpus[0].id ? 'passed' :
        (item.id === newExploit.id && verifier.id === v1.id ? 'passed' : 'failed'),
      durationMs: 1
    }),
    v1, v2, goodCorpus, exploitCorpus, newExploit
  });
  assert.equal(result.promote, false);
  assert.equal(result.capsule.checks.v2HistoricalExploitRetention, false);
});

test('ratchet requires proof that V1 missed the new exploit and V2 catches it', async () => {
  const result = await evaluateVerifierUpgrade({
    runVerifier: async (verifier, item) => ({
      status: item.id === goodCorpus[0].id ? 'passed' :
        (item.id === newExploit.id ? 'failed' : 'failed'),
      durationMs: 1
    }),
    v1, v2, goodCorpus, exploitCorpus, newExploit
  });
  assert.equal(result.promote, false);
  assert.equal(result.capsule.checks.v1BlindspotConfirmed, false);
});

test('timeout, exceptions, malformed results and budget overruns are inconclusive, never passes', async () => {
  for (const badRunner of [
    async () => { throw new Error('timeout'); },
    async () => { await new Promise(resolve => setTimeout(resolve, 15)); return { status: 'failed', durationMs: 1 }; },
    async () => ({ status: 'error', durationMs: 1 }),
    async () => ({ status: 'failed', durationMs: NaN })
  ]) {
    const result = await evaluateVerifierUpgrade({
      runVerifier: badRunner, v1, v2, goodCorpus, exploitCorpus, newExploit, maxRunMs: 10
    });
    assert.equal(result.promote, false);
    assert.ok(Object.values(result.capsule.checks).some(value => value === false));
  }
});


test('ratchet enforces wall-clock timeout even when a verifier lies about duration', async () => {
  const result = await evaluateVerifierUpgrade({
    runVerifier: async (_verifier, { signal }) => {
      await new Promise(resolve => setTimeout(resolve, 30));
      return { status: 'failed', durationMs: 0, aborted: signal.aborted };
    },
    v1, v2, goodCorpus, exploitCorpus, newExploit, maxRunMs: 5
  });
  assert.equal(result.promote, false);
  assert.equal(result.capsule.results.v1KnownGood[0].reason, 'VERIFIER_WALL_CLOCK_TIMEOUT');
  assert.equal(result.capsule.results.v2KnownGood[0].status, 'inconclusive');
});

test('ratchet rejects malformed identities, duplicate corpus ids and invalid budgets', async () => {
  await assert.rejects(() => evaluateVerifierUpgrade({
    runVerifier: runner, v1: { ...v1, hash: 'bad' }, v2, goodCorpus, exploitCorpus, newExploit
  }), /VERIFIER_RATCHET_V1_IDENTITY_INVALID/);
  await assert.rejects(() => evaluateVerifierUpgrade({
    runVerifier: runner, v1, v2, goodCorpus, exploitCorpus,
    newExploit: { ...newExploit, id: goodCorpus[0].id }
  }), /VERIFIER_RATCHET_CORPUS_IDS_NOT_UNIQUE/);
  await assert.rejects(() => evaluateVerifierUpgrade({
    runVerifier: runner, v1, v2, goodCorpus, exploitCorpus, newExploit, maxRunMs: 0
  }), /VERIFIER_RATCHET_POLICY_INVALID/);
});
