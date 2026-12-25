/**
 * Verified computational reuse for individually identified install, build,
 * typecheck and test actions. External side effects are never reused.
 * A correctly formatted digest is not authenticity: identity, provenance and
 * artifact contents are recomputed before reuse.
 */
import { createHash } from 'node:crypto';
import { canonicalJson } from './journal.mjs';

export const ACTION_MEMORY_SCHEMA = 'nyaninja/action-memory/v1';
export const ACTION_KINDS = Object.freeze(['install', 'build', 'typecheck', 'test']);
export const ACTION_DOWNSTREAM = Object.freeze({
  install: Object.freeze(['build', 'typecheck', 'test']),
  build: Object.freeze(['test']),
  typecheck: Object.freeze([]),
  test: Object.freeze([])
});
export const ACTION_PRODUCERS = Object.freeze(['NyaNinjaExecutionAgent', 'project_build']);
const SHA256 = /^[a-f0-9]{64}$/;
const PROJECT_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const digest = value => createHash('sha256').update(canonicalJson(value)).digest('hex');
const sha256Bytes = value => createHash('sha256').update(value).digest('hex');
const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const fail = code => { throw new Error(code); };

function requireProjectId(value, code = 'ACTION_PROJECT_INVALID') {
  if (typeof value !== 'string' || !PROJECT_ID.test(value.trim())) fail(code);
  return value.trim();
}

function normalizeArtifacts(artifacts) {
  if (artifacts == null) return [];
  if (!Array.isArray(artifacts) || artifacts.length > 64) fail('ACTION_ARTIFACTS_INVALID');
  const seen = new Set();
  return artifacts.map(item => {
    if (!isRecord(item) || typeof item.path !== 'string' || !item.path || item.path.length > 240) {
      fail('ACTION_ARTIFACT_INVALID');
    }
    if (item.path.startsWith('/') || item.path.includes('\\') || item.path.split('/').some(part => !part || part === '.' || part === '..')) {
      fail('ACTION_ARTIFACT_PATH_DENIED');
    }
    if (seen.has(item.path)) fail('ACTION_ARTIFACT_DUPLICATE');
    seen.add(item.path);
    let sha256 = item.sha256;
    if (typeof item.content === 'string') {
      const computed = sha256Bytes(item.content);
      if (sha256 && sha256 !== computed) fail('ACTION_ARTIFACT_HASH_MISMATCH');
      sha256 = computed;
    }
    if (!SHA256.test(sha256 ?? '')) fail('ACTION_ARTIFACT_DIGEST_INVALID');
    return Object.freeze({ path: item.path, sha256 });
  }).sort((left, right) => left.path.localeCompare(right.path));
}

export function hashActionArtifacts(artifacts) {
  const normalized = normalizeArtifacts(artifacts);
  return Object.freeze({
    artifacts: normalized,
    artifactDigest: digest(normalized)
  });
}

function identityBody({
  kind, command, inputsDigest, environmentDigest, toolchainDigest, policyDigest, projectId, tenantId
}) {
  return {
    schema: 'nyaninja/action-identity/v1',
    kind,
    command: command.trim(),
    inputsDigest,
    environmentDigest,
    toolchainDigest,
    policyDigest,
    projectId,
    tenantId
  };
}

export function createActionIdentity({
  kind,
  command,
  inputsDigest,
  environmentDigest,
  toolchainDigest,
  policyDigest,
  projectId,
  tenantId = null,
  outputDigest = null
} = {}) {
  if (!ACTION_KINDS.includes(kind)) fail('ACTION_KIND_INVALID');
  if (typeof command !== 'string' || !command.trim() || command.length > 500) fail('ACTION_COMMAND_INVALID');
  if (![inputsDigest, environmentDigest, toolchainDigest, policyDigest].every(value => SHA256.test(value ?? ''))) {
    fail('ACTION_INPUT_DIGEST_INVALID');
  }
  if (outputDigest != null && !SHA256.test(outputDigest)) fail('ACTION_OUTPUT_DIGEST_INVALID');
  const owner = requireProjectId(projectId);
  const tenant = tenantId == null || tenantId === '' ? owner : requireProjectId(tenantId, 'ACTION_TENANT_INVALID');
  const body = identityBody({
    kind,
    command,
    inputsDigest,
    environmentDigest,
    toolchainDigest,
    policyDigest,
    projectId: owner,
    tenantId: tenant
  });
  return Object.freeze({ ...body, identity: digest(body), outputDigest });
}

