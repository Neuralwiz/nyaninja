import test from 'node:test';
import assert from 'node:assert/strict';
import { createLegalProposition } from '../src/core/legal-proposition.mjs';

const base = {
  schema: 'nyaninja/legal-proposition/v1',
  kind: 'procedure',
  proposition: 'The party may request access to material added to the case.',
  jurisdiction: 'se',
  validForDate: '2026-12-17',
  sourceReferenceDigests: ['a'.repeat(64)],
  supportingFactIds: ['fact-letter-1'],
  applicabilityConditions: ['The person is a party to the case.'],
  exceptions: ['Secrecy restrictions may limit access.'],
  counterarguments: ['A special statute may modify the general rule.'],
  confidence: 'medium',
  unknowns: ['Whether a secrecy provision applies.'],
  status: 'conditional'
};

test('creates a stable immutable proposition linked to sources and facts', () => {
  const value = createLegalProposition(base);
  assert.equal(value.jurisdiction, 'SE');
  assert.match(value.propositionDigest, /^[a-f0-9]{64}$/);
  assert.ok(Object.isFrozen(value));
  assert.equal(createLegalProposition({ ...base }).propositionDigest, value.propositionDigest);
});

test('sorts source digests so ordering does not change identity', () => {
  const a = createLegalProposition({ ...base, sourceReferenceDigests: ['a'.repeat(64), 'b'.repeat(64)] });
  const b = createLegalProposition({ ...base, sourceReferenceDigests: ['b'.repeat(64), 'a'.repeat(64)] });
  assert.equal(a.propositionDigest, b.propositionDigest);
});

test('rejects propositions without source or fact traceability', () => {
  assert.throws(() => createLegalProposition({ ...base, sourceReferenceDigests: [] }), /LEGAL_PROPOSITION_INVALID/);
  assert.throws(() => createLegalProposition({ ...base, supportingFactIds: [] }), /LEGAL_PROPOSITION_INVALID/);
  assert.throws(() => createLegalProposition({ ...base, confidence: 'certain' }), /LEGAL_PROPOSITION_INVALID/);
  assert.throws(() => createLegalProposition({ ...base, validForDate: '2026-02-31' }), /LEGAL_PROPOSITION_INVALID/);
});

test('requires uncertainty and counterarguments to be represented explicitly', () => {
  assert.throws(() => createLegalProposition({ ...base, unknowns: 'none' }), /LEGAL_PROPOSITION_INVALID/);
  assert.throws(() => createLegalProposition({ ...base, counterarguments: null }), /LEGAL_PROPOSITION_INVALID/);
});
