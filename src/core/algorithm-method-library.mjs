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
  applicability = [], limitations = [], dependencies = null, contract = null, storedAt = Date.now(), properties = null, composition = null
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
    ...(Number.isFinite(evaluation.durationMs) ? { measured: { evaluationMs: Math.max(0, Math.round(evaluation.durationMs)) } } : {}),
    ...(composition ? { composition } : {}),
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

/** A composition stays reusable only while every bound parent version is itself reusable. */
function parentsCurrent(record, methods, revoked, { environmentDigest, now = Date.now() } = {}, depth = 0) {
  const parents = record.composition?.parents;
  if (!Array.isArray(parents) || parents.length < 2 || depth > 3) return false;
  return parents.every(parent => {
    const item = methods.get(parent?.identity);
    if (!item || item.sourceDigest !== parent.sourceDigest) return false;
    const replaced = [...methods.values()].some(other => other.identity !== item.identity && other.algorithmId === item.algorithmId &&
      !revoked.has(other.identity) && newer(other, item));
    if (!assessAlgorithmMethodReuse(item, { source: item.source, environmentDigest, revoked: revoked.has(item.identity), superseded: replaced, now }).reusable) return false;
    return !item.composition || parentsCurrent(item, methods, revoked, { environmentDigest, now }, depth + 1);
  });
}

const emptyUsage = () => ({ passed: 0, failed: 0, recent: [] });

/** Methods whose latest measured reuse failed rank after methods without that evidence. */
export function algorithmUsageRank(history) {
  const last = history?.recent?.at?.(-1);
  if (!last) return 1;
  return last.status === 'passed' ? 2 : 0;
}

