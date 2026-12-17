import test from 'node:test';
import assert from 'node:assert/strict';
import { RunJournal, memoryJournalStore } from '../src/core/journal.mjs';

test('causal links bind a mission decision to an earlier receipt inside the hash chain', async () => {
  const journal = new RunJournal({ runId: 'causal-run', store: memoryJournalStore(), missionId: 'mission-1' });
  const parent = await journal.append({
    kind: 'tool', name: 'terminal', status: 'failed',
    input: { command: 'npm test' }, output: { error: 'TEST_FAILURE' }
  });
  const decision = await journal.append({
    kind: 'mission', name: 'inertia_freeze', status: 'blocked',
    input: { strategyId: 'terminal:TEST_FAILURE' },
    output: { directive: 'HOLD_AND_ESCALATE' },
    causal: {
      parentReceiptId: parent.id, relation: 'caused_by',
      fingerprint: 'a'.repeat(64), strategyId: 'terminal:TEST_FAILURE',
      decision: 'HOLD_AND_ESCALATE'
    }
  });
  assert.equal(decision.causal.parentReceiptId, parent.id);
  assert.equal(await journal.verify(), true);
});

test('causal links reject unknown parents and malformed fingerprints', async () => {
  const journal = new RunJournal({ runId: 'causal-invalid', store: memoryJournalStore() });
  await journal.append({ kind: 'tool', name: 'terminal', status: 'failed' });
  await assert.rejects(() => journal.append({
    kind: 'mission', name: 'inertia_freeze', status: 'blocked',
    causal: {
      parentReceiptId: 'r999', relation: 'caused_by',
      fingerprint: 'a'.repeat(64), strategyId: 'terminal:TEST_FAILURE',
      decision: 'HOLD_AND_ESCALATE'
    }
  }), /JOURNAL_CAUSAL_INVALID/);
  await assert.rejects(() => journal.append({
    kind: 'mission', name: 'inertia_freeze', status: 'blocked',
    causal: {
      parentReceiptId: 'r1', relation: 'caused_by',
      fingerprint: 'not-a-digest', strategyId: 'terminal:TEST_FAILURE',
      decision: 'HOLD_AND_ESCALATE'
    }
  }), /JOURNAL_CAUSAL_INVALID/);
});
