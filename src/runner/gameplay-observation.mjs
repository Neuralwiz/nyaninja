import { MAX_EVIDENCE_REFERENCES, prepareEvidenceEntry, verifyEvidenceEntry } from '../core/evidence-ledger.mjs';

const keyId = 'nyaninja/gameplay-observation/v1';
const digest = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);

// Only the trusted Worker build adapter calls this coordinator RPC. No tool
// accepts a ledger, metric, signature or observation from the model.
export function attestGameplayObservation({ fence, revision, artifactDigest, planDigest, assetInventoryDigest,
  scenarioDigest, contractDigest, claims }, signingKey) {
  if (!Number.isSafeInteger(revision) || revision < 0 ||
      ![artifactDigest, planDigest, assetInventoryDigest, scenarioDigest, contractDigest].every(digest) ||
      !Array.isArray(claims) || !claims.length || claims.length > MAX_EVIDENCE_REFERENCES ||
      !claims.every(row => /^[a-z0-9:_.-]{1,80}$/i.test(row?.id ?? '') &&
        ['proven','failed','not_run','not_implemented'].includes(row.status)) ||
      new Set(claims.map(row => row.id)).size !== claims.length) throw new Error('GAME_OBSERVATION_INVALID');
  return prepareEvidenceEntry({
    projectId: fence.projectId, missionId: fence.missionId, runId: fence.runId,
    kind: 'observation', subjectType: 'artifact_playtest', subjectId: String(revision),
    status: claims.some(c => c.status === 'failed') ? 'failed'
      : claims.every(c => c.status === 'proven') ? 'passed' : 'not_run',
    artifactDigest, sourceDigest: planDigest, environmentDigest: assetInventoryDigest, evaluatorDigest: scenarioDigest,
    references: claims.map(({ id, status }) => ({ id, kind: status, digest: contractDigest }))
  }, { signingKey, keyId });
}

export function verifyGameplayObservation(entry, verificationKey) {
  return entry?.input?.evidence?.subject?.type === 'artifact_playtest' &&
    verifyEvidenceEntry(entry, { verificationKey, expectedKeyId: keyId }).authenticity === 'shared_key_mac_verified';
}
