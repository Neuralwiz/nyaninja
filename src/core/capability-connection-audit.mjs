/**
 * Deterministic audit of claimed capability-graph connections against source
 * and optional runtime receipts. A descriptive evidence string is not a runtime
 * connection until stronger evidence exists. This grants no authority.
 */
import { createHash } from 'node:crypto';

export const CAPABILITY_CONNECTION_AUDIT_SCHEMA = 'nyaninja/capability-connection-audit/v1';
const SHA256 = /^[a-f0-9]{64}$/;
const LEVELS = Object.freeze([
  'descriptive_only',
  'source_present',
  'imported',
  'registered',
  'reachable',
  'executed',
  'consumed',
  'independently_verified'
]);
function canonicalJson(value) {
  if (Array.isArray(value)) return '[' + value.map(canonicalJson).join(',') + ']';
  if (value && typeof value === 'object') {
    return '{' + Object.keys(value).filter(key => value[key] !== undefined).sort()
      .map(key => JSON.stringify(key) + ':' + canonicalJson(value[key])).join(',') + '}';
  }
  return JSON.stringify(value ?? null);
}
const digest = value => createHash('sha256').update(canonicalJson(value)).digest('hex');
const fail = code => { throw new Error(code); };
const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);

function normalizeFiles(files) {
  if (!Array.isArray(files) || files.length < 1 || files.length > 400) fail('CAPABILITY_AUDIT_FILES_INVALID');
  return files.map(file => {
    if (!isRecord(file) || typeof file.path !== 'string' || !file.path || file.path.length > 240 ||
        typeof file.content !== 'string') {
      fail('CAPABILITY_AUDIT_FILE_INVALID');
    }
    if (file.path.startsWith('/') || file.path.includes('\\') || file.path.split('/').includes('..')) {
      fail('CAPABILITY_AUDIT_PATH_DENIED');
    }
    const sha256 = createHash('sha256').update(file.content).digest('hex');
    if (file.sha256 && file.sha256 !== sha256) fail('CAPABILITY_AUDIT_FILE_HASH_MISMATCH');
    return { path: file.path, content: file.content, sha256 };
  });
}

function evidencePresent(evidence, files) {
  if (typeof evidence !== 'string' || !evidence.trim()) return { present: false, path: null };
  const needle = evidence.trim();
  const hit = files.find(file => file.content.includes(needle));
  return hit ? { present: true, path: hit.path } : { present: false, path: null };
}

function highestLevel(flags) {
  if (flags.independentlyVerified) return 'independently_verified';
  if (flags.consumed) return 'consumed';
  if (flags.executed) return 'executed';
  if (flags.reachable) return 'reachable';
  if (flags.registered) return 'registered';
  if (flags.imported) return 'imported';
  if (flags.sourcePresent) return 'source_present';
  return 'descriptive_only';
}

function endpointName(value) {
  if (typeof value === 'string' && value.trim()) return value.trim();
  if (isRecord(value) && typeof value.capability === 'string' && value.capability.trim()) return value.capability.trim();
  return null;
}

function receiptBound(receipt, endpoint, sourceRevision) {
  if (!isRecord(receipt) || receipt.status !== 'ok' || typeof receipt.name !== 'string' || !endpoint) return false;
  if (receipt.name !== endpoint) return false;
  if (sourceRevision && receipt.sourceRevision !== sourceRevision) return false;
  return true;
}

function classifyConnection(connection, files, sourceRevision = null) {
  const from = endpointName(connection.from);
  const to = endpointName(connection.to);
  const evidence = typeof connection.evidence === 'string' ? connection.evidence : '';
  const observed = evidencePresent(evidence, files);
  const imported = evidencePresent(connection.importEvidence, files);
  const registered = evidencePresent(connection.registrationEvidence, files);
  const reachable = evidencePresent(connection.entrypointEvidence, files);
  const sourceBound = observed.present && imported.present && registered.present && reachable.present;
  const executed = sourceBound && receiptBound(connection.executionReceipt, from, sourceRevision);
  const consumedOutput = typeof connection.executionReceipt?.outputDigest === 'string' &&
    connection.executionReceipt.outputDigest === connection.consumerReceipt?.inputDigest;
  const consumed = executed && connection.consumedByNext === true &&
    receiptBound(connection.consumerReceipt, to, sourceRevision) && consumedOutput;
  const independentlyVerified = consumed && connection.independentVerification === 'passed' &&
    typeof connection.independentVerifierId === 'string' && connection.independentVerifierId &&
    typeof connection.constructorId === 'string' && connection.constructorId &&
    connection.independentVerifierId !== connection.constructorId;
  const flags = {
    sourcePresent: observed.present,
    imported: imported.present,
    registered: registered.present,
    reachable: reachable.present,
    executed,
    consumed,
    independentlyVerified
  };
  const connectionLevel = highestLevel(flags);
  return {
    from,
    to,
    evidence,
    sourcePresent: observed.present,
    sourcePath: observed.path,
    importPresent: imported.present,
    registrationPresent: registered.present,
    reachableFromEntrypoint: reachable.present,
    executed,
    consumed,
    independentlyVerified,
    connectionLevel,
    productionConnected: independentlyVerified === true,
    status: observed.present ? connectionLevel : 'descriptive_only'
  };
}

