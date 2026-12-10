import { createHash } from 'node:crypto';
import { canonicalJson } from './journal.mjs';
import { validateAdapterDeclaration } from './adapter-contract.mjs';
import { verifyAdapterConformanceReceipt } from './adapter-conformance.mjs';

const SHA256 = /^[a-f0-9]{64}$/;
const ID = /^[a-z][a-z0-9._/-]{1,119}$/;
const fail = code => { throw new Error(code); };
const sha256 = value => createHash('sha256').update(value).digest('hex');
const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);

function validPin(value, field) {
  if (!isRecord(value) || typeof value.id !== 'string' || !ID.test(value.id) ||
      typeof value.sha256 !== 'string' || !SHA256.test(value.sha256)) {
    fail('RUNTIME_TARGET_' + field + '_PIN_INVALID');
  }
  return value;
}

function declarationDigest(declaration) {
  return sha256(canonicalJson({
    adapterId: declaration.adapterId,
    version: declaration.version,
    operations: declaration.operations,
    capabilities: declaration.capabilities,
    limitations: declaration.limitations
  }));
}

function normalizeRequirements(input) {
  if (!isRecord(input)) fail('RUNTIME_TARGET_REQUIREMENTS_INVALID');
  const required = input.requiredCapabilities ?? [];
  const preferred = input.preferredCapabilities ?? [];
  const allowed = input.allowedAdapterIds ?? null;
  const excluded = input.excludedAdapterIds ?? [];
  if (!Array.isArray(required) || required.length > 64 ||
      !required.every(id => typeof id === 'string' && ID.test(id)) ||
      new Set(required).size !== required.length) fail('RUNTIME_TARGET_REQUIRED_CAPABILITIES_INVALID');
  if (!Array.isArray(preferred) || preferred.length > 64 ||
      !preferred.every(item => isRecord(item) && typeof item.id === 'string' && ID.test(item.id) &&
        typeof item.weight === 'number' && Number.isFinite(item.weight) && item.weight > 0 && item.weight <= 100) ||
      new Set(preferred.map(item => item.id)).size !== preferred.length) {
    fail('RUNTIME_TARGET_PREFERENCES_INVALID');
  }
  if (allowed !== null && (!Array.isArray(allowed) || !allowed.every(id => typeof id === 'string' && ID.test(id)) ||
      new Set(allowed).size !== allowed.length)) fail('RUNTIME_TARGET_ALLOWLIST_INVALID');
  if (!Array.isArray(excluded) || !excluded.every(id => typeof id === 'string' && ID.test(id)) ||
      new Set(excluded).size !== excluded.length) fail('RUNTIME_TARGET_EXCLUSION_LIST_INVALID');
  const minimumPreferenceScore = input.minimumPreferenceScore ?? 0;
  if (typeof minimumPreferenceScore !== 'number' || !Number.isFinite(minimumPreferenceScore) ||
      minimumPreferenceScore < 0 || minimumPreferenceScore > 1) fail('RUNTIME_TARGET_MINIMUM_SCORE_INVALID');
  return { required, preferred, allowed, excluded, minimumPreferenceScore };
}

