import test from 'node:test';
import assert from 'node:assert/strict';
import { resolveLegalSourceVersion } from '../src/core/legal-temporal-resolver.mjs';

const ref = (version, from, to, digest) => ({
  sourceType: 'statute',
  documentId: 'SFS 2017:900',
  jurisdiction: 'SE',
  version,
  effectiveFrom: from,
  effectiveTo: to,
  referenceDigest: digest.repeat(64)
});

const oldVersion = ref('old', '2018-07-01', '2025-06-30', 'a');
const newVersion = ref('new', '2025-07-01', null, 'b');

test('selects the sole version effective on the requested date', () => {
  const result = resolveLegalSourceVersion({
    documentId: 'SFS 2017:900', jurisdiction: 'se', asOfDate: '2025-07-01',
    references: [oldVersion, newVersion]
  });
  assert.equal(result.status, 'resolved');
  assert.equal(result.selectedReferenceDigest, newVersion.referenceDigest);
  assert.ok(Object.isFrozen(result));
});

test('treats effective end date as inclusive', () => {
  const result = resolveLegalSourceVersion({
    documentId: 'SFS 2017:900', jurisdiction: 'SE', asOfDate: '2025-06-30',
    references: [oldVersion, newVersion]
  });
  assert.equal(result.status, 'resolved');
  assert.equal(result.selectedReferenceDigest, oldVersion.referenceDigest);
});

test('does not guess when source metadata has no effective start date', () => {
  const result = resolveLegalSourceVersion({
    documentId: 'SFS 2017:900', jurisdiction: 'SE', asOfDate: '2024-01-01',
    references: [{ ...oldVersion, effectiveFrom: null }]
  });
  assert.equal(result.status, 'unresolved');
  assert.equal(result.reason, 'incomplete_effective_dates');
});

test('returns not-in-force when no version covers the date', () => {
  const result = resolveLegalSourceVersion({
    documentId: 'SFS 2017:900', jurisdiction: 'SE', asOfDate: '2017-01-01',
    references: [oldVersion, newVersion]
  });
  assert.equal(result.status, 'not_in_force');
});

test('refuses overlapping versions rather than selecting latest or first', () => {
  const overlap = { ...newVersion, effectiveFrom: '2025-06-01' };
  const result = resolveLegalSourceVersion({
    documentId: 'SFS 2017:900', jurisdiction: 'SE', asOfDate: '2025-06-15',
    references: [oldVersion, overlap]
  });
  assert.equal(result.status, 'ambiguous');
});

test('does not confuse other instruments or jurisdictions', () => {
  const result = resolveLegalSourceVersion({
    documentId: 'SFS 2017:900', jurisdiction: 'SE', asOfDate: '2024-01-01',
    references: [{ ...oldVersion, documentId: 'SFS 1999:100' },
      { ...oldVersion, jurisdiction: 'FI' }]
  });
  assert.equal(result.status, 'unresolved');
  assert.equal(result.reason, 'no_matching_source');
});

test('rejects invalid dates and malformed source digests', () => {
  assert.throws(() => resolveLegalSourceVersion({
    documentId: 'SFS 2017:900', jurisdiction: 'SE', asOfDate: '2025-02-31',
    references: [oldVersion]
  }), /LEGAL_TEMPORAL_RESOLUTION_INVALID/);
  assert.throws(() => resolveLegalSourceVersion({
    documentId: 'SFS 2017:900', jurisdiction: 'SE', asOfDate: '2024-01-01',
    references: [{ ...oldVersion, referenceDigest: 'bad' }]
  }), /LEGAL_TEMPORAL_RESOLUTION_INVALID/);
});