export function recomputeActionIdentity(identity) {
  if (!isRecord(identity)) fail('ACTION_IDENTITY_INVALID');
  return createActionIdentity(identity);
}

export function actionReuseEligible(kind, { independentVerification = false } = {}) {
  if (!ACTION_KINDS.includes(kind)) return false;
  if (kind === 'test') return independentVerification === true;
  return true;
}

function provenanceBody(record) {
  return {
    schema: 'nyaninja/action-provenance/v1',
    identity: record.identity,
    projectId: record.projectId,
    tenantId: record.tenantId,
    producerId: record.producerId,
    missionId: record.missionId,
    verificationDigest: record.verificationDigest,
    artifactDigest: record.artifactDigest,
    outputDigest: record.outputDigest,
    logsDigest: record.logsDigest
  };
}

export function createActionMemoryRecord(identity, {
  outputDigest = null,
  logsDigest,
  recordedAt = new Date().toISOString(),
  producerId = 'NyaNinjaExecutionAgent',
  missionId = null,
  verificationDigest = null,
  independentVerification = false,
  artifacts = []
} = {}) {
  const canonical = recomputeActionIdentity(identity);
  if (identity.identity && identity.identity !== canonical.identity) fail('ACTION_IDENTITY_MISMATCH');
  if (!SHA256.test(logsDigest ?? '')) fail('ACTION_OUTPUT_DIGEST_INVALID');
  if (!ACTION_PRODUCERS.includes(producerId)) fail('ACTION_PRODUCER_INVALID');
  if (missionId != null && (typeof missionId !== 'string' || !missionId.trim() || missionId.length > 128)) {
    fail('ACTION_MISSION_INVALID');
  }
  const hashed = hashActionArtifacts(artifacts);
  if (hashed.artifacts.length < 1) fail('ACTION_ARTIFACTS_REQUIRED');
  const resolvedOutput = hashed.artifactDigest;
  if (outputDigest != null && outputDigest !== resolvedOutput &&
      !hashed.artifacts.some(item => item.sha256 === outputDigest)) {
    fail('ACTION_OUTPUT_DIGEST_MISMATCH');
  }
  const verified = independentVerification === true && SHA256.test(verificationDigest ?? '');
  const eligible = actionReuseEligible(canonical.kind, { independentVerification: verified });
  const body = {
    schema: ACTION_MEMORY_SCHEMA,
    kind: canonical.kind,
    identity: canonical.identity,
    inputsDigest: canonical.inputsDigest,
    environmentDigest: canonical.environmentDigest,
    toolchainDigest: canonical.toolchainDigest,
    policyDigest: canonical.policyDigest,
    command: canonical.command,
    projectId: canonical.projectId,
    tenantId: canonical.tenantId,
    outputDigest: resolvedOutput,
    logsDigest,
    recordedAt,
    producerId,
    missionId: missionId ? missionId.trim() : null,
    verificationDigest: SHA256.test(verificationDigest ?? '') ? verificationDigest : null,
    independentVerification: verified,
    artifacts: hashed.artifacts,
    artifactDigest: hashed.artifactDigest,
    reusable: eligible,
    externalSideEffect: false
  };
  const provenanceDigest = digest(provenanceBody(body));
  return Object.freeze({ ...body, provenanceDigest, recordDigest: digest({ ...body, provenanceDigest }) });
}

export function verifyActionMemoryRecord(record) {
  if (!isRecord(record) || record.schema !== ACTION_MEMORY_SCHEMA) return false;
  try {
    const rebuilt = createActionMemoryRecord(recomputeActionIdentity(record), {
      outputDigest: record.outputDigest,
      logsDigest: record.logsDigest,
      recordedAt: record.recordedAt,
      producerId: record.producerId,
      missionId: record.missionId,
      verificationDigest: record.verificationDigest,
      independentVerification: record.independentVerification === true,
      artifacts: record.artifacts ?? []
    });
    return rebuilt.identity === record.identity &&
      rebuilt.recordDigest === record.recordDigest &&
      rebuilt.provenanceDigest === record.provenanceDigest &&
      rebuilt.artifactDigest === record.artifactDigest &&
      record.externalSideEffect === false;
  } catch {
    return false;
  }
}

