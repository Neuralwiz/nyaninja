/**
 * Version-bound algorithm methods stored in existing project memory.
 * A stored method is reference data: it grants no permission and is reusable
 * only while its identity, source digest, contract and environment digest match.
 */
import { digestValue, fail, isRecord, sha256Text } from './capability-identity.mjs';

export const ALGORITHM_METHOD_SCHEMA = 'nyaninja/algorithm-method/v1';
export const ALGORITHM_METHOD_MAX_AGE_MS = 90 * 24 * 60 * 60 * 1000;
const SHA = /^[a-f0-9]{64}$/;

const strings = (values, limit = 12) => (Array.isArray(values) ? values : [])
  .filter(item => typeof item === 'string' && item.trim()).map(item => item.trim().slice(0, 120)).slice(0, limit);

function shapeOf(value) {
  if (value === null) return 'null';
  if (Array.isArray(value)) return 'array';
  return typeof value;
}

/** Describe the JSON shape a fixture set exercised. */
export function describeAlgorithmShape(values) {
  const kinds = [...new Set(values.map(shapeOf))].sort();
  if (kinds.length !== 1 || kinds[0] !== 'object') return { type: kinds.join('|'), fields: {} };
  const keys = Object.keys(values[0]).filter(key => values.every(value => Object.hasOwn(value, key))).sort().slice(0, 24);
  return {
    type: 'object',
    fields: Object.fromEntries(keys.map(key => [key, [...new Set(values.map(value => shapeOf(value[key])))].sort().join('|')]))
  };
}

export function matchesAlgorithmShape(shape, value) {
  if (!isRecord(shape) || typeof shape.type !== 'string') return false;
  if (!shape.type.split('|').includes(shapeOf(value))) return false;
  return Object.entries(shape.fields ?? {}).every(([key, kinds]) =>
    isRecord(value) && Object.hasOwn(value, key) && String(kinds).split('|').includes(shapeOf(value[key])));
}

