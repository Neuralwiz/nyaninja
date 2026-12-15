import { createHash } from 'node:crypto';

const TYPES = new Set(['dom_accessibility', 'screenshot', 'network', 'console', 'application_state']);
const SHA256 = /^[a-f0-9]{64}$/;
const sha256 = value => createHash('sha256').update(value).digest('hex');
const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const boundedId = (value, max = 200) => typeof value === 'string' && value.trim().length > 0 && value.length <= max;
const canonical = value => {
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']';
  if (isObject(value)) return '{' + Object.keys(value).sort().map(key => JSON.stringify(key) + ':' + canonical(value[key])).join(',') + '}';
  return JSON.stringify(value);
};

function bytesOf(value) {
  if (typeof value === 'string') return Buffer.from(value, 'utf8');
  if (Buffer.isBuffer(value)) return value;
  if (value instanceof Uint8Array) return Buffer.from(value.buffer, value.byteOffset, value.byteLength);
  throw new Error('BROWSER_REALITY_ARTIFACT_BYTES_INVALID');
}

function validateProvenance(provenance, fence) {
  if (!isObject(provenance) || !isObject(fence)) throw new Error('BROWSER_REALITY_PROVENANCE_REQUIRED');
  for (const key of ['projectId', 'missionId', 'runId', 'attemptId', 'browserSessionId', 'tabId', 'stepId']) {
    if (!boundedId(provenance[key], key === 'stepId' ? 240 : 160)) throw new Error('BROWSER_REALITY_' + key.replace(/[A-Z]/g, m => '_' + m).toUpperCase() + '_INVALID');
  }
  if (!Number.isSafeInteger(provenance.generation) || provenance.generation < 0 ||
      !Number.isSafeInteger(fence.generation) || fence.generation < 0) throw new Error('BROWSER_REALITY_GENERATION_INVALID');
  if (provenance.projectId !== fence.projectId || provenance.missionId !== fence.missionId ||
      provenance.runId !== fence.runId || provenance.attemptId !== fence.attemptId ||
      provenance.generation !== fence.generation) throw new Error('BROWSER_REALITY_FENCE_MISMATCH');
  if (!Number.isFinite(Date.parse(provenance.capturedAt))) throw new Error('BROWSER_REALITY_CAPTURE_TIME_INVALID');
  if (!isObject(provenance.viewport) || !Number.isSafeInteger(provenance.viewport.width) ||
      !Number.isSafeInteger(provenance.viewport.height) || provenance.viewport.width < 1 ||
      provenance.viewport.height < 1 || provenance.viewport.width > 16384 ||
      provenance.viewport.height > 16384) throw new Error('BROWSER_REALITY_VIEWPORT_INVALID');
  if (typeof provenance.url !== 'string' || !/^https?:\/\//i.test(provenance.url) || provenance.url.length > 4096) {
    throw new Error('BROWSER_REALITY_URL_INVALID');
  }
  if (!SHA256.test(provenance.adapterDigest ?? '') || !SHA256.test(provenance.environmentDigest ?? '')) {
    throw new Error('BROWSER_REALITY_SOURCE_DIGEST_INVALID');
  }
}

function sameEvidence(entry, expected) {
  const evidence = entry?.input?.evidence;
  return entry?.kind === 'evidence' && evidence?.evidenceId === expected.evidenceId &&
    evidence.runId === expected.runId && evidence.projectId === expected.projectId &&
    evidence.missionId === expected.missionId && evidence.kind === 'observation' &&
    evidence.status === 'not_run' && evidence.subject?.type === 'browser_reality' &&
    evidence.subject?.id === expected.subjectId &&
    evidence.digests?.source === expected.sourceDigest &&
    evidence.digests?.artifact === expected.artifactDigest &&
    evidence.digests?.environment === expected.environmentDigest;
}

/**
 * Trusted Browser Run adapter boundary. The caller must supply exact session/tab/step
 * provenance and an immutable artifact store; model-authored values are not accepted
 * as a substitute. Every output remains an observation with status=not_run.
 */