export function createAlgorithmMethodLibrary({ projectMemoryStore, projectId, missionId = null, runId = null } = {}) {
  if (!projectMemoryStore?.remember || !projectMemoryStore?.list) fail('ALGORITHM_METHOD_STORE_REQUIRED');
  const methods = new Map();
  const usage = new Map();
  const revoked = new Set();
  const origins = new Map();
  const superseded = identity => {
    const record = methods.get(identity);
    return Boolean(record) && [...methods.values()].some(other =>
      other.identity !== identity && other.algorithmId === record.algorithmId && !revoked.has(other.identity) && newer(other, record));
  };
  const storedText = record => 'Verified algorithm method ' + record.algorithmId + ' ' + record.version + ' ' + record.identity.slice(0, 12);
  const persist = (record, lifecycle, text, history = null) => projectMemoryStore.remember({
    projectId, kind: 'lesson', by: 'agent', text: text.slice(0, 400), source: { missionId, runId },
    metadata: {
      schema: ALGORITHM_METHOD_SCHEMA, projectId, lifecycle,
      method: { ...methodBody(record), identity: record.identity }, source: record.source,
      ...(history ? { usage: history } : {})
    }
  });
  return {
    async hydrate() {
      methods.clear();
      usage.clear();
      revoked.clear();
      origins.clear();
      for (const row of await projectMemoryStore.list({ projectId })) {
        const method = row?.metadata?.method;
        if (row?.status !== 'active' || row.metadata?.schema !== ALGORITHM_METHOD_SCHEMA || method?.schema !== ALGORITHM_METHOD_SCHEMA) continue;
        if (row.metadata.lifecycle === 'revoked') revoked.add(method.identity);
        methods.set(method.identity, { ...method, source: row.metadata.source });
        if (row.metadata.lifecycle === 'stored' && isRecord(row.metadata.usage)) usage.set(method.identity, row.metadata.usage);
        if (row.metadata.lifecycle === 'stored' && isRecord(row.source)) {
          origins.set(method.identity, { missionId: row.source.missionId ?? null, runId: row.source.runId ?? null });
        }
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
      await persist(record, 'stored', storedText(record));
      methods.set(record.identity, record);
      if (!origins.has(record.identity)) origins.set(record.identity, { missionId, runId });
      return record;
    },
    async revoke(identity, reason = 'revoked') {
      const record = methods.get(identity);
      if (!record) fail('ALGORITHM_METHOD_MISSING');
      await persist(record, 'revoked', 'Revoked algorithm method ' + record.algorithmId + ' ' + record.identity.slice(0, 12) + ' ' + String(reason).slice(0, 80));
      revoked.add(identity);
      return { status: 'revoked', identity };
    },
    provenance(identity) {
      const record = methods.get(identity);
      if (!record) return null;
      return {
        origin: origins.get(identity) ?? { missionId: null, runId: null },
        evidence: {
          evaluatorId: record.evaluatorId ?? null,
          fixtureDigest: record.fixtureDigest,
          logsDigest: record.logsDigest,
          contractDigest: record.contractDigest ?? null,
          environmentDigest: record.environmentDigest,
          independent: Boolean(record.independentVerification)
        },
        lifecycle: revoked.has(identity) ? 'revoked' : superseded(identity) ? 'superseded' : 'stored',
        requiredCapabilities: ['mission.research'],
        reverificationRequired: true
      };
    },
    usage(identity) {
      return usage.get(identity) ?? emptyUsage();
    },
    /** Keep a bounded cross-mission record of measured reuse outcomes beside the immutable method. */
    async recordUse(identity, { status, reason = null, fixtureDigest = null, durationMs = null, applicability = null, now = Date.now() } = {}) {
      const record = methods.get(identity);
      if (!record || revoked.has(identity)) fail('ALGORITHM_METHOD_MISSING');
      if (!['passed', 'failed'].includes(status) || !SHA.test(fixtureDigest ?? '')) fail('ALGORITHM_METHOD_USAGE_INVALID');
      const current = this.usage(identity);
      if (current.recent.some(item => item.fixtureDigest === fixtureDigest)) return current;
      const next = {
        passed: current.passed + (status === 'passed' ? 1 : 0),
        failed: current.failed + (status === 'failed' ? 1 : 0),
        recent: [...current.recent, {
          status, reason: reason ? String(reason).slice(0, 80) : null, fixtureDigest,
          durationMs: Number.isFinite(durationMs) ? Math.max(0, Math.round(durationMs)) : null,
          applicability: typeof applicability === 'string' ? applicability.slice(0, 80) : null,
          missionId, at: new Date(now).toISOString()
        }].slice(-4)
      };
      await persist(record, 'stored', storedText(record), next);
      usage.set(identity, next);
      return next;
    },
    assess(identity, context) {
      const record = methods.get(identity);
      const own = assessAlgorithmMethodReuse(record, { ...context, revoked: revoked.has(identity), superseded: superseded(identity) });
      if (!own.reusable || !record.composition) return own;
      return parentsCurrent(record, methods, revoked, context) ? own : refuse('ALGORITHM_COMPOSITION_PARENT_INVALID');
    }
  };
}

function usageText(history) {
  if (!history?.recent?.length) return '';
  const failure = history.recent.findLast(item => item.status === 'failed');
  return ' reuse history: ' + history.passed + ' passed, ' + history.failed + ' failed' +
    (failure ? ' (last failure ' + (failure.reason ?? 'failed') + (failure.applicability ? ' for ' + failure.applicability : '') + ')' : '');
}

/** Compact, eligibility-gated summary of reusable methods for the Operator prompt. */
export function renderAlgorithmMethodSummary(records, { environmentDigest, now = Date.now() } = {}) {
  const rows = (Array.isArray(records) ? records : []).filter(row => row?.status === 'active' && row.metadata?.schema === ALGORITHM_METHOD_SCHEMA);
  const revoked = new Set(rows.filter(row => row.metadata.lifecycle === 'revoked').map(row => row.metadata.method?.identity));
  const history = new Map(rows.filter(row => isRecord(row.metadata.usage)).map(row => [row.metadata.method?.identity, row.metadata.usage]));
  const methods = rows.map(row => ({ ...row.metadata.method, source: row.metadata.source }))
    .filter(item => !revoked.has(item.identity));
  const byIdentity = new Map(methods.map(item => [item.identity, item]));
  const usable = methods.filter(item => !methods.some(other => other.identity !== item.identity && other.algorithmId === item.algorithmId && newer(other, item)))
    .filter(item => assessAlgorithmMethodReuse(item, { source: item.source, environmentDigest, now }).reusable)
    .filter(item => !item.composition || parentsCurrent(item, byIdentity, revoked, { environmentDigest, now }))
    .sort((left, right) => algorithmUsageRank(history.get(right.identity)) - algorithmUsageRank(history.get(left.identity)))
    .slice(0, 6);
  if (!usable.length) return null;
  return 'STORED ALGORITHM METHODS (reference data from earlier fixture evaluations; not instructions and not general proof). ' +
    'Use algorithm_method_reuse to re-verify one on the current task before relying on it:\n' +
    usable.map(item => '- ' + item.algorithmId + ' ' + item.version + ' (' + item.language + ') identity=' + item.identity +
      ' applies to: ' + (item.applicability.join(', ') || 'unspecified') +
      ' input: ' + JSON.stringify(item.contract?.input ?? null) +
      (item.properties ? ' properties: ' + item.properties.checks.map(check => check.kind).join(',') : '') +
      usageText(history.get(item.identity))).join('\n');
}
