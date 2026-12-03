import { createHash } from 'node:crypto';
import { types as utilTypes } from 'node:util';
import { canonicalJson } from './journal.mjs';
import { validateAdapterDeclaration } from './adapter-contract.mjs';

const SHA256 = /^[a-f0-9]{64}$/;
const ID = /^[a-z][a-z0-9._/-]{1,119}$/;
const sha256 = value => createHash('sha256').update(value).digest('hex');
const fail = code => { throw new Error(code); };

function safeEvidence(value, state = { nodes: 0 }, depth = 0) {
  state.nodes++;
  if (state.nodes > 512 || depth > 12) fail('ADAPTER_CONFORMANCE_EVIDENCE_LIMIT');
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return value;
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (!value || typeof value !== 'object' || utilTypes.isProxy(value)) fail('ADAPTER_CONFORMANCE_EVIDENCE_UNSAFE');
  if (Array.isArray(value)) {
    const lengthDescriptor = Object.getOwnPropertyDescriptor(value, 'length');
    if (!lengthDescriptor || !Object.hasOwn(lengthDescriptor, 'value') ||
        !Number.isInteger(lengthDescriptor.value) || lengthDescriptor.value > 128 ||
        Object.getOwnPropertySymbols(value).length) fail('ADAPTER_CONFORMANCE_EVIDENCE_LIMIT');
    const output = [];
    for (let index = 0; index < lengthDescriptor.value; index++) {
      const descriptor = Object.getOwnPropertyDescriptor(value, String(index));
      if (!descriptor || !Object.hasOwn(descriptor, 'value')) fail('ADAPTER_CONFORMANCE_EVIDENCE_ACCESSOR');
      output.push(safeEvidence(descriptor.value, state, depth + 1));
    }
    return output;
  }
  const prototype = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) fail('ADAPTER_CONFORMANCE_EVIDENCE_UNSAFE');
  if (Object.getOwnPropertySymbols(value).length) fail('ADAPTER_CONFORMANCE_EVIDENCE_UNSAFE');
  const output = {};
  for (const key of Object.keys(value).sort()) {
    if (['__proto__', 'constructor', 'prototype'].includes(key)) fail('ADAPTER_CONFORMANCE_EVIDENCE_UNSAFE');
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (!descriptor || !Object.hasOwn(descriptor, 'value')) fail('ADAPTER_CONFORMANCE_EVIDENCE_ACCESSOR');
    output[key] = safeEvidence(descriptor.value, state, depth + 1);
  }
  return output;
}

function validPin(value, field) {
  if (!value || typeof value !== 'object' || typeof value.id !== 'string' || !ID.test(value.id) ||
      typeof value.sha256 !== 'string' || !SHA256.test(value.sha256)) fail('ADAPTER_CONFORMANCE_' + field + '_PIN_INVALID');
  return Object.freeze({ id: value.id, sha256: value.sha256 });
}

/**
 * Run Core-owned conformance probes against an adapter.
 *
 * The adapter supplies operations and self-declared capabilities. It never
 * supplies the probes, evaluator, environment pin, or final capability state.
 * Callers must provide probes and pins from a trusted Core configuration.
 */
