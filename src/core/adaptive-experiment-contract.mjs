import { createHash } from 'node:crypto';
import { canonicalJson } from './journal.mjs';

export const ADAPTIVE_EXPERIMENT_SCHEMA = 'nyaninja/adaptive-experiment/v1';
const SHA256 = /^[a-f0-9]{64}$/;
const ID = /^[a-zA-Z0-9][a-zA-Z0-9._:/-]{0,119}$/;
const fail = code => { throw new Error(code); };
const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const digest = value => createHash('sha256').update(canonicalJson(value)).digest('hex');
const bytes = value => new TextEncoder().encode(canonicalJson(value)).byteLength;
const boundedText = (value, max, code) => {
  if (typeof value !== 'string' || !value.trim() || value.length > max) fail(code);
  return value.trim();
};
const uniqueIds = (items, code) => {
  const ids = new Set();
  for (const item of items) {
    if (!isRecord(item) || typeof item.id !== 'string' || !ID.test(item.id) || ids.has(item.id)) fail(code);
    ids.add(item.id);
  }
  return ids;
};

function normalizeBinding(binding) {
  if (!isRecord(binding)) fail('ADAPTIVE_EXPERIMENT_BINDING_INVALID');
  const normalized = {
    missionId: boundedText(binding.missionId, 128, 'ADAPTIVE_EXPERIMENT_MISSION_INVALID'),
    runId: boundedText(binding.runId, 128, 'ADAPTIVE_EXPERIMENT_RUN_INVALID'),
    generation: binding.generation,
    runtimeSessionId: boundedText(binding.runtimeSessionId, 256, 'ADAPTIVE_EXPERIMENT_SESSION_INVALID'),
    adapterId: boundedText(binding.adapterId, 120, 'ADAPTIVE_EXPERIMENT_ADAPTER_INVALID'),
    adapterDigest: binding.adapterDigest,
    environmentDigest: binding.environmentDigest
  };
  if (!Number.isSafeInteger(normalized.generation) || normalized.generation < 1 ||
      !SHA256.test(normalized.adapterDigest ?? '') || !SHA256.test(normalized.environmentDigest ?? '')) {
    fail('ADAPTIVE_EXPERIMENT_BINDING_INVALID');
  }
  if (binding.origin != null) {
    let url;
    try { url = new URL(binding.origin); } catch { fail('ADAPTIVE_EXPERIMENT_ORIGIN_INVALID'); }
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password ||
        url.pathname !== '/' || url.search || url.hash) fail('ADAPTIVE_EXPERIMENT_ORIGIN_INVALID');
    normalized.origin = url.origin;
  }
  return Object.freeze(normalized);
}

function normalizeBudget(input, stepCount) {
  if (!isRecord(input)) fail('ADAPTIVE_EXPERIMENT_BUDGET_INVALID');
  const budget = {
    maxActions: input.maxActions,
    maxDurationMs: input.maxDurationMs,
    maxObservationBytes: input.maxObservationBytes
  };
  if (!Number.isSafeInteger(budget.maxActions) || budget.maxActions < stepCount || budget.maxActions > 128 ||
      !Number.isSafeInteger(budget.maxDurationMs) || budget.maxDurationMs < 1000 || budget.maxDurationMs > 15 * 60_000 ||
      !Number.isSafeInteger(budget.maxObservationBytes) || budget.maxObservationBytes < 1024 || budget.maxObservationBytes > 1024 * 1024) {
    fail('ADAPTIVE_EXPERIMENT_BUDGET_INVALID');
  }
  return Object.freeze(budget);
}

function normalizeList(value, code, max = 16) {
  if (!Array.isArray(value) || value.length < 1 || value.length > max) fail(code);
  uniqueIds(value, code);
  return value.map(item => Object.freeze({
    id: item.id,
    statement: boundedText(item.statement, 1000, code),
    evidence: boundedText(item.evidence, 240, code)
  }));
}

/**
 * Compile a model-proposed experiment into a bounded, runtime-bound contract.
 * The trusted operation manifest is supplied by Core; model output cannot add
 * operations, change their risk, grant capabilities, or execute arbitrary code.
 */
