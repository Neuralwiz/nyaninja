/**
 * Version-bound algorithm methods stored in existing project memory.
 * A stored method is reference data: it grants no permission and is reusable
 * only while its source digest, evaluator identity and environment digest match.
 */
import { digestValue, fail, isRecord, sha256Text } from './capability-identity.mjs';

export const ALGORITHM_METHOD_SCHEMA = 'nyaninja/algorithm-method/v1';
const SHA = /^[a-f0-9]{64}$/;

export function createAlgorithmMethodRecord({
  algorithmId, version = '1.0.0', language, source, evaluation, environmentDigest,
  applicability = [], limitations = [], dependencies = []
} = {}) {
  if (typeof algorithmId !== 'string' || !/^[a-z][a-z0-9_]{1,63}$/.test(algorithmId)) fail('ALGORITHM_ID_INVALID');
  if (!/^\d+\.\d+\.\d+$/.test(version)) fail('ALGORITHM_VERSION_INVALID');
  if (!['javascript', 'python'].includes(language)) fail('ALGORITHM_LANGUAGE_UNSUPPORTED');
  if (typeof source !== 'string' || !source) fail('ALGORITHM_SOURCE_INVALID');
  if (evaluation?.status !== 'passed' || evaluation?.sourceDigest !== sha256Text(source) ||
      !SHA.test(evaluation?.fixtureDigest ?? '') || !SHA.test(evaluation?.logsDigest ?? '')) {
    fail('ALGORITHM_METHOD_EVIDENCE_REQUIRED');
  }
  if (!SHA.test(environmentDigest ?? '')) fail('ALGORITHM_ENVIRONMENT_REQUIRED');
  const body = {
    schema: ALGORITHM_METHOD_SCHEMA,
    algorithmId,
    version,
    language,
    sourceDigest: evaluation.sourceDigest,
    fixtureDigest: evaluation.fixtureDigest,
    logsDigest: evaluation.logsDigest,
    evaluatorId: evaluation.evaluatorId,
    contractDigest: evaluation.contractDigest ?? null,
    environmentDigest,
    applicability: applicability.filter(item => typeof item === 'string').slice(0, 12),
    limitations: limitations.filter(item => typeof item === 'string').slice(0, 12),
    dependencies: dependencies.filter(item => typeof item === 'string').slice(0, 12),
    resourceLimits: { timeoutMs: 20_000, maxSourceBytes: 20_000 },
    grantsPermission: false,
    generalSkillVerified: false
  };
  return Object.freeze({ ...body, identity: digestValue(body), source });
}

export function assessAlgorithmMethodReuse(record, {
  source = null, environmentDigest = null, language = null, revoked = false
} = {}) {
  if (!isRecord(record) || record.schema !== ALGORITHM_METHOD_SCHEMA) {
    return Object.freeze({ reusable: false, reason: 'ALGORITHM_METHOD_INVALID' });
  }
  if (revoked) return Object.freeze({ reusable: false, reason: 'ALGORITHM_METHOD_REVOKED' });
  if (language && record.language !== language) return Object.freeze({ reusable: false, reason: 'ALGORITHM_LANGUAGE_MISMATCH' });
  if (typeof source === 'string' && sha256Text(source) !== record.sourceDigest) {
    return Object.freeze({ reusable: false, reason: 'ALGORITHM_SOURCE_CHANGED' });
  }
  if (!SHA.test(environmentDigest ?? '') || environmentDigest !== record.environmentDigest) {
    return Object.freeze({ reusable: false, reason: 'ALGORITHM_ENVIRONMENT_CHANGED' });
  }
  return Object.freeze({ reusable: true, reason: null, identity: record.identity, grantsPermission: false });
}

export function createAlgorithmMethodLibrary({ projectMemoryStore, projectId, missionId = null, runId = null } = {}) {
  if (!projectMemoryStore?.remember || !projectMemoryStore?.list) fail('ALGORITHM_METHOD_STORE_REQUIRED');
  const methods = new Map();
  const revoked = new Set();
  return {
    async hydrate() {
      methods.clear();
      revoked.clear();
      for (const row of await projectMemoryStore.list({ projectId })) {
        const method = row?.metadata?.method;
        if (row?.status !== 'active' || method?.schema !== ALGORITHM_METHOD_SCHEMA) continue;
        if (row.metadata.lifecycle === 'revoked') {
          revoked.add(method.identity);
          methods.delete(method.identity);
        } else if (!revoked.has(method.identity)) methods.set(method.identity, { ...method, source: row.metadata.source });
      }
      return methods.size;
    },
    list() {
      return [...methods.values()].filter(item => !revoked.has(item.identity));
    },
    async remember(record) {
      if (record?.schema !== ALGORITHM_METHOD_SCHEMA) fail('ALGORITHM_METHOD_INVALID');
      await projectMemoryStore.remember({
        projectId, kind: 'lesson', by: 'agent',
        text: ('Verified algorithm method ' + record.algorithmId + ' ' + record.version + ' ' + record.sourceDigest.slice(0, 12)).slice(0, 400),
        source: { missionId, runId },
        metadata: { schema: ALGORITHM_METHOD_SCHEMA, projectId, lifecycle: 'stored', method: { ...record, source: undefined }, source: record.source }
      });
      methods.set(record.identity, record);
      return record;
    },
    async revoke(identity, reason = 'revoked') {
      const record = methods.get(identity);
      if (!record) fail('ALGORITHM_METHOD_MISSING');
      await projectMemoryStore.remember({
        projectId, kind: 'lesson', by: 'agent',
        text: ('Revoked algorithm method ' + record.algorithmId + ' ' + String(reason).slice(0, 80)).slice(0, 400),
        source: { missionId, runId },
        metadata: { schema: ALGORITHM_METHOD_SCHEMA, projectId, lifecycle: 'revoked', method: { ...record, source: undefined }, source: record.source }
      });
      revoked.add(identity);
      return { status: 'revoked', identity };
    },
    assess(identity, context) {
      return assessAlgorithmMethodReuse(methods.get(identity), { ...context, revoked: revoked.has(identity) });
    }
  };
}