export function createBrowserRealityEvidenceProducer({
  ledger, journal, artifactStore, assertFence, maxArtifactBytes = 5 * 1024 * 1024
} = {}) {
  if (!ledger || typeof ledger.append !== 'function' ||
      !journal || !Array.isArray(journal.entries) ||
      !artifactStore || typeof artifactStore.putImmutable !== 'function' ||
      typeof assertFence !== 'function' || !Number.isSafeInteger(maxArtifactBytes) ||
      maxArtifactBytes < 1 || maxArtifactBytes > 20 * 1024 * 1024) {
    throw new Error('BROWSER_REALITY_PRODUCER_DEPENDENCIES_INVALID');
  }

  return Object.freeze({
    async capture({ provenance, fence, artifacts } = {}) {
      validateProvenance(provenance, fence);
      if (!Array.isArray(artifacts) || artifacts.length < 1 || artifacts.length > TYPES.size) {
        throw new Error('BROWSER_REALITY_ARTIFACTS_INVALID');
      }
      const seen = new Set();
      const normalized = artifacts.map(item => {
        if (!isObject(item) || !TYPES.has(item.type) || seen.has(item.type)) throw new Error('BROWSER_REALITY_ARTIFACT_TYPE_INVALID');
        seen.add(item.type);
        const bytes = bytesOf(item.bytes);
        if (bytes.byteLength < 1 || bytes.byteLength > maxArtifactBytes) throw new Error('BROWSER_REALITY_ARTIFACT_SIZE_INVALID');
        if (typeof item.contentType !== 'string' || !/^[a-z0-9.+-]+\/[a-z0-9.+-]+$/i.test(item.contentType) || item.contentType.length > 120) {
          throw new Error('BROWSER_REALITY_CONTENT_TYPE_INVALID');
        }
        return { type: item.type, bytes, contentType: item.contentType, digest: sha256(bytes) };
      });

      await assertFence(fence);
      const captureSubject = 'br_' + sha256(canonical({
        projectId: provenance.projectId, missionId: provenance.missionId, runId: provenance.runId,
        attemptId: provenance.attemptId, generation: provenance.generation,
        browserSessionId: provenance.browserSessionId, tabId: provenance.tabId,
        stepId: provenance.stepId, capturedAt: provenance.capturedAt
      })).slice(0, 40);
      const results = [];
      for (const artifact of normalized) {
        const artifactId = captureSubject + '_' + artifact.type;
        const stored = await artifactStore.putImmutable({
          id: artifactId, bytes: artifact.bytes, contentType: artifact.contentType,
          digest: artifact.digest, metadata: {
            projectId: provenance.projectId, missionId: provenance.missionId,
            runId: provenance.runId, browserSessionId: provenance.browserSessionId,
            tabId: provenance.tabId, stepId: provenance.stepId, type: artifact.type
          }
        });
        if (!isObject(stored) || stored.id !== artifactId || stored.digest !== artifact.digest) {
          throw new Error('BROWSER_REALITY_ARTIFACT_STORE_BINDING_INVALID');
        }
        const sourceDigest = sha256(canonical({
          adapterDigest: provenance.adapterDigest, type: artifact.type,
          contentType: artifact.contentType, sessionId: provenance.browserSessionId,
          tabId: provenance.tabId, stepId: provenance.stepId
        }));
        const evidenceId = 'ev_' + sha256(canonical({
          captureSubject, type: artifact.type, artifactDigest: artifact.digest, sourceDigest
        })).slice(0, 48);
        const expected = {
          evidenceId, runId: provenance.runId, projectId: provenance.projectId,
          missionId: provenance.missionId, subjectId: captureSubject,
          sourceDigest, artifactDigest: artifact.digest,
          environmentDigest: provenance.environmentDigest
        };
        let entry = journal.entries.find(candidate => candidate?.input?.evidence?.evidenceId === evidenceId);
        if (entry) {
          if (!sameEvidence(entry, expected)) throw new Error('BROWSER_REALITY_IDEMPOTENCY_CONFLICT');
          results.push({ type: artifact.type, evidenceId, artifactId, digest: artifact.digest, receiptHash: entry.hash, status: 'not_run', reused: true });
          continue;
        }
        await assertFence(fence);
        const appended = await ledger.append({
          evidenceId, runId: provenance.runId, projectId: provenance.projectId,
          missionId: provenance.missionId, kind: 'observation', status: 'not_run',
          subjectType: 'browser_reality', subjectId: captureSubject,
          sourceDigest, artifactDigest: artifact.digest,
          environmentDigest: provenance.environmentDigest,
          references: [
            { kind: 'browser_session', id: provenance.browserSessionId },
            { kind: 'browser_tab', id: provenance.tabId },
            { kind: 'browser_step', id: provenance.stepId },
            { kind: 'browser_provenance', id: captureSubject, digest: sha256(canonical(provenance)) },
            { kind: 'browser_artifact', id: artifactId, digest: artifact.digest }
          ]
        });
        results.push({
          type: artifact.type, evidenceId, artifactId, digest: artifact.digest,
          receiptHash: appended.receipt?.hash ?? null, status: 'not_run', reused: false
        });
      }
      await assertFence(fence);
      return Object.freeze({
        status: 'observed_not_verified', subjectId: captureSubject,
        provenanceDigest: sha256(canonical(provenance)),
        artifactCount: results.length, artifacts: Object.freeze(results)
      });
    }
  });
}
