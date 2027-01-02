import { verify, createPublicKey } from 'node:crypto';
import { canonicalJson } from '../src/core/journal.mjs';

// Verification only: the signing key must live outside the candidate workspace.
export function verifyReleaseEvidence({ evidence, signature, publicKey, expected, requiredChecks, now = Date.now() }) {
  const reject = reason => ({ status: 'failed', reason });
  try {
    if (!evidence || evidence.schema !== 'nyaninja/release-evidence/v1') return reject('SCHEMA');
    const key = publicKey?.type === 'public' ? publicKey : createPublicKey(publicKey);
    if (key.asymmetricKeyType !== 'ed25519') return reject('KEY_TYPE');
    for (const field of ['repository', 'target', 'releaseId']) {
      if (typeof expected?.[field] !== 'string' || !expected[field] || evidence[field] !== expected[field]) return reject('RELEASE_SCOPE');
    }
    if (!Number.isSafeInteger(now) || !Number.isSafeInteger(evidence.issuedAt) || !Number.isSafeInteger(evidence.expiresAt) || evidence.issuedAt > now || evidence.expiresAt <= now || evidence.expiresAt - evidence.issuedAt > 3600000) return reject('VALIDITY');
    if (!Array.isArray(requiredChecks) || !requiredChecks.length || new Set(requiredChecks).size !== requiredChecks.length) return reject('POLICY');
    for (const [field, pattern] of Object.entries({ commit: /^[a-f0-9]{40}$/, tree: /^[a-f0-9]{40}$/, policy: /^[a-f0-9]{64}$/, environment: /^[a-f0-9]{64}$/, artifact: /^[a-f0-9]{64}$/ })) {
      if (typeof expected?.[field] !== 'string' || !pattern.test(expected[field]) || evidence[field] !== expected[field]) return reject('IDENTITY');
    }
    if (!Array.isArray(evidence.checks) || evidence.checks.length !== requiredChecks.length) return reject('CHECKS');
    const names = new Set(evidence.checks.map(check => check.name));
    if (names.size !== requiredChecks.length || requiredChecks.some(name => !names.has(name)) || evidence.checks.some(check => check.status !== 'passed')) return reject('CHECKS');
    const decoded = Buffer.from(signature, 'base64');
    if (decoded.length !== 64 || decoded.toString('base64') !== signature || !verify(null, Buffer.from(canonicalJson(evidence)), key, decoded)) return reject('SIGNATURE');
    return { status: 'passed' };
  } catch { return reject('INVALID_EVIDENCE'); }
}