export function createAdaptiveExperimentContract({
  proposal, binding, trustedOperations, validateOperationArgs = null, now = () => Date.now()
} = {}) {
  if (!isRecord(proposal) || proposal.schema !== ADAPTIVE_EXPERIMENT_SCHEMA) fail('ADAPTIVE_EXPERIMENT_SCHEMA_INVALID');
  if (!Array.isArray(trustedOperations) || trustedOperations.length < 1 || trustedOperations.length > 128) {
    fail('ADAPTIVE_EXPERIMENT_OPERATIONS_INVALID');
  }
  if (validateOperationArgs != null && typeof validateOperationArgs !== 'function') fail('ADAPTIVE_EXPERIMENT_VALIDATOR_INVALID');
  const trusted = new Map();
  for (const operation of trustedOperations) {
    if (!isRecord(operation) || typeof operation.id !== 'string' || !ID.test(operation.id) ||
        operation.available !== true || typeof operation.capability !== 'string' ||
        !ID.test(operation.capability) || trusted.has(operation.id)) fail('ADAPTIVE_EXPERIMENT_OPERATIONS_INVALID');
    trusted.set(operation.id, Object.freeze({
      id: operation.id, capability: operation.capability,
      risk: boundedText(operation.risk, 32, 'ADAPTIVE_EXPERIMENT_OPERATIONS_INVALID'),
      requiresApproval: operation.requiresApproval === true,
      sideEffect: operation.sideEffect === true
    }));
  }

  const missionBinding = normalizeBinding(binding);
  const hypothesis = boundedText(proposal.hypothesis, 1200, 'ADAPTIVE_EXPERIMENT_HYPOTHESIS_INVALID');
  const objective = boundedText(proposal.objective, 1200, 'ADAPTIVE_EXPERIMENT_OBJECTIVE_INVALID');
  const preconditions = normalizeList(proposal.preconditions, 'ADAPTIVE_EXPERIMENT_PRECONDITIONS_INVALID');
  const observations = normalizeList(proposal.observations, 'ADAPTIVE_EXPERIMENT_OBSERVATIONS_INVALID');
  const falsifiers = normalizeList(proposal.falsifiers, 'ADAPTIVE_EXPERIMENT_FALSIFIERS_INVALID');
  const stopConditions = normalizeList(proposal.stopConditions, 'ADAPTIVE_EXPERIMENT_STOP_CONDITIONS_INVALID');
  const evidenceRequirements = normalizeList(proposal.evidenceRequirements, 'ADAPTIVE_EXPERIMENT_EVIDENCE_INVALID', 24);

  if (!Array.isArray(proposal.steps) || proposal.steps.length < 1 || proposal.steps.length > 32) {
    fail('ADAPTIVE_EXPERIMENT_STEPS_INVALID');
  }
  uniqueIds(proposal.steps, 'ADAPTIVE_EXPERIMENT_STEPS_INVALID');
  const steps = proposal.steps.map((step, index) => {
    if (!isRecord(step) || typeof step.operationId !== 'string' || !trusted.has(step.operationId) ||
        !isRecord(step.args) || !Array.isArray(step.observe) || step.observe.length < 1 || step.observe.length > 8 ||
        !Array.isArray(step.expected) || step.expected.length < 1 || step.expected.length > 8) {
      fail('ADAPTIVE_EXPERIMENT_STEP_INVALID');
    }
    const operation = trusted.get(step.operationId);
    let args;
    try {
      if (validateOperationArgs) args = validateOperationArgs({ operation: trusted.get(step.operationId), args: step.args });
      else args = JSON.parse(canonicalJson(step.args));
    } catch { fail('ADAPTIVE_EXPERIMENT_STEP_ARGS_INVALID'); }
    if (!isRecord(args) || bytes(args) > 8 * 1024) fail('ADAPTIVE_EXPERIMENT_STEP_ARGS_INVALID');
    const observe = step.observe.map(value => boundedText(value, 240, 'ADAPTIVE_EXPERIMENT_STEP_INVALID'));
    const expected = step.expected.map(value => boundedText(value, 500, 'ADAPTIVE_EXPERIMENT_STEP_INVALID'));
    return Object.freeze({
      id: step.id, index, operationId: operation.id, capability: operation.capability,
      // Risk/approval are copied from trusted Core metadata, never accepted from the model.
      risk: operation.risk, requiresApproval: operation.requiresApproval, sideEffect: operation.sideEffect,
      args, observe, expected
    });
  });
  const budget = normalizeBudget(proposal.budget, steps.length);
  const body = {
    schema: ADAPTIVE_EXPERIMENT_SCHEMA,
    contractVersion: 1,
    binding: missionBinding,
    bindingDigest: digest(missionBinding),
    hypothesis, objective, preconditions, steps, observations, falsifiers,
    stopConditions, evidenceRequirements, budget,
    createdAt: now()
  };
  if (!Number.isSafeInteger(body.createdAt) || body.createdAt < 0) fail('ADAPTIVE_EXPERIMENT_CLOCK_INVALID');
  if (bytes(body) > 48 * 1024) fail('ADAPTIVE_EXPERIMENT_CONTRACT_TOO_LARGE');
  return Object.freeze({ ...body, contractDigest: digest(body) });
}

/** Re-checks the immutable contract and exact live Mission/runtime fence before execution. */
export function verifyAdaptiveExperimentContract(contract, {
  binding, trustedOperations, now = () => Date.now(), maxAgeMs = 15 * 60_000
} = {}) {
  try {
    const currentTime = now();
    if (!isRecord(contract) || contract.schema !== ADAPTIVE_EXPERIMENT_SCHEMA ||
        contract.contractVersion !== 1 || !SHA256.test(contract.contractDigest ?? '') ||
        !Number.isSafeInteger(contract.createdAt) || !Number.isSafeInteger(currentTime) ||
        !Number.isSafeInteger(maxAgeMs) || maxAgeMs < 1 || maxAgeMs > 60 * 60_000 ||
        currentTime < contract.createdAt || currentTime - contract.createdAt > maxAgeMs) return false;
    const { contractDigest, ...body } = contract;
    if (digest(body) !== contractDigest || digest(contract.binding) !== contract.bindingDigest) return false;
    if (binding && digest(normalizeBinding(binding)) !== contract.bindingDigest) return false;
    if (trustedOperations) {
      const byId = new Map(trustedOperations.map(item => [item.id, item]));
      for (const step of contract.steps ?? []) {
        const operation = byId.get(step.operationId);
        if (!operation || operation.available !== true || operation.capability !== step.capability ||
            operation.risk !== step.risk || (operation.requiresApproval === true) !== step.requiresApproval ||
            (operation.sideEffect === true) !== step.sideEffect) return false;
      }
    }
    return true;
  } catch { return false; }
}
