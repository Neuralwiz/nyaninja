import { createHash } from 'node:crypto';

export const CHANGE_CAPSULE_SCHEMA_V1 = 'nyaninja/change-capsule/v1';
export const CHANGE_CAPSULE_SCHEMA = 'nyaninja/change-capsule/v2';
const SHA256 = /^[a-f0-9]{64}$/;
const SOURCE_COMMIT = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/;

/** Strict deterministic JSON for evidence digests; never silently omit or coerce values. */
export function canonicalJson(value) {
  const seen = new Set();
  const encode = (item, path) => {
    if (item === null) return 'null';
    if (typeof item === 'string' || typeof item === 'boolean') return JSON.stringify(item);
    if (typeof item === 'number') {
      if (!Number.isFinite(item)) throw new Error('CHANGE_CAPSULE_CANONICAL_NUMBER_INVALID:' + path);
      return Object.is(item, -0) ? '0' : JSON.stringify(item);
    }
    if (typeof item !== 'object') throw new Error('CHANGE_CAPSULE_CANONICAL_VALUE_INVALID:' + path);
    if (seen.has(item)) throw new Error('CHANGE_CAPSULE_CANONICAL_CYCLE:' + path);
    seen.add(item);
    try {
      if (Array.isArray(item)) {
        if (Object.getPrototypeOf(item) !== Array.prototype) throw new Error('CHANGE_CAPSULE_CANONICAL_PROTOTYPE_INVALID:' + path);
        const keys = Reflect.ownKeys(item).filter(key => key !== 'length');
        if (keys.some(key => typeof key !== 'string') || keys.length !== item.length ||
            keys.some((key, index) => key !== String(index))) {
          throw new Error('CHANGE_CAPSULE_CANONICAL_ARRAY_INVALID:' + path);
        }
        const values = [];
        for (let index = 0; index < item.length; index++) {
          const descriptor = Object.getOwnPropertyDescriptor(item, String(index));
          if (!descriptor || !Object.hasOwn(descriptor, 'value') || !descriptor.enumerable) {
            throw new Error('CHANGE_CAPSULE_CANONICAL_ACCESSOR:' + path + '[' + index + ']');
          }
          values.push(encode(descriptor.value, path + '[' + index + ']'));
        }
        return '[' + values.join(',') + ']';
      }
      const prototype = Object.getPrototypeOf(item);
      if (prototype !== Object.prototype && prototype !== null) {
        throw new Error('CHANGE_CAPSULE_CANONICAL_PROTOTYPE_INVALID:' + path);
      }
      const ownKeys = Reflect.ownKeys(item);
      if (ownKeys.some(key => typeof key !== 'string')) {
        throw new Error('CHANGE_CAPSULE_CANONICAL_SYMBOL_KEY:' + path);
      }
      const fields = [];
      for (const key of ownKeys.sort()) {
        const descriptor = Object.getOwnPropertyDescriptor(item, key);
        if (!descriptor || !Object.hasOwn(descriptor, 'value') || !descriptor.enumerable) {
          throw new Error('CHANGE_CAPSULE_CANONICAL_ACCESSOR:' + path + '.' + key);
        }
        fields.push(JSON.stringify(key) + ':' + encode(descriptor.value, path + '.' + key));
      }
      return '{' + fields.join(',') + '}';
    } finally {
      seen.delete(item);
    }
  };
  return encode(value, 'root');
}

export function sha256(value) {
  return createHash('sha256').update(value).digest('hex');
}

function isValidFailureEvidence(failureEvidence) {
  return failureEvidence === null || (
    failureEvidence !== undefined &&
    failureEvidence !== null &&
    typeof failureEvidence === 'object' &&
    !Array.isArray(failureEvidence) &&
    (Object.getPrototypeOf(failureEvidence) === Object.prototype || Object.getPrototypeOf(failureEvidence) === null) &&
    failureEvidence.source === 'gameplay' &&
    SHA256.test(failureEvidence.artifactDigest ?? '') &&
    Array.isArray(failureEvidence.mechanics) &&
    failureEvidence.mechanics.length <= 8 &&
    failureEvidence.mechanics.every(item =>
      item && typeof item === 'object' && !Array.isArray(item) &&
      ['movement','combat','collision','progression','score','restart'].includes(item.mechanic) &&
      ['passed','failed','not_run'].includes(item.status)
    )
  );
}