export function auditCapabilityConnections({
  connections,
  sourceFiles,
  sourceRevision = null,
  expectedRevision = null
} = {}) {
  if (expectedRevision && sourceRevision && expectedRevision !== sourceRevision) {
    return Object.freeze({
      schema: CAPABILITY_CONNECTION_AUDIT_SCHEMA,
      status: 'failed',
      reason: 'STALE_SOURCE_REVISION',
      sourceRevision,
      expectedRevision,
      connections: Object.freeze([]),
      authority: 'observation_only',
      grantsPermission: false
    });
  }
  if (!Array.isArray(connections) || connections.length < 1 || connections.length > 128) {
    fail('CAPABILITY_AUDIT_CONNECTIONS_INVALID');
  }
  const files = normalizeFiles(sourceFiles);
  const rows = connections.map((connection, index) => {
    if (!isRecord(connection)) fail('CAPABILITY_AUDIT_CONNECTION_INVALID');
    const classified = classifyConnection(connection, files, sourceRevision);
    return Object.freeze({
      index,
      ...classified
    });
  });
  const present = rows.filter(row => row.sourcePresent).length;
  const productionConnected = rows.filter(row => row.productionConnected).length;
  const body = {
    schema: CAPABILITY_CONNECTION_AUDIT_SCHEMA,
    status: 'completed',
    sourceRevision: sourceRevision ?? null,
    fileCount: files.length,
    connectionCount: rows.length,
    sourcePresentCount: present,
    descriptiveOnlyCount: rows.filter(row => row.status === 'descriptive_only').length,
    productionConnectedCount: productionConnected,
    connectionLevels: Object.freeze(Object.fromEntries(LEVELS.map(level => [
      level, rows.filter(row => row.connectionLevel === level).length
    ]))),
    connections: rows,
    sourceDigest: digest(files.map(({ path, sha256 }) => ({ path, sha256 }))),
    authority: 'observation_only',
    grantsPermission: false
  };
  return Object.freeze({ ...body, auditDigest: digest(body) });
}

export function verifyCapabilityConnectionAudit(audit) {
  try {
    if (!isRecord(audit) || audit.schema !== CAPABILITY_CONNECTION_AUDIT_SCHEMA ||
        !SHA256.test(audit.auditDigest ?? '')) return false;
    const { auditDigest, ...body } = audit;
    return digest(body) === auditDigest && audit.grantsPermission === false;
  } catch {
    return false;
  }
}

export const CAPABILITY_CONNECTION_AUDIT_CANDIDATE = `/**
 * Bounded acquired analysis capability.
 * Audits claimed capability-graph connections against supplied source files.
 */
import { auditCapabilityConnections } from './capability-connection-audit.mjs';

export function runCapabilityConnectionAudit(input) {
  return auditCapabilityConnections(input);
}
`;

export const CAPABILITY_CONNECTION_AUDIT_ACCEPTANCE = `import test from 'node:test';
import assert from 'node:assert/strict';
import { auditCapabilityConnections } from './capability-connection-audit.mjs';

test('source evidence is required before a claimed connection is treated as present', () => {
  const audit = auditCapabilityConnections({
    connections: [
      { from: { capability: 'run-journal' }, to: { capability: 'agent-loop' }, evidence: 'sharedJournal.entries' },
      { from: { capability: 'agent-loop' }, to: { capability: 'missing' }, evidence: 'this claim is absent from source' }
    ],
    sourceFiles: [{ path: 'src/core/runtime.mjs', content: 'evaluateMissionReadiness derives signals from sharedJournal.entries' }]
  });
  assert.equal(audit.status, 'completed');
  assert.equal(audit.sourcePresentCount, 1);
  assert.equal(audit.descriptiveOnlyCount, 1);
  assert.equal(audit.grantsPermission, false);
});

test('stale revisions fail closed', () => {
  const audit = auditCapabilityConnections({
    connections: [{ from: 'a', to: 'b', evidence: 'needle' }],
    sourceFiles: [{ path: 'a.mjs', content: 'needle' }],
    sourceRevision: 'old',
    expectedRevision: 'new'
  });
  assert.equal(audit.status, 'failed');
  assert.equal(audit.reason, 'STALE_SOURCE_REVISION');
});
`;
