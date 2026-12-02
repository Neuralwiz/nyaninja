import test from 'node:test';
import assert from 'node:assert/strict';
import { RunJournal, memoryJournalStore } from '../src/core/journal.mjs';
import { createEvidenceLedger, verifyEvidenceJournal } from '../src/core/evidence-ledger.mjs';
import { runAndRecordExperiment001 } from '../src/reality/experiment-evidence.mjs';

test('Experiment 001 records its baseline and candidate traces in the shared evidence journal', async () => {
  const journal = new RunJournal({ runId: 'exp-run-17', store: memoryJournalStore() });
  const ledger = createEvidenceLedger({ journal, signingKey: Buffer.alloc(32, 4), keyId: 'experiment-test-key' });
  const recorded = await runAndRecordExperiment001({
    ledger, runId: 'exp-run-17', projectId: 'project-main', missionId: 'mission-001', seed: 17
  });
  assert.equal(recorded.result.overall, 'passed');
  assert.equal(recorded.evidence.evidence.kind, 'experiment');
  assert.equal(recorded.evidence.evidence.status, 'passed');
  assert.equal(recorded.evidence.evidence.references.length, 8);
  assert.equal(await journal.verify(), true);
  const verification = await verifyEvidenceJournal(journal, {
    verificationKey: Buffer.alloc(32, 4), expectedKeyId: 'experiment-test-key'
  });
  assert.equal(verification.valid, true);
  assert.equal(verification.entriesChecked, 1);
  assert.equal(verification.validity, 'not_established');
});