export function verifyActionArtifacts(record, artifacts) {
  if (!verifyActionMemoryRecord(record)) {
    return Object.freeze({ ok: false, reason: 'ACTION_CACHE_CORRUPTED' });
  }
  if (!Array.isArray(record.artifacts) || record.artifacts.length < 1) {
    return Object.freeze({ ok: false, reason: 'ACTION_ARTIFACT_UNVERIFIED' });
  }
  let observed;
  try {
    observed = hashActionArtifacts(artifacts);
  } catch {
    return Object.freeze({ ok: false, reason: 'ACTION_ARTIFACT_INVALID' });
  }
  const byPath = new Map(observed.artifacts.map(item => [item.path, item.sha256]));
  for (const expected of record.artifacts) {
    if (!byPath.has(expected.path)) {
      return Object.freeze({ ok: false, reason: 'ACTION_ARTIFACT_MISSING' });
    }
    const actual = byPath.get(expected.path);
    if (actual !== expected.sha256) {
      return Object.freeze({ ok: false, reason: 'ACTION_ARTIFACT_MISMATCH' });
    }
  }
  return Object.freeze({ ok: true, reason: null, artifactDigest: observed.artifactDigest });
}

export function inspectActionReuse(record, identity, { artifacts = null, expectedProjectId = null, expectedTenantId = null } = {}) {
  if (!isRecord(record) || record.schema !== ACTION_MEMORY_SCHEMA) {
    return Object.freeze({ reuse: false, reason: 'ACTION_MEMORY_MISSING' });
  }
  if (record.externalSideEffect === true || rejectExternalSideEffectReuse(record.kind)) {
    return Object.freeze({ reuse: false, reason: 'ACTION_EXTERNAL_SIDE_EFFECT' });
  }
  if (!verifyActionMemoryRecord(record)) {
    return Object.freeze({ reuse: false, reason: 'ACTION_CACHE_CORRUPTED' });
  }
  let canonical;
  try {
    canonical = recomputeActionIdentity(identity);
  } catch {
    return Object.freeze({ reuse: false, reason: 'ACTION_IDENTITY_INVALID' });
  }
  if (identity.identity && identity.identity !== canonical.identity) {
    return Object.freeze({ reuse: false, reason: 'ACTION_IDENTITY_MISMATCH' });
  }
  if (record.identity !== canonical.identity || record.kind !== canonical.kind) {
    return Object.freeze({ reuse: false, reason: 'ACTION_IDENTITY_MISMATCH' });
  }
  if (record.inputsDigest !== canonical.inputsDigest ||
      record.environmentDigest !== canonical.environmentDigest ||
      record.toolchainDigest !== canonical.toolchainDigest ||
      record.policyDigest !== canonical.policyDigest ||
      record.command !== canonical.command) {
    return Object.freeze({ reuse: false, reason: 'ACTION_INPUTS_CHANGED' });
  }
  const projectId = expectedProjectId ?? canonical.projectId;
  const tenantId = expectedTenantId ?? canonical.tenantId;
  if (record.projectId !== canonical.projectId || record.projectId !== projectId ||
      record.tenantId !== canonical.tenantId || record.tenantId !== tenantId) {
    return Object.freeze({ reuse: false, reason: 'ACTION_PROJECT_ISOLATION' });
  }
  if (record.reusable !== true || !actionReuseEligible(record.kind, { independentVerification: record.independentVerification === true })) {
    return Object.freeze({ reuse: false, reason: record.kind === 'test' ? 'ACTION_TEST_REQUIRES_INDEPENDENT_RETEST' : 'ACTION_NOT_ELIGIBLE' });
  }
  if (artifacts == null) {
    return Object.freeze({ reuse: false, reason: 'ACTION_ARTIFACT_UNVERIFIED' });
  }
  const verified = verifyActionArtifacts(record, artifacts);
  if (verified.ok !== true) return Object.freeze({ reuse: false, reason: verified.reason });
  return Object.freeze({ reuse: true, reason: null, record, independentVerification: record.independentVerification === true });
}

export function invalidateActionMemory(store, { kind, inputsDigest, projectId = null, tenantId = null, changedPaths = [] } = {}) {
  if (!isRecord(store)) return {};
  const next = { ...store };
  const kinds = new Set([kind, ...(ACTION_DOWNSTREAM[kind] ?? [])]);
  const paths = Array.isArray(changedPaths) ? changedPaths.filter(path => typeof path === 'string') : [];
  for (const [key, record] of Object.entries(next)) {
    if (!isRecord(record) || !verifyActionMemoryRecord(record)) {
      delete next[key];
      continue;
    }
    if (projectId && record.projectId !== projectId) continue;
    if (tenantId && record.tenantId !== tenantId) continue;
    const kindHit = kinds.has(record.kind);
    const inputHit = inputsDigest == null || record.inputsDigest === inputsDigest ||
      (ACTION_DOWNSTREAM[kind] ?? []).includes(record.kind);
    const pathHit = paths.length > 0 && (record.artifacts ?? []).some(item => paths.includes(item.path));
    if ((kindHit && inputHit) || pathHit) delete next[key];
  }
  return next;
}

