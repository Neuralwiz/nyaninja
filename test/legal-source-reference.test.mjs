import test from 'node:test';
import assert from 'node:assert/strict';
import { createLegalSourceReference } from '../src/core/legal-source-reference.mjs';

const base = {
  schema: 'nyaninja/legal-source/v1',
  sourceType: 'statute',
  bindingLevel: 'binding',
  title: 'Förvaltningslag (2017:900)',
  issuingBody: 'Sveriges riksdag',
  documentId: 'SFS 2017:900',
  citation: 'Förvaltningslagen 32 §',
  jurisdiction: 'se',
  version: 'Ändrad t.o.m. SFS 2025:582',
  uri: 'https://www.riksdagen.se/sv/dokument-och-lagar/dokument/svensk-forfattningssamling/forvaltningslag-2017900_sfs-2017-900/',
  locator: '32 §',
  publishedAt: '2017-09-28',
  effectiveFrom: '2018-07-01',
  effectiveTo: null,
  retrievedAt: '2026-12-17T12:00:00Z',
  contentDigest: 'a'.repeat(64)
};

test('creates immutable source reference with stable provenance digest', () => {
  const ref = createLegalSourceReference(base);
  assert.equal(ref.documentId, 'SFS 2017:900');
  assert.equal(ref.jurisdiction, 'SE');
  assert.equal(ref.locator, '32 §');
  assert.match(ref.referenceDigest, /^[a-f0-9]{64}$/);
  assert.ok(Object.isFrozen(ref));
  assert.equal(createLegalSourceReference({ ...base }).referenceDigest, ref.referenceDigest);
});

test('preserves legal source type and binding level separately', () => {
  const ref = createLegalSourceReference({
    ...base, sourceType: 'authority_guidance', bindingLevel: 'informational'
  });
  assert.equal(ref.sourceType, 'authority_guidance');
  assert.equal(ref.bindingLevel, 'informational');
});

test('rejects unknown source and authority classifications', () => {
  assert.throws(() => createLegalSourceReference({ ...base, sourceType: 'model_guess' }),
    /LEGAL_SOURCE_REFERENCE_INVALID/);
  assert.throws(() => createLegalSourceReference({ ...base, bindingLevel: 'binding-ish' }),
    /LEGAL_SOURCE_REFERENCE_INVALID/);
});

test('rejects missing citation, document identity and content digest', () => {
  for (const patch of [
    { citation: '' }, { documentId: '' }, { issuingBody: '' }, { contentDigest: 'abc' }
  ]) assert.throws(() => createLegalSourceReference({ ...base, ...patch }),
    /LEGAL_SOURCE_REFERENCE_INVALID/);
});

test('rejects non-HTTPS and malformed temporal metadata', () => {
  for (const patch of [
    { uri: 'http://example.org/law' },
    { uri: 'https://user:secret@example.org/law' },
    { publishedAt: '2026-02-31' },
    { effectiveFrom: '2026-13-01' },
    { retrievedAt: 'yesterday' },
    { effectiveFrom: '2026-04-01', effectiveTo: '2026-03-31' }
  ]) assert.throws(() => createLegalSourceReference({ ...base, ...patch }),
    /LEGAL_SOURCE_REFERENCE_INVALID/);
});

test('does not silently classify an unknown source as binding law', () => {
  const ref = createLegalSourceReference({
    ...base, sourceType: 'other', bindingLevel: 'unknown'
  });
  assert.equal(ref.bindingLevel, 'unknown');
});