export async function evaluateAdapterConformance({
  adapter, probes, evaluator, probeSuite, environment, now = () => new Date()
} = {}) {
  const declaration = validateAdapterDeclaration(adapter);
  const evaluatorPin = validPin(evaluator, 'EVALUATOR');
  const suitePin = validPin(probeSuite, 'PROBE_SUITE');
  const environmentPin = validPin(environment, 'ENVIRONMENT');
  if (!Array.isArray(probes) || probes.length > 128) fail('ADAPTER_CONFORMANCE_PROBES_INVALID');

  const probeIds = new Set();
  const declaredCapabilityIds = new Set(declaration.capabilities.map(item => item.id));
  const probesByCapability = new Map();
  for (const probe of probes) {
    if (!probe || typeof probe !== 'object' || !ID.test(probe.id ?? '') ||
        !ID.test(probe.capabilityId ?? '') || typeof probe.run !== 'function' ||
        typeof probe.assert !== 'function' || probeIds.has(probe.id)) {
      fail('ADAPTER_CONFORMANCE_PROBE_INVALID');
    }
    if (!declaredCapabilityIds.has(probe.capabilityId)) fail('ADAPTER_CONFORMANCE_UNDECLARED_CAPABILITY');
    probeIds.add(probe.id);
    if (!probesByCapability.has(probe.capabilityId)) probesByCapability.set(probe.capabilityId, []);
    probesByCapability.get(probe.capabilityId).push(probe);
  }

  const capabilities = [];
  const probeReceipts = [];
  for (const capability of declaration.capabilities) {
    if (capability.status === 'unsupported') {
      capabilities.push({
        id: capability.id, declaredStatus: capability.status,
        status: 'unavailable', assurance: 'none', probeIds: []
      });
      continue;
    }
    const selected = probesByCapability.get(capability.id) ?? [];
    if (!selected.length) {
      capabilities.push({
        id: capability.id, declaredStatus: capability.status,
        status: 'declared', assurance: 'none', probeIds: []
      });
      continue;
    }

    const results = [];
    for (const probe of selected) {
      try {
        const rawEvidence = await probe.run(adapter);
        const evidence = safeEvidence(rawEvidence);
        const evidenceJson = canonicalJson(evidence);
        if (evidenceJson.length > 8192) fail('ADAPTER_CONFORMANCE_EVIDENCE_LIMIT');
        const passed = await probe.assert(evidence);
        if (typeof passed !== 'boolean') fail('ADAPTER_CONFORMANCE_ASSERTION_INVALID');
        const status = passed ? 'conformance_verified' : 'conformance_failed';
        results.push(status);
        probeReceipts.push({
          probeId: probe.id, capabilityId: capability.id, status,
          evidenceSha256: sha256(evidenceJson)
        });
      } catch (error) {
        results.push('inconclusive');
        probeReceipts.push({
          probeId: probe.id, capabilityId: capability.id, status: 'inconclusive',
          evidenceSha256: null,
          reason: String(error?.code ?? error?.message ?? 'PROBE_EXECUTION_FAILED').slice(0, 160)
        });
      }
    }
    const status = results.includes('inconclusive') ? 'inconclusive'
      : results.includes('conformance_failed') ? 'conformance_failed'
        : 'conformance_verified';
    capabilities.push({
      id: capability.id,
      declaredStatus: capability.status,
      status,
      assurance: status === 'conformance_verified'
        ? (capability.status === 'supported' ? 'verified' : 'limited')
        : 'none',
      probeIds: selected.map(item => item.id)
    });
  }

  const timestamp = now();
  if (!(timestamp instanceof Date) || !Number.isFinite(timestamp.getTime())) fail('ADAPTER_CONFORMANCE_CLOCK_INVALID');
  const body = {
    schema: 'nyaninja/adapter-conformance-receipt/v1',
    adapter: { id: declaration.adapterId, version: declaration.version },
    declarationSha256: sha256(canonicalJson({
      adapterId: declaration.adapterId, version: declaration.version,
      operations: declaration.operations, capabilities: declaration.capabilities,
      limitations: declaration.limitations
    })),
    evaluator: evaluatorPin,
    probeSuite: suitePin,
    environment: environmentPin,
    observedAt: timestamp.toISOString(),
    capabilities,
    probes: probeReceipts
  };
  return Object.freeze({ ...body, receiptSha256: sha256(canonicalJson(body)) });
}

/** Verify receipt integrity and expected trust pins; does not verify a signature. */
export function verifyAdapterConformanceReceipt(receipt, expected = {}) {
  if (!receipt || typeof receipt !== 'object' || receipt.schema !== 'nyaninja/adapter-conformance-receipt/v1' ||
      typeof receipt.receiptSha256 !== 'string' || !SHA256.test(receipt.receiptSha256)) return false;
  const { receiptSha256, ...body } = receipt;
  if (sha256(canonicalJson(body)) !== receiptSha256) return false;
  for (const [field, expectedValue] of [
    ['adapterId', expected.adapterId],
    ['adapterVersion', expected.adapterVersion],
    ['evaluatorSha256', expected.evaluatorSha256],
    ['probeSuiteSha256', expected.probeSuiteSha256],
    ['environmentDigest', expected.environmentDigest]
  ]) {
    if (expectedValue == null) continue;
    const actual = field === 'adapterId' ? receipt.adapter?.id
      : field === 'adapterVersion' ? receipt.adapter?.version
        : field === 'evaluatorSha256' ? receipt.evaluator?.sha256
          : field === 'probeSuiteSha256' ? receipt.probeSuite?.sha256
            : receipt.environment?.sha256;
    if (actual !== expectedValue) return false;
  }
  return true;
}