function evaluateCandidate(candidate, requirements) {
  if (!isRecord(candidate) || !candidate.adapter) fail('RUNTIME_TARGET_CANDIDATE_INVALID');
  const declaration = validateAdapterDeclaration(candidate.adapter);
  const declared = new Map(declaration.capabilities.map(item => [item.id, item]));
  const impossible = requirements.required.filter(id => !declared.has(id) || declared.get(id).status === 'unsupported');
  if (impossible.length) return {
    adapterId: declaration.adapterId, version: declaration.version,
    status: 'incompatible', reasons: ['required_capability_unavailable'],
    missingCapabilities: impossible
  };

  const receipt = candidate.conformanceReceipt;
  if (!receipt) return {
    adapterId: declaration.adapterId, version: declaration.version,
    status: 'verification_required', reasons: ['conformance_receipt_missing'],
    missingCapabilities: requirements.required
  };

  const source = validPin(candidate.adapterSource, 'ADAPTER_SOURCE');
  const trust = candidate.trustPins;
  if (!isRecord(trust) || !isRecord(trust.runBinding) ||
      typeof trust.runBinding.runId !== 'string' || !ID.test(trust.runBinding.runId) ||
      typeof trust.runBinding.sourceCommitSha !== 'string' || !/^[a-f0-9]{40}$/.test(trust.runBinding.sourceCommitSha)) {
    fail('RUNTIME_TARGET_TRUST_PINS_INVALID');
  }
  const runner = validPin(trust.runner, 'RUNNER');
  const evaluator = validPin(trust.evaluator, 'EVALUATOR');
  const probeSuite = validPin(trust.probeSuite, 'PROBE_SUITE');
  const environment = validPin(trust.environment, 'ENVIRONMENT');
  const expected = {
    adapterId: declaration.adapterId, adapterVersion: declaration.version,
    adapterSourceId: source.id, adapterSourceSha256: source.sha256,
    runnerId: runner.id, runnerSha256: runner.sha256,
    evaluatorId: evaluator.id, evaluatorSha256: evaluator.sha256,
    probeSuiteId: probeSuite.id, probeSuiteSha256: probeSuite.sha256,
    environmentId: environment.id, environmentDigest: environment.sha256,
    runId: trust.runBinding.runId, sourceCommitSha: trust.runBinding.sourceCommitSha
  };
  if (!verifyAdapterConformanceReceipt(receipt, expected) ||
      receipt.declarationSha256 !== declarationDigest(declaration)) {
    return {
      adapterId: declaration.adapterId, version: declaration.version,
      status: 'verification_required', reasons: ['conformance_receipt_or_binding_invalid'],
      missingCapabilities: requirements.required
    };
  }

  const proven = new Map();
  for (const item of receipt.capabilities ?? []) {
    if (!isRecord(item) || typeof item.id !== 'string' || !ID.test(item.id) ||
        !['conformance_verified', 'conformance_failed', 'inconclusive', 'declared', 'unavailable'].includes(item.status) ||
        proven.has(item.id)) return {
      adapterId: declaration.adapterId, version: declaration.version,
      status: 'verification_required', reasons: ['conformance_capability_record_invalid'],
      missingCapabilities: requirements.required
    };
    proven.set(item.id, item);
  }
  const missing = requirements.required.filter(id => {
    const declaredCapability = declared.get(id);
    const evidence = proven.get(id);
    return declaredCapability?.status !== 'supported' ||
      evidence?.status !== 'conformance_verified' || evidence?.assurance !== 'verified';
  });
  if (missing.length) {
    const failed = missing.some(id => proven.get(id)?.status === 'conformance_failed');
    return {
      adapterId: declaration.adapterId, version: declaration.version,
      status: failed ? 'incompatible' : 'verification_required',
      reasons: [failed ? 'required_capability_failed_conformance' : 'required_capability_not_verified'],
      missingCapabilities: missing
    };
  }

  const totalWeight = requirements.preferred.reduce((sum, item) => sum + item.weight, 0);
  const satisfiedPreferences = requirements.preferred.filter(item =>
    declared.get(item.id)?.status === 'supported' &&
    proven.get(item.id)?.status === 'conformance_verified' &&
    proven.get(item.id)?.assurance === 'verified'
  );
  const preferenceScore = totalWeight
    ? satisfiedPreferences.reduce((sum, item) => sum + item.weight, 0) / totalWeight
    : 1;
  return {
    adapterId: declaration.adapterId, version: declaration.version,
    status: preferenceScore >= requirements.minimumPreferenceScore ? 'eligible' : 'below_preference_threshold',
    reasons: preferenceScore >= requirements.minimumPreferenceScore ? [] : ['preference_threshold_not_met'],
    preferenceScore,
    satisfiedCapabilities: requirements.required,
    satisfiedPreferences: satisfiedPreferences.map(item => item.id),
    verifiedEvidence: Object.freeze((receipt.probes ?? [])
      .filter(probe => requirements.required.includes(probe.capabilityId) &&
        probe.status === 'conformance_verified')
      .map(probe => Object.freeze({
        capabilityId: probe.capabilityId,
        probeId: probe.probeId,
        status: probe.status,
        evidenceSha256: probe.evidenceSha256,
        evidence: probe.evidence
      }))),
    conformanceReceiptSha256: receipt.receiptSha256
  };
}

/**
 * Selects only among adapters explicitly supplied by trusted Core composition.
 * Project files and model output never trigger imports or adapter auto-discovery.
 * A self-declared capability is insufficient: every required capability needs
 * a Core-generated, source/run/environment-bound conformance receipt.
 */
export function selectRuntimeTarget({ candidates, requirements } = {}) {
  if (!Array.isArray(candidates) || candidates.length < 1 || candidates.length > 32) {
    fail('RUNTIME_TARGET_CANDIDATES_INVALID');
  }
  const normalized = normalizeRequirements(requirements ?? {});
  const seen = new Set();
  const evaluations = [];
  for (const candidate of candidates) {
    const evaluation = evaluateCandidate(candidate, normalized);
    if (seen.has(evaluation.adapterId)) fail('RUNTIME_TARGET_CANDIDATE_DUPLICATE');
    seen.add(evaluation.adapterId);
    if (normalized.allowed && !normalized.allowed.includes(evaluation.adapterId)) {
      evaluation.status = 'excluded';
      evaluation.reasons = ['adapter_not_allowlisted'];
    }
    if (normalized.excluded.includes(evaluation.adapterId)) {
      evaluation.status = 'excluded';
      evaluation.reasons = ['adapter_explicitly_excluded'];
    }
    evaluations.push(evaluation);
  }
  const eligible = evaluations.filter(item => item.status === 'eligible')
    .sort((left, right) => right.preferenceScore - left.preferenceScore ||
      left.adapterId.localeCompare(right.adapterId));
  if (eligible.length) {
    const selected = eligible[0];
    return Object.freeze({
      schema: 'nyaninja/runtime-target-selection/v1',
      status: 'selected',
      selected: Object.freeze({ ...selected }),
      candidates: Object.freeze(evaluations.map(item => Object.freeze({ ...item })))
    });
  }
  const pending = evaluations.some(item => item.status === 'verification_required');
  return Object.freeze({
    schema: 'nyaninja/runtime-target-selection/v1',
    status: pending ? 'verification_required' : 'no_compatible_runtime',
    selected: null,
    candidates: Object.freeze(evaluations.map(item => Object.freeze({ ...item })))
  });
}
