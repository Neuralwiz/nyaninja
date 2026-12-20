import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import { canonicalJson } from './journal.mjs';

export const EVIDENCE_SCHEMA = 'nyaninja/evidence/v1';
export const MAX_EVIDENCE_REFERENCES = 40;
const STATUSES = new Set(['passed', 'failed', 'not_run', 'unknown', 'needs_human']);
const KINDS = new Set(['source', 'patch', 'test', 'build', 'runtime', 'browser', 'experiment', 'approval', 'release', 'observation']);
const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const isDigest = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const mac = (key, value) => createHmac('sha256', key).update(value).digest('hex');

function validateInput(input) {
  if (!isObject(input)) throw new Error('EVIDENCE_INPUT_INVALID');
  if (typeof input.runId !== 'string' || !input.runId.trim()) throw new Error('EVIDENCE_RUN_ID_REQUIRED');
  if (typeof input.projectId !== 'string' || !input.projectId.trim()) throw new Error('EVIDENCE_PROJECT_ID_REQUIRED');
  if (input.missionId != null && (typeof input.missionId !== 'string' || !input.missionId.trim())) throw new Error('EVIDENCE_MISSION_ID_INVALID');
  if (input.evidenceId != null && (typeof input.evidenceId !== 'string' || !input.evidenceId.trim() || input.evidenceId.length > 160)) throw new Error('EVIDENCE_ID_INVALID');
  if (!KINDS.has(input.kind)) throw new Error('EVIDENCE_KIND_INVALID');
  if (!STATUSES.has(input.status)) throw new Error('EVIDENCE_STATUS_INVALID');
  if (typeof input.subjectType !== 'string' || !input.subjectType.trim() || input.subjectType.length > 80) throw new Error('EVIDENCE_SUBJECT_TYPE_INVALID');
  if (typeof input.subjectId !== 'string' || !input.subjectId.trim() || input.subjectId.length > 240) throw new Error('EVIDENCE_SUBJECT_ID_INVALID');
  for (const field of ['sourceDigest', 'artifactDigest', 'evaluatorDigest', 'environmentDigest']) {
    if (input[field] != null && !isDigest(input[field])) throw new Error('EVIDENCE_' + field.replace(/[A-Z]/g, m => '_' + m).toUpperCase() + '_INVALID');
  }
  if (!Array.isArray(input.references ?? []) || (input.references ?? []).length > MAX_EVIDENCE_REFERENCES) throw new Error('EVIDENCE_REFERENCES_INVALID');
  for (const ref of input.references ?? []) {
    if (!isObject(ref) || typeof ref.kind !== 'string' || typeof ref.id !== 'string' || !ref.kind.trim() || !ref.id.trim() || ref.kind.length > 80 || ref.id.length > 240) throw new Error('EVIDENCE_REFERENCE_INVALID');
    if (ref.digest != null && !isDigest(ref.digest)) throw new Error('EVIDENCE_REFERENCE_DIGEST_INVALID');
  }
}

function signedBytes(evidence, keyId) {
  return EVIDENCE_SCHEMA + '\n' + keyId + '\n' + canonicalJson(evidence);
}

export function createEvidenceLedger({ journal, signingKey = null, keyId = null, now = () => new Date() } = {}) {
  if (!journal || typeof journal.append !== 'function') throw new Error('EVIDENCE_JOURNAL_REQUIRED');
  if (signingKey != null && (!Buffer.isBuffer(signingKey) || signingKey.length < 32 || typeof keyId !== 'string' || !keyId.trim())) {
    throw new Error('EVIDENCE_SIGNING_KEY_INVALID');
  }

  return Object.freeze({
    async append(input) {
      const entry = prepareEvidenceEntry(input, { signingKey, keyId, now });
      const receipt = await journal.append(entry);
      return Object.freeze({ evidence: entry.input.evidence, signature: entry.output.signature, receipt });
    }
  });
}

