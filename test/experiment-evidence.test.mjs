import test from 'node:test';
import assert from 'node:assert/strict';
import { RunJournal, memoryJournalStore } from '../src/core/journal.mjs';
import { createEvidenceLedger, verifyEvidenceJournal } from '../src/core/evidence-ledger.mjs';
import { runAndRecordExperiment001 } from '../src/reality/experiment-evidence.mjs';
import { createDurableObjectMissionStore } from '../src/core/durable-object-mission-store.mjs';

function fakeStorage() {
  let rows = new Map();
  const kv = {
    get(key) { const value = rows.get(key); return value === undefined ? undefined : structuredClone(value); },
    put(key, value) { rows.set(key, structuredClone(value)); },
    delete(key) { return rows.delete(key); },
    list({ prefix = '', startAfter = null, reverse = false, limit = null } = {}) {
      let entries = [...rows.entries()]
        .filter(([key]) => key.startsWith(prefix) && (startAfter === null || key > startAfter))
        .sort(([a], [b]) => a.localeCompare(b));
      if (reverse) entries.reverse();
      if (Number.isSafeInteger(limit)) entries = entries.slice(0, limit);
      return entries.map(([key, value]) => [key, structuredClone(value)])[Symbol.iterator]();
    }
  };
  return {
    kv,
    transactionSync(callback) {
      const before = new Map([...rows.entries()].map(([key, value]) => [key, structuredClone(value)]));
      try { return callback(); } catch (error) { rows = before; throw error; }
    }
  };
}

test('Experiment 001 records its baseline and candidate traces in the shared evidence journal and Mission', async () => {
  const journal = new RunJournal({ runId: 'exp-run-17', store: memoryJournalStore() });
  const ledger = createEvidenceLedger({ journal, signingKey: Buffer.alloc(32, 4), keyId: 'experiment-test-key' });
  const storage = fakeStorage();
  const missionStore = createDurableObjectMissionStore({ storage });
  await missionStore.append({
    projectId: 'project-main', missionId: 'mission-001', type: 'mission.accepted',
    actor: { kind: 'operator', id: 'test-owner' }, correlationId: 'mission-001',
    idempotencyKey: 'mission-accepted-001', payload: { goal: 'Run Reality Experiment 001' }
  });
  const recorded = await runAndRecordExperiment001({
    ledger, runId: 'exp-run-17', projectId: 'project-main', missionId: 'mission-001', seed: 17,
    sourceCommitSha: 'a'.repeat(40), sourceDigest: 'b'.repeat(64),
    appendMissionEvent: command => missionStore.append(command)
  });
  assert.equal(recorded.result.overall, 'passed');
  assert.equal(recorded.evidence.evidence.kind, 'experiment');
  assert.equal(recorded.evidence.evidence.status, 'passed');
  assert.equal(recorded.evidence.evidence.digests.source, 'b'.repeat(64));
  assert.equal(recorded.missionEvent.seq, 2);
  const missionEvents = await missionStore.listEvents({ projectId: 'project-main', missionId: 'mission-001' });
  assert.equal(missionEvents[1].type, 'mission.reality_evidence_recorded');
  assert.equal(missionEvents[1].payload.evidenceId, recorded.evidence.evidence.evidenceId);
  assert.equal(missionEvents[1].payload.sourceCommitSha, 'a'.repeat(40));
  assert.equal(missionEvents[1].payload.evidenceDigest.length, 64);
  assert.equal(recorded.evidence.evidence.digests.source, 'b'.repeat(64));
  assert.ok(recorded.evidence.evidence.references.some(ref => ref.kind === 'baseline-state' && ref.digest === recorded.result.baseline.stateDigest));
  assert.equal(recorded.evidence.evidence.digests.artifact, recorded.result.promotion.candidateDigest);
  assert.ok(recorded.evidence.evidence.references.some(ref => ref.kind === 'counterexample-action-sequence'));
  assert.ok(recorded.evidence.evidence.references.some(ref => ref.kind === 'exploit-capsule' && ref.digest === recorded.result.exploitCapsule.capsuleSha256));
  assert.ok(recorded.evidence.evidence.references.some(ref => ref.kind === 'candidate-adversarial-trace'));
  assert.ok(recorded.evidence.evidence.references.some(ref => ref.kind === 'promotion-receipt'));
  assert.ok(recorded.evidence.evidence.references.some(ref => ref.kind === 'rollback-receipt'));
  assert.equal(await journal.verify(), true);
  const verification = await verifyEvidenceJournal(journal, {
    verificationKey: Buffer.alloc(32, 4), expectedKeyId: 'experiment-test-key'
  });
  assert.equal(verification.valid, true);
  assert.equal(verification.entriesChecked, 1);
  assert.equal(verification.validity, 'not_established');
});


test('Mission-bound Reality evidence refuses to run without exact source identity and a Mission append adapter', async () => {
  const journal = new RunJournal({ runId: 'exp-run-missing-bridge', store: memoryJournalStore() });
  const ledger = createEvidenceLedger({ journal, signingKey: Buffer.alloc(32, 4), keyId: 'experiment-test-key' });
  await assert.rejects(() => runAndRecordExperiment001({
    ledger, runId: 'exp-run-missing-bridge', projectId: 'project-main',
    missionId: 'mission-001', seed: 17
  }), /EXPERIMENT_MISSION_EVIDENCE_BRIDGE_REQUIRED/);
});
