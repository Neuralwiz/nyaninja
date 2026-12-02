import { createHash } from 'node:crypto';

const canonical = value => {
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']';
  if (value && typeof value === 'object') return '{' + Object.keys(value).sort().map(key => JSON.stringify(key) + ':' + canonical(value[key])).join(',') + '}';
  return JSON.stringify(value);
};
const digest = value => createHash('sha256').update(canonical(value)).digest('hex');

function validateRevision(revision) {
  if (!revision || typeof revision.revisionId !== 'string' || !revision.revisionId ||
      !revision.artifact || typeof revision.artifact !== 'object' ||
      revision.artifactDigest !== digest(revision.artifact)) throw new Error('REVISION_INVALID');
}

/**
 * Volatile reference adapter used to exercise promotion/CAS/rollback semantics.
 * It is NOT durable storage and must not back production deployments.
 */
export function createMemoryRevisionStore({ initialRevision } = {}) {
  validateRevision(initialRevision);
  const revisions = new Map([[initialRevision.revisionId, Object.freeze(structuredClone(initialRevision))]]);
  let activeRevisionId = initialRevision.revisionId;
  let sequence = 0;

  const receipt = (action, from, to, artifactDigest) => {
    const body = { schema: 'nyaninja/revision-receipt/v1', sequence: ++sequence, action, from, to, artifactDigest };
    return Object.freeze({ ...body, receiptDigest: digest(body) });
  };

  return Object.freeze({
    get activeRevisionId() { return activeRevisionId; },
    get activeRevision() { return structuredClone(revisions.get(activeRevisionId)); },
    promote({ expectedActiveRevisionId, revision } = {}) {
      if (activeRevisionId !== expectedActiveRevisionId) throw new Error('REVISION_CAS_CONFLICT');
      validateRevision(revision);
      if (revision.verified !== true) throw new Error('REVISION_EVIDENCE_REQUIRED');
      if (revisions.has(revision.revisionId)) throw new Error('REVISION_ALREADY_EXISTS');
      const from = activeRevisionId;
      revisions.set(revision.revisionId, Object.freeze(structuredClone(revision)));
      activeRevisionId = revision.revisionId;
      return receipt('promote', from, activeRevisionId, revision.artifactDigest);
    },
    rollback({ expectedActiveRevisionId, targetRevisionId } = {}) {
      if (activeRevisionId !== expectedActiveRevisionId) throw new Error('REVISION_CAS_CONFLICT');
      const target = revisions.get(targetRevisionId);
      if (!target) throw new Error('REVISION_TARGET_NOT_FOUND');
      const from = activeRevisionId;
      activeRevisionId = targetRevisionId;
      return receipt('rollback', from, activeRevisionId, target.artifactDigest);
    },
    verifyActive({ revisionId, artifactDigest } = {}) {
      const current = revisions.get(activeRevisionId);
      return Boolean(current && activeRevisionId === revisionId && current.artifactDigest === artifactDigest &&
        current.artifactDigest === digest(current.artifact));
    },
    getRevision(revisionId) {
      const revision = revisions.get(revisionId);
      return revision ? structuredClone(revision) : null;
    }
  });
}

/** Exercise the full promote → verify → rollback → verify path against the reference adapter. */
export function verifyPromotionAndRollback({ baselineArtifact, candidateArtifact, evidenceDigest } = {}) {
  if (!baselineArtifact || !candidateArtifact || !/^[a-f0-9]{64}$/.test(evidenceDigest || '')) {
    throw new Error('REVISION_CYCLE_INPUT_INVALID');
  }
  const baselineDigest = digest(baselineArtifact);
  const candidateDigest = digest(candidateArtifact);
  const baseline = {
    revisionId: 'baseline-' + baselineDigest.slice(0, 20),
    artifact: baselineArtifact,
    artifactDigest: baselineDigest,
    verified: true,
    origin: 'experiment-baseline'
  };
  const candidate = {
    revisionId: 'candidate-' + candidateDigest.slice(0, 20),
    artifact: candidateArtifact,
    artifactDigest: candidateDigest,
    evidenceDigest,
    verified: true,
    origin: 'experiment-candidate'
  };
  const store = createMemoryRevisionStore({ initialRevision: baseline });
  const promotionReceipt = store.promote({ expectedActiveRevisionId: baseline.revisionId, revision: candidate });
  const promotedVerified = store.verifyActive({ revisionId: candidate.revisionId, artifactDigest: candidateDigest });
  const rollbackReceipt = store.rollback({ expectedActiveRevisionId: candidate.revisionId, targetRevisionId: baseline.revisionId });
  const rollbackVerified = store.verifyActive({ revisionId: baseline.revisionId, artifactDigest: baselineDigest });
  return Object.freeze({
    status: promotedVerified && rollbackVerified ? 'promoted_and_rollback_verified' : 'verification_failed',
    storage: 'volatile_memory_reference_adapter',
    artifactKind: 'deterministic_world_configuration',
    baselineRevisionId: baseline.revisionId,
    candidateRevisionId: candidate.revisionId,
    candidateDigest,
    promotedVerified,
    rollbackVerified,
    activeRevisionAfterRollback: store.activeRevisionId,
    promotionReceipt,
    rollbackReceipt
  });
}