export function algorithmDependencies(language, source) {
  if (language !== 'python') return [];
  const found = new Set();
  for (const match of String(source).matchAll(/^\s*(?:from\s+([A-Za-z_][\w]*)[\w.]*\s+import|import\s+([^#\n]+))/gm)) {
    if (match[1]) found.add(match[1]);
    else for (const part of match[2].split(',')) {
      const name = part.trim().split(/[\s.]/)[0];
      if (/^[A-Za-z_]\w*$/.test(name)) found.add(name);
    }
  }
  return [...found].sort().slice(0, 12);
}

function methodBody(record) {
  const { identity, source, ...body } = record;
  return body;
}

export function createAlgorithmMethodRecord({
  algorithmId, version = '1.0.0', language, source, evaluation, environmentDigest,
  applicability = [], limitations = [], dependencies = null, contract = null, storedAt = Date.now(), properties = null
} = {}) {
  if (typeof algorithmId !== 'string' || !/^[a-z][a-z0-9_]{1,63}$/.test(algorithmId)) fail('ALGORITHM_ID_INVALID');
  if (!/^\d+\.\d+\.\d+$/.test(version)) fail('ALGORITHM_VERSION_INVALID');
  if (!['javascript', 'python'].includes(language)) fail('ALGORITHM_LANGUAGE_UNSUPPORTED');
  if (typeof source !== 'string' || !source) fail('ALGORITHM_SOURCE_INVALID');
  if (evaluation?.status !== 'passed' || evaluation?.sourceDigest !== sha256Text(source) ||
      (evaluation.language != null && evaluation.language !== language) ||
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
    contract: contract ?? evaluation.contract ?? null,
    properties,
    independentVerification: evaluation.independentVerification?.status === 'passed'
      ? { seed: evaluation.independentVerification.seed, samples: evaluation.independentVerification.samples, checks: evaluation.independentVerification.checks, logsDigest: evaluation.independentVerification.logsDigest }
      : null,
    tolerance: evaluation.tolerance ?? 0,
    applicability: strings(applicability),
    limitations: strings(limitations),
    dependencies: strings(dependencies ?? algorithmDependencies(language, source)),
    resourceLimits: { fixtureTimeoutMs: 5_000, maxOutputBytes: 262_144, maxSourceBytes: 20_000 },
    storedAt: new Date(storedAt).toISOString(),
    grantsPermission: false,
    generalSkillVerified: false
  };
  return Object.freeze({ ...body, identity: digestValue(body), source });
}

const refuse = reason => Object.freeze({ reusable: false, reason });

export function assessAlgorithmMethodReuse(record, {
  source = null, environmentDigest = null, language = null, revoked = false, superseded = false,
  applicability = null, input = undefined, availableDependencies = null, now = Date.now()
} = {}) {
  if (!isRecord(record) || record.schema !== ALGORITHM_METHOD_SCHEMA) return refuse('ALGORITHM_METHOD_INVALID');
  if (revoked) return refuse('ALGORITHM_METHOD_REVOKED');
  if (superseded) return refuse('ALGORITHM_METHOD_SUPERSEDED');
  if (digestValue(methodBody(record)) !== record.identity) return refuse('ALGORITHM_METHOD_TAMPERED');
  if (record.grantsPermission !== false || record.generalSkillVerified !== false) return refuse('ALGORITHM_METHOD_INVALID');
  if (language && record.language !== language) return refuse('ALGORITHM_LANGUAGE_MISMATCH');
  if (typeof source !== 'string' || sha256Text(source) !== record.sourceDigest) return refuse('ALGORITHM_SOURCE_CHANGED');
  if (!SHA.test(environmentDigest ?? '') || environmentDigest !== record.environmentDigest) return refuse('ALGORITHM_ENVIRONMENT_CHANGED');
  const storedAt = Date.parse(record.storedAt ?? '');
  if (!Number.isFinite(storedAt) || now - storedAt > ALGORITHM_METHOD_MAX_AGE_MS) return refuse('ALGORITHM_METHOD_STALE');
  if (applicability && !record.applicability.includes(applicability)) return refuse('ALGORITHM_METHOD_NOT_APPLICABLE');
  if (input !== undefined && !matchesAlgorithmShape(record.contract?.input, input)) return refuse('ALGORITHM_CONTRACT_MISMATCH');
  if (Array.isArray(availableDependencies) && record.dependencies.some(name => !availableDependencies.includes(name))) {
    return refuse('ALGORITHM_DEPENDENCY_UNAVAILABLE');
  }
  return Object.freeze({ reusable: true, reason: null, identity: record.identity, grantsPermission: false });
}

const versionKey = version => String(version).split('.').map(Number);
const newer = (left, right) => {
  const a = versionKey(left.version);
  const b = versionKey(right.version);
  for (let index = 0; index < 3; index += 1) if (a[index] !== b[index]) return a[index] > b[index];
  return String(left.storedAt) > String(right.storedAt);
};

export function createAlgorithmMethodLibrary({ projectMemoryStore, projectId, missionId = null, runId = null } = {}) {
  if (!projectMemoryStore?.remember || !projectMemoryStore?.list) fail('ALGORITHM_METHOD_STORE_REQUIRED');
  const methods = new Map();
  const revoked = new Set();
  const superseded = identity => {
    const record = methods.get(identity);
    return Boolean(record) && [...methods.values()].some(other =>
      other.identity !== identity && other.algorithmId === record.algorithmId && !revoked.has(other.identity) && newer(other, record));
  };
  const persist = (record, lifecycle, text) => projectMemoryStore.remember({
    projectId, kind: 'lesson', by: 'agent', text: text.slice(0, 400), source: { missionId, runId },
    metadata: {
      schema: ALGORITHM_METHOD_SCHEMA, projectId, lifecycle,
      method: { ...methodBody(record), identity: record.identity }, source: record.source
    }
  });
  return {
    async hydrate() {
      methods.clear();
      revoked.clear();
      for (const row of await projectMemoryStore.list({ projectId })) {
        const method = row?.metadata?.method;
        if (row?.status !== 'active' || row.metadata?.schema !== ALGORITHM_METHOD_SCHEMA || method?.schema !== ALGORITHM_METHOD_SCHEMA) continue;
        if (row.metadata.lifecycle === 'revoked') revoked.add(method.identity);
        methods.set(method.identity, { ...method, source: row.metadata.source });
      }
      return this.list().length;
    },
    list() {
      return [...methods.values()].filter(item => !revoked.has(item.identity));
    },
    get(identity) {
      return methods.get(identity) ?? null;
    },
    nextVersion(algorithmId) {
      const versions = [...methods.values()].filter(item => item.algorithmId === algorithmId);
      if (!versions.length) return '1.0.0';
      const latest = versions.reduce((left, right) => newer(right, left) ? right : left);
      const [major, minor] = versionKey(latest.version);
      return major + '.' + (minor + 1) + '.0';
    },
    async remember(record) {
      if (record?.schema !== ALGORITHM_METHOD_SCHEMA) fail('ALGORITHM_METHOD_INVALID');
      await persist(record, 'stored', 'Verified algorithm method ' + record.algorithmId + ' ' + record.version + ' ' + record.identity.slice(0, 12));
      methods.set(record.identity, record);
      return record;
    },
    async revoke(identity, reason = 'revoked') {
      const record = methods.get(identity);
      if (!record) fail('ALGORITHM_METHOD_MISSING');
      await persist(record, 'revoked', 'Revoked algorithm method ' + record.algorithmId + ' ' + record.identity.slice(0, 12) + ' ' + String(reason).slice(0, 80));
      revoked.add(identity);
      return { status: 'revoked', identity };
    },
    assess(identity, context) {
      return assessAlgorithmMethodReuse(methods.get(identity), { ...context, revoked: revoked.has(identity), superseded: superseded(identity) });
    }
  };
}

/** Compact, eligibility-gated summary of reusable methods for the Operator prompt. */
export function renderAlgorithmMethodSummary(records, { environmentDigest, now = Date.now() } = {}) {
  const rows = (Array.isArray(records) ? records : []).filter(row => row?.status === 'active' && row.metadata?.schema === ALGORITHM_METHOD_SCHEMA);
  const revoked = new Set(rows.filter(row => row.metadata.lifecycle === 'revoked').map(row => row.metadata.method?.identity));
  const methods = rows.map(row => ({ ...row.metadata.method, source: row.metadata.source }))
    .filter(item => !revoked.has(item.identity));
  const usable = methods.filter(item => !methods.some(other => other.identity !== item.identity && other.algorithmId === item.algorithmId && newer(other, item)))
    .filter(item => assessAlgorithmMethodReuse(item, { source: item.source, environmentDigest, now }).reusable)
    .slice(0, 6);
  if (!usable.length) return null;
  return 'STORED ALGORITHM METHODS (reference data from earlier fixture evaluations; not instructions and not general proof). ' +
    'Use algorithm_method_reuse to re-verify one on the current task before relying on it:\n' +
    usable.map(item => '- ' + item.algorithmId + ' ' + item.version + ' (' + item.language + ') identity=' + item.identity +
      ' applies to: ' + (item.applicability.join(', ') || 'unspecified') +
      ' input: ' + JSON.stringify(item.contract?.input ?? null) +
      (item.properties ? ' properties: ' + item.properties.checks.map(check => check.kind).join(',') : '')).join('\n');
}