export function rejectExternalSideEffectReuse(kind) {
  if (ACTION_KINDS.includes(kind)) return false;
  return true;
}

/**
 * Smallest shared computation identity for existing install/build/test reuse.
 * Render caching stays inactive until artifact delivery is independently proven.
 */
export function composeComputationIdentity({
  actionIdentity,
  executionDigest,
  compatibilityDigest,
  repository = null,
  commitSha = null
} = {}) {
  const canonical = recomputeActionIdentity(actionIdentity);
  if (!SHA256.test(executionDigest ?? '')) fail('COMPUTATION_EXECUTION_DIGEST_INVALID');
  if (!SHA256.test(compatibilityDigest ?? '')) fail('COMPUTATION_COMPATIBILITY_DIGEST_INVALID');
  const body = {
    schema: 'nyaninja/computation-identity/v1',
    actionIdentity: canonical.identity,
    kind: canonical.kind,
    inputsDigest: canonical.inputsDigest,
    environmentDigest: canonical.environmentDigest,
    toolchainDigest: canonical.toolchainDigest,
    policyDigest: canonical.policyDigest,
    compatibilityDigest,
    repository: typeof repository === 'string' && repository.includes('/') ? repository.slice(0, 200) : null,
    commitSha: typeof commitSha === 'string' && /^[a-f0-9]{40}$/i.test(commitSha) ? commitSha.toLowerCase() : null,
    renderCacheActive: false
  };
  return Object.freeze({ ...body, executionDigest, digest: digest(body) });
}

export function inspectComputationReuse(record, expected, artifacts = null) {
  if (!isRecord(record) || !isRecord(expected)) {
    return Object.freeze({ reuse: false, reason: 'COMPUTATION_RECORD_INVALID' });
  }
  let identity;
  try { identity = composeComputationIdentity(expected); }
  catch { return Object.freeze({ reuse: false, reason: 'COMPUTATION_IDENTITY_INVALID' }); }
  if (record.compatibilityDigest !== identity.compatibilityDigest) {
    return Object.freeze({ reuse: false, reason: 'COMPUTATION_COMPATIBILITY_CHANGED' });
  }
  if (record.digest !== identity.digest) {
    return Object.freeze({ reuse: false, reason: 'COMPUTATION_IDENTITY_CHANGED' });
  }
  if (record.inputsDigest !== identity.inputsDigest) {
    return Object.freeze({ reuse: false, reason: 'COMPUTATION_INPUTS_CHANGED' });
  }
  if (record.environmentDigest !== identity.environmentDigest || record.toolchainDigest !== identity.toolchainDigest) {
    return Object.freeze({ reuse: false, reason: 'COMPUTATION_ENVIRONMENT_CHANGED' });
  }
  const action = inspectActionReuse(record.actionRecord, expected.actionIdentity, {
    artifacts,
    expectedProjectId: expected.actionIdentity?.projectId,
    expectedTenantId: expected.actionIdentity?.tenantId
  });
  if (action.reuse !== true) return Object.freeze({ reuse: false, reason: action.reason });
  return Object.freeze({ reuse: true, reason: null, identityDigest: identity.digest });
}

/**
 * Classify only exact, shell-free commands that Action Memory may consider.
 * Unknown commands, pipelines and secret-bearing calls stay unclassified.
 * Tests are classified so they can be recorded, but reuse still requires
 * independent verification.
 */
export function classifyReusableTerminalCommand(command) {
  if (typeof command !== 'string') return null;
  const value = command.trim();
  if (!value || /[;&|`$<>\n]/.test(value)) return null;
  if (value === 'npm ci' || value === 'npm ci --no-audit --no-fund') {
    return Object.freeze({ kind: 'install', command: value });
  }
  if (value === 'npm run typecheck' || value === 'npm run lint') {
    return Object.freeze({ kind: 'typecheck', command: value });
  }
  if (value === 'npm test' || value === 'npm run test' || value === 'node --test') {
    return Object.freeze({ kind: 'test', command: value });
  }
  return null;
}
