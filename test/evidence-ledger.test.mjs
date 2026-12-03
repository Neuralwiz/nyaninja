import test from 'node:test';
import assert from 'node:assert/strict';
import { createEvidenceLedger, verifyEvidenceEntry, verifyEvidenceJournal } from '../src/core/evidence-ledger.mjs';
import { RunJournal, memoryJournalStore } from '../src/core/journal.mjs';

const key = Buffer.alloc(32, 7);
const base = {
  runId: 'run-001', projectId: 'project-001', missionId: 'mission-001',
  kind: 'test', status: 'passed', subjectType: 'revision', subjectId: 'rev-abc',
  sourceDigest: 'a'.repeat(64), artifactDigest: 'b'.repeat(64),
  evaluatorDigest: 'c'.repeat(64), environmentDigest: 'd'.repeat(64),
  references: [{ kind: 'test-run', id: 'test-42', digest: 'e'.repeat(64) }],
  createdAt: '2026-12-02T20:00:00.000Z'
};
const makeJournal = () => new RunJournal({
  runId: 'run-001', store: memoryJournalStore(),
  now: () => new Date('2026-12-02T20:00:00.000Z')
});

test('evidence appends through the existing run journal and verifies with a shared key', async () => {
  const log = makeJournal();
  const ledger = createEvidenceLedger({ journal: log, signingKey: key, keyId: 'test-key-v1' });
  const result = await ledger.append(base);
  assert.equal(result.receipt.kind, 'evidence');
  assert.equal(result.evidence.digests.source, base.sourceDigest);
  assert.equal(await log.verify(), true);
  const verification = await verifyEvidenceJournal(log, { verificationKey: key, expectedKeyId: 'test-key-v1' });
  assert.equal(verification.valid, true);
  assert.equal(verification.integrity, 'verified');
  assert.equal(verification.authenticity, 'shared_key_mac_verified');
  assert.equal(verification.validity, 'not_established');
});

test('missing signing key never claims authenticity', async () => {
  const log = makeJournal();
  await createEvidenceLedger({ journal: log }).append(base);
  const verification = await verifyEvidenceJournal(log);
  assert.equal(verification.valid, true);
  assert.equal(verification.authenticity, 'partially_verified');
  assert.equal(verification.signatureResults[0].authenticity, 'unsigned');
});

test('wrong key and wrong key identifier fail closed', async () => {
  const log = makeJournal();
  await createEvidenceLedger({ journal: log, signingKey: key, keyId: 'key-a' }).append(base);
  assert.equal((await verifyEvidenceJournal(log, { verificationKey: Buffer.alloc(32, 8), expectedKeyId: 'key-a' })).valid, false);
  assert.equal((await verifyEvidenceJournal(log, { verificationKey: key, expectedKeyId: 'key-b' })).valid, false);
});

test('journal tampering is detected before evidence trust is reported', async () => {
  const log = makeJournal();
  await createEvidenceLedger({ journal: log, signingKey: key, keyId: 'test-key-v1' }).append(base);
  log.entries[0] = { ...log.entries[0], output: { signature: null } };
  const verification = await verifyEvidenceJournal(log, { verificationKey: key });
  assert.equal(verification.valid, false);
  assert.equal(verification.integrity, 'invalid');
  assert.equal(verification.reason, 'JOURNAL_CHAIN_INVALID');
});

test('invalid digest, status and references are rejected before append', async () => {
  const log = makeJournal();
  const ledger = createEvidenceLedger({ journal: log, signingKey: key, keyId: 'test-key-v1' });
  await assert.rejects(() => ledger.append({ ...base, status: 'green' }), /EVIDENCE_STATUS_INVALID/);
  await assert.rejects(() => ledger.append({ ...base, sourceDigest: 'not-a-digest' }), /EVIDENCE_SOURCE_DIGEST_INVALID/);
  await assert.rejects(() => ledger.append({ ...base, references: [{ kind: 'patch', id: 'x', digest: 'bad' }] }), /EVIDENCE_REFERENCE_DIGEST_INVALID/);
  assert.equal(log.entries.length, 0);
});

test('evidence signature binds status and every digest', async () => {
  const log = makeJournal();
  await createEvidenceLedger({ journal: log, signingKey: key, keyId: 'test-key-v1' }).append(base);
  const changed = structuredClone(log.entries[0]);
  changed.input.evidence.status = 'failed';
  assert.equal(verifyEvidenceEntry(changed, { verificationKey: key }).valid, false);
});

test('evidence MAC also binds the signing key identifier', async () => {
  const log = makeJournal();
  await createEvidenceLedger({ journal: log, signingKey: key, keyId: 'key-a' }).append(base);
  const changed = structuredClone(log.entries[0]);
  changed.output.signature.keyId = 'key-b';
  assert.equal(verifyEvidenceEntry(changed, { verificationKey: key }).valid, false);
});

test('evidence references are bounded at the journal-safe 40 entries', async () => {
  const log = makeJournal();
  const ledger = createEvidenceLedger({ journal: log, signingKey: key, keyId: 'test-key-v1' });
  const references = Array.from({ length: 41 }, (_, index) => ({ kind: 'trace', id: 'trace-' + index }));
  await assert.rejects(() => ledger.append({ ...base, references }), /EVIDENCE_REFERENCES_INVALID/);
  assert.equal(log.entries.length, 0);
});

test('40 signed evidence references survive journal storage and verification', async () => {
  const log = makeJournal();
  const ledger = createEvidenceLedger({ journal: log, signingKey: key, keyId: 'test-key-v1' });
  const references = Array.from({ length: 40 }, (_, index) => ({ kind: 'trace', id: 'trace-' + index }));
  await ledger.append({ ...base, references });
  assert.equal(log.entries[0].input.evidence.references.length, 40);
  assert.equal((await verifyEvidenceJournal(log, { verificationKey: key, expectedKeyId: 'test-key-v1' })).valid, true);
});

test('unsigned evidence is rejected when a verification key or expected key id is required', async () => {
  const log = makeJournal();
  await createEvidenceLedger({ journal: log }).append(base);
  const entry = log.entries.find(item => item.kind === 'evidence');
  assert.equal(verifyEvidenceEntry(entry, { verificationKey: key }).reason, 'EVIDENCE_SIGNATURE_REQUIRED');
  assert.equal(verifyEvidenceEntry(entry, { expectedKeyId: 'test-key-v1' }).reason, 'EVIDENCE_SIGNATURE_REQUIRED');
  assert.equal(verifyEvidenceEntry(entry).valid, true);
});

test('journal rejects signed evidence that would be truncated even when appended directly', async () => {
  const log = makeJournal();
  const evidence = {
    schema: 'nyaninja/evidence/v1',
    evidenceId: 'ev_direct',
    references: Array.from({ length: 41 }, (_, index) => ({ kind: 'trace', id: 'trace-' + index }))
  };
  await assert.rejects(() => log.append({
    kind: 'evidence',
    name: 'test',
    status: 'passed',
    input: { evidence },
    output: { signature: { algorithm: 'HMAC-SHA256', keyId: 'test-key-v1', value: 'a'.repeat(64) } }
  }), /JOURNAL_SIGNED_PAYLOAD_WOULD_TRUNCATE/);
  assert.equal(log.entries.length, 0);
});

test('canonical journal JSON omits undefined object keys like JSON serialization', async () => {
  const { canonicalJson } = await import('../src/core/journal.mjs');
  assert.equal(canonicalJson({ a: undefined, b: 1 }), '{"b":1}');
  assert.equal(canonicalJson({ b: 1 }), '{"b":1}');
});