export function createChangeCapsule(payload = {}) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload) ||
      (Object.getPrototypeOf(payload) !== Object.prototype && Object.getPrototypeOf(payload) !== null)) {
    throw new Error('CHANGE_CAPSULE_PAYLOAD_INVALID');
  }
  canonicalJson(payload);
  if (!payload.runId || !payload.baseline?.sourceSha256 || !SHA256.test(payload.baseline.sourceSha256)) {
    throw new Error('CHANGE_CAPSULE_BASELINE_INVALID');
  }
  if (!payload.evaluator?.sha256 || !SHA256.test(payload.evaluator.sha256)) {
    throw new Error('CHANGE_CAPSULE_EVALUATOR_INVALID');
  }
  const sourceCommitSha = payload.sourceCommitSha ?? payload.identity?.sourceCommitSha ?? null;
  if (sourceCommitSha !== null && (typeof sourceCommitSha !== 'string' || !SOURCE_COMMIT.test(sourceCommitSha))) {
    throw new Error('CHANGE_CAPSULE_SOURCE_COMMIT_INVALID');
  }
  const workspaceRevision = payload.workspaceRevision ?? payload.identity?.workspaceRevision ?? null;
  if (workspaceRevision !== null && (!Number.isSafeInteger(workspaceRevision) || workspaceRevision < 0)) {
    throw new Error('CHANGE_CAPSULE_WORKSPACE_REVISION_INVALID');
  }
  const failureEvidence = payload.failureEvidence ?? null;
  if (!isValidFailureEvidence(failureEvidence)) {
    throw new Error('CHANGE_CAPSULE_FAILURE_EVIDENCE_INVALID');
  }
  const body = {
    schema: CHANGE_CAPSULE_SCHEMA,
    failureEvidence: failureEvidence ? structuredClone(failureEvidence) : null,
    createdAt: payload.createdAt ?? new Date().toISOString(),
    runId: payload.runId,
    identity: {
      projectId: payload.projectId ?? payload.identity?.projectId ?? null,
      missionId: payload.missionId ?? payload.identity?.missionId ?? null,
      repository: payload.repository ?? payload.identity?.repository ?? null,
      sourceCommitSha,
      workspaceRevision
    },
    repository: payload.repository ?? null,
    baseline: structuredClone(payload.baseline),
    hypotheses: structuredClone(payload.hypotheses ?? []),
    candidates: structuredClone(payload.candidates ?? []),
    evaluator: structuredClone(payload.evaluator),
    provenance: structuredClone(payload.provenance ?? {
      producer: 'nyaninja/repair-agent',
      version: null,
      modelProvider: payload.modelProvider ?? null,
      modelId: payload.modelId ?? null
    }),
    environment: structuredClone(payload.environment ?? {}),
    execution: structuredClone(payload.execution ?? {
      status: (payload.candidates ?? []).some(candidate => candidate?.evaluation?.status === 'completed')
        ? 'completed' : (payload.candidates?.length ? 'unknown' : 'not_run'),
      executorId: payload.environment?.execution ?? null,
      sandbox: payload.environment?.sandbox ?? null,
      sourceSnapshotSha256: payload.baseline.sourceSha256
    }),
    verification: structuredClone(payload.verification ?? {
      status: payload.decision?.status === 'candidate_selected_pending_review' ? 'candidate_evaluated'
        : (payload.candidates ?? []).some(candidate => candidate?.evaluation?.status === 'completed') ? 'evaluated_no_candidate' : 'not_run',
      evaluatorId: payload.evaluator.id,
      evaluatorSha256: payload.evaluator.sha256,
      independent: false,
      verifierId: null,
      evidence: (payload.candidates ?? []).map(candidate => ({
        candidateId: candidate?.id ?? null,
        status: candidate?.evaluation?.status ?? 'not_run',
        exitCode: Number.isInteger(candidate?.evaluation?.exitCode) ? candidate.evaluation.exitCode : null,
        testsPassed: candidate?.evaluation?.testsPassed === true,
        evaluatorSha256: candidate?.evaluation?.evaluatorSha256 ?? null,
        artifactDigest: candidate?.evaluation?.artifactDigest ?? null,
        logsDigest: candidate?.evaluation?.logsDigest ?? null
      }))
    }),
    lineage: structuredClone(payload.lineage ?? {
      parentCapsuleSha256: null,
      attemptCapsuleSha256: null,
      repairLoopDigest: null,
      attemptCount: 0
    }),
    decision: structuredClone(payload.decision ?? { status: 'not_run' }),
    promotion: structuredClone(payload.promotion ?? { status: 'not_run' }),
    rollback: structuredClone(payload.rollback ?? { status: 'not_run' }),
    verificationLearning: structuredClone(payload.verificationLearning ?? { status: 'not_run' }),
    integrity: {
      algorithm: 'sha256',
      canonicalization: 'nyaninja/canonical-json/v1',
      scope: 'all-capsule-fields-except-capsuleSha256'
    }
  };
  return Object.freeze({ ...body, capsuleSha256: sha256(canonicalJson(body)) });
}

/** Digest integrity is not signer authenticity; signed proof bundles provide the detached signature layer. */
export function verifyChangeCapsule(capsule) {
  try {
    if (!capsule || Object.getPrototypeOf(capsule) !== Object.prototype) return false;
    const keys = Reflect.ownKeys(capsule);
    if (keys.some(key => typeof key !== 'string')) return false;
    const schema = Object.getOwnPropertyDescriptor(capsule, 'schema');
    const digest = Object.getOwnPropertyDescriptor(capsule, 'capsuleSha256');
    if (!schema || !Object.hasOwn(schema, 'value') || !schema.enumerable ||
        ![CHANGE_CAPSULE_SCHEMA_V1, CHANGE_CAPSULE_SCHEMA].includes(schema.value) ||
        !digest || !Object.hasOwn(digest, 'value') || !digest.enumerable ||
        typeof digest.value !== 'string' || !SHA256.test(digest.value)) return false;
    const body = Object.create(null);
    for (const key of keys) {
      if (key === 'capsuleSha256') continue;
      const descriptor = Object.getOwnPropertyDescriptor(capsule, key);
      if (!descriptor || !Object.hasOwn(descriptor, 'value') || !descriptor.enumerable) return false;
      body[key] = descriptor.value;
    }
    const canonical = canonicalJson(body);
    if (schema.value === CHANGE_CAPSULE_SCHEMA) {
      const isRecord = value => value !== null && typeof value === 'object' &&
        !Array.isArray(value) &&
        (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null);
      if (!isValidFailureEvidence(body.failureEvidence ?? null) ||
          !isRecord(body.integrity) ||
          body.integrity.algorithm !== 'sha256' ||
          body.integrity.canonicalization !== 'nyaninja/canonical-json/v1' ||
          body.integrity.scope !== 'all-capsule-fields-except-capsuleSha256' ||
          !isRecord(body.identity) || !isRecord(body.execution) ||
          !isRecord(body.verification) || !isRecord(body.lineage)) return false;
    }
    return sha256(canonical) === digest.value;
  } catch {
    return false;
  }
}
