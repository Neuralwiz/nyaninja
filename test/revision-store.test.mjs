import test from 'node:test';
import assert from 'node:assert/strict';
import { createMemoryRevisionStore, verifyPromotionAndRollback } from '../src/reality/revision-store.mjs';
import { createHash } from 'node:crypto';
const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');

test('revision store enforces compare-and-swap and requires verification evidence', () => {
  const artifact = { version: 1 };
  const baseline = { revisionId: 'base', artifact, artifactDigest: digest(artifact), verified: true };
  const store = createMemoryRevisionStore({ initialRevision: baseline });
  assert.throws(() => store.promote({
    expectedActiveRevisionId: 'wrong',
    revision: { revisionId: 'next', artifact: { version: 2 }, artifactDigest: digest({ version: 2 }), verified: true }
  }), /REVISION_CAS_CONFLICT/);
  assert.throws(() => store.promote({
    expectedActiveRevisionId: 'base',
    revision: { revisionId: 'next', artifact: { version: 2 }, artifactDigest: digest({ version: 2 }), verified: false }
  }), /REVISION_EVIDENCE_REQUIRED/);
});

test('promotion and rollback are both executed and independently rechecked', () => {
  const result = verifyPromotionAndRollback({
    baselineArtifact: { ignitionRule: 'legacy' },
    candidateArtifact: { ignitionRule: 'single-use' },
    evidenceDigest: 'a'.repeat(64)
  });
  assert.equal(result.status, 'promoted_and_rollback_verified');
  assert.equal(result.promotedVerified, true);
  assert.equal(result.rollbackVerified, true);
  assert.equal(result.activeRevisionAfterRollback, result.baselineRevisionId);
  assert.equal(result.storage, 'volatile_memory_reference_adapter');
});

test('revision store rejects artifact digest tampering', () => {
  assert.throws(() => createMemoryRevisionStore({
    initialRevision: { revisionId: 'base', artifact: { version: 1 }, artifactDigest: '0'.repeat(64), verified: true }
  }), /REVISION_INVALID/);
});
