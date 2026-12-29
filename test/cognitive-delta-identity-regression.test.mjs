import assert from 'node:assert/strict';
import test from 'node:test';
import {
  applyCognitiveDeltaToWorkingSet,
  applyCognitiveDeltaToHypotheses,
  applyCognitiveDeltaToObservationBatch
} from '../src/core/cognitive-delta.mjs';

const delta = Object.freeze({ status: 'computed', invalidated: ['obs-1'] });

test('an invalidated receipt never removes another receipt with the same prefix', () => {
  const workingSet = {
    retained: [
      { receiptId: 'obs-1', path: 'src/one.mjs', tool: 'workspace_read_file' },
      { receiptId: 'obs-10', path: 'src/ten.mjs', tool: 'workspace_read_file' }
    ],
    invalidated: [],
    knowledgeGaps: [],
    radar: { retainedCount: 2, invalidatedCount: 0 }
  };
  const result = applyCognitiveDeltaToWorkingSet(workingSet, delta);
  assert.deepEqual(result.retained.map(row => row.receiptId), ['obs-10']);
  assert.deepEqual(result.invalidated.map(row => row.receiptId), ['obs-1']);
});

test('the observation batch retains unrelated receipts with overlapping prefixes', () => {
  const batch = {
    status: 'complete',
    files: [
      { receiptId: 'obs-1', status: 'observed' },
      { receiptId: 'obs-10', status: 'observed' }
    ],
    provenance: { receiptIds: ['obs-1', 'obs-10'] }
  };
  const result = applyCognitiveDeltaToObservationBatch(batch, delta);
  assert.deepEqual(result.files.map(row => row.receiptId), ['obs-10']);
  assert.deepEqual(result.provenance.receiptIds, ['obs-10']);
});

test('invalidation is not a causal refutation', () => {
  const hypothesisSet = {
    hypotheses: [
      { id: 'cause-one', status: 'supported', receiptIds: ['obs-1'], nextProbe: 'workspace_search' },
      { id: 'cause-ten', status: 'supported', receiptIds: ['obs-10'], nextProbe: 'workspace_search' }
    ],
    refutedIds: ['already-refuted']
  };
  const result = applyCognitiveDeltaToHypotheses(hypothesisSet, delta);
  assert.equal(result.hypotheses[0].status, 'invalidated');
  assert.equal(result.hypotheses[1].status, 'supported');
  assert.deepEqual(result.refutedIds, ['already-refuted']);
});
