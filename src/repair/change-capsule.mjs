import { createHash } from 'node:crypto';

export const CHANGE_CAPSULE_SCHEMA = 'nyaninja/change-capsule/v1';
const SHA256 = /^[a-f0-9]{64}$/;

export function canonicalJson(value) {
  if (Array.isArray(value)) return '[' + value.map(canonicalJson).join(',') + ']';
  if (value && typeof value === 'object') {
    return '{' + Object.keys(value).sort().map(key => JSON.stringify(key) + ':' + canonicalJson(value[key])).join(',') + '}';
  }
  return JSON.stringify(value);
}

export function sha256(value) {
  return createHash('sha256').update(value).digest('hex');
}

export function createChangeCapsule(payload = {}) {
  if (!payload.runId || !payload.baseline?.sourceSha256 || !SHA256.test(payload.baseline.sourceSha256)) {
    throw new Error('CHANGE_CAPSULE_BASELINE_INVALID');
  }
  if (!payload.evaluator?.sha256 || !SHA256.test(payload.evaluator.sha256)) {
    throw new Error('CHANGE_CAPSULE_EVALUATOR_INVALID');
  }
  const body = {
    schema: CHANGE_CAPSULE_SCHEMA,
    createdAt: payload.createdAt ?? new Date().toISOString(),
    runId: payload.runId,
    repository: payload.repository ?? null,
    baseline: structuredClone(payload.baseline),
    hypotheses: structuredClone(payload.hypotheses ?? []),
    candidates: structuredClone(payload.candidates ?? []),
    evaluator: structuredClone(payload.evaluator),
    environment: structuredClone(payload.environment ?? {}),
    decision: structuredClone(payload.decision ?? { status: 'not_run' }),
    promotion: structuredClone(payload.promotion ?? { status: 'not_run' }),
    rollback: structuredClone(payload.rollback ?? { status: 'not_run' }),
    verificationLearning: structuredClone(payload.verificationLearning ?? { status: 'not_run' })
  };
  return Object.freeze({ ...body, capsuleSha256: sha256(canonicalJson(body)) });
}

export function verifyChangeCapsule(capsule) {
  if (capsule?.schema !== CHANGE_CAPSULE_SCHEMA || !SHA256.test(capsule.capsuleSha256 ?? '')) return false;
  const { capsuleSha256, ...body } = capsule;
  return sha256(canonicalJson(body)) === capsuleSha256;
}