// The project coordinator can sign without exporting its key. The caller appends
// the prepared entry through the one hydrated run journal.
export function prepareEvidenceEntry(input, { signingKey, keyId, now = () => new Date() }) {
  if (signingKey != null && (!Buffer.isBuffer(signingKey) || signingKey.length < 32 || typeof keyId !== 'string' || !keyId.trim())) {
    throw new Error('EVIDENCE_SIGNING_KEY_INVALID');
  }

  validateInput(input);
  const createdAt = input.createdAt ?? now().toISOString();
  if (typeof createdAt !== 'string' || !Number.isFinite(Date.parse(createdAt))) throw new Error('EVIDENCE_TIMESTAMP_INVALID');
  const evidence = Object.freeze({
    schema: EVIDENCE_SCHEMA,
    evidenceId: input.evidenceId ?? 'ev_' + randomUUID(),
    runId: input.runId,
    projectId: input.projectId,
    missionId: input.missionId ?? null,
    kind: input.kind,
    status: input.status,
    subject: Object.freeze({ type: input.subjectType, id: input.subjectId }),
    digests: Object.freeze({
      source: input.sourceDigest ?? null,
      artifact: input.artifactDigest ?? null,
      evaluator: input.evaluatorDigest ?? null,
      environment: input.environmentDigest ?? null
    }),
    references: Object.freeze((input.references ?? []).map(ref => Object.freeze({ kind: ref.kind, id: ref.id, digest: ref.digest ?? null }))),
    createdAt
  });
  const signature = signingKey
    ? Object.freeze({ algorithm: 'HMAC-SHA256', keyId, value: mac(signingKey, signedBytes(evidence, keyId)) })
    : null;
  return {
    kind: 'evidence',
    name: input.kind,
    status: input.status,
    input: { evidence },
    output: { signature, signatureStatus: signature ? 'signed' : 'unsigned' },
    startedAt: createdAt,
    finishedAt: createdAt
  };
}

export function verifyEvidenceEntry(entry, { verificationKey = null, expectedKeyId = null } = {}) {
  if (!isObject(entry) || entry.kind !== 'evidence' || !isObject(entry.input?.evidence)) {
    return { valid: false, integrity: 'not_checked', authenticity: 'not_verifiable', reason: 'EVIDENCE_ENTRY_INVALID' };
  }
  const evidence = entry.input.evidence;
  if (evidence.schema !== EVIDENCE_SCHEMA || !STATUSES.has(evidence.status) || !KINDS.has(evidence.kind)) {
    return { valid: false, integrity: 'not_checked', authenticity: 'invalid', reason: 'EVIDENCE_SCHEMA_INVALID' };
  }
  const signature = entry.output?.signature;
  if (!signature) {
    const signatureRequired = verificationKey != null || expectedKeyId != null;
    return { valid: !signatureRequired, integrity: 'not_checked', authenticity: 'unsigned', reason: signatureRequired ? 'EVIDENCE_SIGNATURE_REQUIRED' : 'EVIDENCE_UNSIGNED' };
  }
  if (signature.algorithm !== 'HMAC-SHA256' || typeof signature.keyId !== 'string' || !signature.keyId.trim() || typeof signature.value !== 'string' || !/^[a-f0-9]{64}$/.test(signature.value)) {
    return { valid: false, integrity: 'not_checked', authenticity: 'invalid', reason: 'EVIDENCE_SIGNATURE_FORMAT_INVALID' };
  }
  if (expectedKeyId && signature.keyId !== expectedKeyId) {
    return { valid: false, integrity: 'not_checked', authenticity: 'invalid', reason: 'EVIDENCE_KEY_ID_MISMATCH' };
  }
  if (!verificationKey) return { valid: true, integrity: 'not_checked', authenticity: 'unverified', keyId: signature.keyId };
  const expected = Buffer.from(mac(verificationKey, signedBytes(evidence, signature.keyId)), 'hex');
  const actual = Buffer.from(signature.value, 'hex');
  const valid = expected.length === actual.length && timingSafeEqual(expected, actual);
  return { valid, integrity: 'not_checked', authenticity: valid ? 'shared_key_mac_verified' : 'invalid', keyId: signature.keyId, reason: valid ? null : 'EVIDENCE_SIGNATURE_MISMATCH' };
}

export async function verifyEvidenceJournal(journal, options = {}) {
  if (!journal || typeof journal.verify !== 'function' || !Array.isArray(journal.entries)) throw new Error('EVIDENCE_JOURNAL_INVALID');
  const chainValid = await journal.verify();
  if (!chainValid) return {
    valid: false, integrity: 'invalid', authenticity: 'not_assessed',
    validity: 'not_established', sufficiency: 'not_assessed',
    entriesChecked: 0, reason: 'JOURNAL_CHAIN_INVALID'
  };
  const evidenceEntries = journal.entries.filter(entry => entry.kind === 'evidence');
  const results = evidenceEntries.map(entry => verifyEvidenceEntry(entry, options));
  const signaturesValid = results.every(result => result.valid);
  return {
    valid: signaturesValid,
    integrity: 'verified',
    authenticity: results.some(result => result.authenticity === 'unverified' || result.authenticity === 'unsigned')
      ? 'partially_verified'
      : results.length > 0 && results.every(result => result.authenticity === 'shared_key_mac_verified') ? 'shared_key_mac_verified' : 'not_assessed',
    validity: 'not_established',
    sufficiency: 'not_assessed',
    entriesChecked: evidenceEntries.length,
    signatureResults: results
  };
}
