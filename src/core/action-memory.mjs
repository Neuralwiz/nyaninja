/**
 * Verified computational reuse for individually identified install, build,
 * typecheck and test actions. External side effects are never reused.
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
const SHA256 = /^[a-f0-9]{64}$/;
const digest = value => createHash('sha256').update(canonicalJson(value)).digest('hex');
const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const fail = code => { throw new Error(code); };

export function createActionIdentity({
  kind,
  command,
  inputsDigest,
  environmentDigest,
  toolchainDigest,
  policyDigest,
  outputDigest = null
} = {}) {
  if (!ACTION_KINDS.includes(kind)) fail('ACTION_KIND_INVALID');
  if (typeof command !== 'string' || !command.trim() || command.length > 500) fail('ACTION_COMMAND_INVALID');
  if (![inputsDigest, environmentDigest, toolchainDigest, policyDigest].every(value => SHA256.test(value ?? ''))) {
    fail('ACTION_INPUT_DIGEST_INVALID');
  }
  if (outputDigest != null && !SHA256.test(outputDigest)) fail('ACTION_OUTPUT_DIGEST_INVALID');
  const body = {
    schema: 'nyaninja/action-identity/v1',
    kind,
    command: command.trim(),
    inputsDigest,
    environmentDigest,
    toolchainDigest,
    policyDigest
  };
  return Object.freeze({ ...body, identity: digest(body), outputDigest });
}

export function createActionMemoryRecord(identity, { outputDigest, logsDigest, recordedAt = new Date().toISOString() } = {}) {
  if (!isRecord(identity) || !SHA256.test(identity.identity ?? '') || !ACTION_KINDS.includes(identity.kind)) {
    fail('ACTION_IDENTITY_INVALID');
  }
  if (!SHA256.test(outputDigest ?? '') || !SHA256.test(logsDigest ?? '')) fail('ACTION_OUTPUT_DIGEST_INVALID');
  return Object.freeze({
    schema: ACTION_MEMORY_SCHEMA,
    kind: identity.kind,
    identity: identity.identity,
    inputsDigest: identity.inputsDigest,
    environmentDigest: identity.environmentDigest,
    toolchainDigest: identity.toolchainDigest,
    policyDigest: identity.policyDigest,
    command: identity.command,
    outputDigest,
    logsDigest,
    recordedAt,
    reusable: true,
    externalSideEffect: false
  });
}

export function inspectActionReuse(record, identity) {
  if (!isRecord(record) || record.schema !== ACTION_MEMORY_SCHEMA || record.reusable !== true ||
      record.externalSideEffect === true) {
    return Object.freeze({ reuse: false, reason: 'ACTION_MEMORY_MISSING' });
  }
  if (!isRecord(identity) || record.identity !== identity.identity || record.kind !== identity.kind) {
    return Object.freeze({ reuse: false, reason: 'ACTION_IDENTITY_MISMATCH' });
  }
  if (record.inputsDigest !== identity.inputsDigest ||
      record.environmentDigest !== identity.environmentDigest ||
      record.toolchainDigest !== identity.toolchainDigest ||
      record.policyDigest !== identity.policyDigest ||
      record.command !== identity.command) {
    return Object.freeze({ reuse: false, reason: 'ACTION_INPUTS_CHANGED' });
  }
  if (!SHA256.test(record.outputDigest ?? '') || !SHA256.test(record.logsDigest ?? '')) {
    return Object.freeze({ reuse: false, reason: 'ACTION_CACHE_CORRUPTED' });
  }
  return Object.freeze({ reuse: true, reason: null, record });
}

export function invalidateActionMemory(store, { kind, inputsDigest } = {}) {
  if (!isRecord(store)) return {};
  const next = { ...store };
  const kinds = new Set([kind, ...(ACTION_DOWNSTREAM[kind] ?? [])]);
  for (const [key, record] of Object.entries(next)) {
    if (!isRecord(record)) {
      delete next[key];
      continue;
    }
    if (kinds.has(record.kind) && (inputsDigest == null || record.inputsDigest === inputsDigest ||
        (ACTION_DOWNSTREAM[kind] ?? []).includes(record.kind))) {
      delete next[key];
    }
  }
  return next;
}

export function rejectExternalSideEffectReuse(kind) {
  if (ACTION_KINDS.includes(kind)) return false;
  return true;
}
