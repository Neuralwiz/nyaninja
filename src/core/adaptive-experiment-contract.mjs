import { createHash } from 'node:crypto';
import { canonicalJson } from './journal.mjs';

const fail = code => { throw new Error(code); };
const assertKeys = (value, allowed, code) => {
  if (!isRecord(value) || Object.keys(value).some(key => !allowed.includes(key))) fail(code);
};
const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const HASH = /^[a-f0-9]{64}$/;
const ID = /^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,127}$/;
const SENSITIVE_KEY = /(?:password|passwd|secret|token|cookie|authorization|credential|private.?key|session.?storage)/i;
const EXECUTABLE_KEY = /^(?:script|code|sourcecode|javascript|eval|expression|commands?|cmd|cmdline|shell(?:command|args)?|command(?:line|text|args)?|argv|scriptpath|executable|runcommand|terminalcommand|bash|powershell|exec)$/i;
const UNSAFE_KEY = new Set(['__proto__', 'prototype', 'constructor']);

function assertSafePayload(value, depth = 0, count = { value: 0 }) {
  if (depth > 6 || ++count.value > 500) fail('ADAPTIVE_EXPERIMENT_PAYLOAD_BOUNDS');
  if (Array.isArray(value)) {
    if (value.length > 40) fail('ADAPTIVE_EXPERIMENT_PAYLOAD_BOUNDS');
    for (const item of value) assertSafePayload(item, depth + 1, count);
    return;
  }
  if (isRecord(value)) {
    const entries = Object.entries(value);
    if (entries.length > 40) fail('ADAPTIVE_EXPERIMENT_PAYLOAD_BOUNDS');
    for (const [key, item] of entries) {
      if (UNSAFE_KEY.has(key)) fail('ADAPTIVE_EXPERIMENT_UNSAFE_PROPERTY');
      if (SENSITIVE_KEY.test(key)) fail('ADAPTIVE_EXPERIMENT_SECRET_FIELD_FORBIDDEN');
      if (EXECUTABLE_KEY.test(key)) fail('ADAPTIVE_EXPERIMENT_EXECUTABLE_PAYLOAD_FORBIDDEN');
      assertSafePayload(item, depth + 1, count);
    }
    return;
  }
  if (typeof value === 'string' && value.length > 4000) fail('ADAPTIVE_EXPERIMENT_PAYLOAD_BOUNDS');
  if (value !== null && !['string', 'number', 'boolean', 'undefined'].includes(typeof value)) {
    fail('ADAPTIVE_EXPERIMENT_PAYLOAD_TYPE_INVALID');
  }
  if (typeof value === 'number' && !Number.isFinite(value)) fail('ADAPTIVE_EXPERIMENT_PAYLOAD_TYPE_INVALID');
}

// Validated plans may be shared across asynchronous specialists. Freeze nested data too.
function freezeContract(value) {
  if (value !== null && typeof value === 'object') {
    for (const child of Object.values(value)) freezeContract(child);
    Object.freeze(value);
  }
  return value;
}

function digest(value) {
  return createHash('sha256').update(canonicalJson(value)).digest('hex');
}

/**
 * Validate a model-proposed experiment against trusted Mission identity and
 * adapter capabilities. This validates a plan; it never executes an action.
 * Adapter-specific input schemas and normal policy/permit checks remain mandatory.
 */
export function validateAdaptiveExperiment(input, {
  expectedFence,
  allowedCapabilities,
  now = Date.now(),
  maxSteps = 32,
  maxDurationMs = 180_000
} = {}) {
  if (!Number.isSafeInteger(maxSteps) || maxSteps < 1 || maxSteps > 64 ||
      !Number.isSafeInteger(maxDurationMs) || maxDurationMs < 1 || maxDurationMs > 900_000) {
    fail('ADAPTIVE_EXPERIMENT_LIMITS_INVALID');
  }
  if (!isRecord(input) || input.schema !== 'nyaninja/adaptive-experiment/v1') {
    fail('ADAPTIVE_EXPERIMENT_SCHEMA_INVALID');
  }
  assertKeys(input, ['schema', 'fence', 'planDigest', 'productGenomeDigest', 'target', 'goal', 'hypothesis', 'preconditions', 'steps', 'observations', 'falsifiers', 'budget'], 'ADAPTIVE_EXPERIMENT_FIELDS_INVALID');
  const fence = input.fence;
  assertKeys(fence, ['missionId', 'runId', 'attemptId', 'generation'], 'ADAPTIVE_EXPERIMENT_FENCE_MISMATCH');
  if (!isRecord(fence) || !isRecord(expectedFence) ||
      fence.missionId !== expectedFence.missionId ||
      fence.runId !== expectedFence.runId ||
      fence.attemptId !== expectedFence.attemptId ||
      fence.generation !== expectedFence.generation ||
      !ID.test(fence.missionId ?? '') || !ID.test(fence.runId ?? '') ||
      !ID.test(fence.attemptId ?? '') || !Number.isSafeInteger(fence.generation) ||
      fence.generation < 1 || !HASH.test(input.planDigest ?? '') ||
      input.planDigest !== expectedFence.planDigest) {
    fail('ADAPTIVE_EXPERIMENT_FENCE_MISMATCH');
  }
  if (input.productGenomeDigest !== undefined || expectedFence.productGenomeDigest !== undefined) {
    if (!HASH.test(input.productGenomeDigest ?? '') || input.productGenomeDigest !== expectedFence.productGenomeDigest) {
      fail('ADAPTIVE_EXPERIMENT_PRODUCT_GENOME_MISMATCH');
    }
  }
  assertKeys(input.target, ['kind', 'id', 'origin'], 'ADAPTIVE_EXPERIMENT_TARGET_INVALID');
  assertSafePayload(input.target);
  if (!isRecord(input.target) || !ID.test(input.target.kind ?? '') ||
      !ID.test(input.target.id ?? '') ||
      (input.target.origin !== undefined &&
        (typeof input.target.origin !== 'string' || input.target.origin.length > 300))) {
    fail('ADAPTIVE_EXPERIMENT_TARGET_INVALID');
  }
  if (input.target.origin !== undefined) {
    let origin;
    try { origin = new URL(input.target.origin); } catch { fail('ADAPTIVE_EXPERIMENT_TARGET_ORIGIN_INVALID'); }
    if (!['http:', 'https:'].includes(origin.protocol) || origin.username || origin.password ||
        origin.origin !== input.target.origin || origin.pathname !== '/' || origin.search || origin.hash) {
      fail('ADAPTIVE_EXPERIMENT_TARGET_ORIGIN_INVALID');
    }
  }
  if (typeof input.goal !== 'string' || input.goal.trim().length < 8 || input.goal.length > 1200 ||
      typeof input.hypothesis !== 'string' || input.hypothesis.trim().length < 8 || input.hypothesis.length > 1600) {
    fail('ADAPTIVE_EXPERIMENT_INTENT_INVALID');
  }
  if (!Array.isArray(input.preconditions) || input.preconditions.length > 12 ||
      !input.preconditions.every(item => typeof item === 'string' && item.trim() && item.length <= 500)) {
    fail('ADAPTIVE_EXPERIMENT_PRECONDITIONS_INVALID');
  }
  if (!Array.isArray(input.falsifiers) || input.falsifiers.length < 1 || input.falsifiers.length > 12 ||
      !input.falsifiers.every(item => typeof item === 'string' && item.trim() && item.length <= 500)) {
    fail('ADAPTIVE_EXPERIMENT_FALSIFIERS_REQUIRED');
  }
  if (!Array.isArray(input.steps) || input.steps.length < 1 ||
      input.steps.length > Math.min(64, maxSteps)) fail('ADAPTIVE_EXPERIMENT_STEPS_INVALID');
  const capabilities = new Set(Array.isArray(allowedCapabilities) ? allowedCapabilities : []);
  const seen = new Set();
  const steps = input.steps.map((step, index) => {
    if (!isRecord(step) || Object.keys(step).some(key => !['id', 'capability', 'input'].includes(key)) || !ID.test(step.id ?? '') || seen.has(step.id) ||
        !ID.test(step.capability ?? '') || !capabilities.has(step.capability) ||
        !isRecord(step.input)) fail('ADAPTIVE_EXPERIMENT_STEP_INVALID');
    seen.add(step.id);
    assertSafePayload(step.input);
    return { id: step.id, capability: step.capability, input: structuredClone(step.input) };
  });
  const observationIds = new Set();
  if (!Array.isArray(input.observations) || input.observations.length < 1 ||
      input.observations.length > 16 || !input.observations.every(item => {
        if (!isRecord(item) || Object.keys(item).some(key => !['id', 'question'].includes(key)) ||
            !ID.test(item.id ?? '') || observationIds.has(item.id) ||
            typeof item.question !== 'string' || !item.question.trim() || item.question.length > 500) return false;
        observationIds.add(item.id);
        return true;
      })) {
    fail('ADAPTIVE_EXPERIMENT_OBSERVATIONS_INVALID');
  }
  const budget = input.budget;
  assertKeys(budget, ['maxSteps', 'maxDurationMs', 'maxEvidenceBytes'], 'ADAPTIVE_EXPERIMENT_BUDGET_INVALID');
  if (!isRecord(budget) || !Number.isSafeInteger(budget.maxDurationMs) ||
      budget.maxDurationMs < 1 || budget.maxDurationMs > maxDurationMs ||
      !Number.isSafeInteger(budget.maxEvidenceBytes) || budget.maxEvidenceBytes < 1024 ||
      budget.maxEvidenceBytes > 16 * 1024 * 1024 ||
      budget.maxSteps !== steps.length) fail('ADAPTIVE_EXPERIMENT_BUDGET_INVALID');
  if (!Number.isSafeInteger(now) || now < 0) fail('ADAPTIVE_EXPERIMENT_CLOCK_INVALID');

  const normalized = {
    schema: input.schema,
    fence: {
      missionId: fence.missionId, runId: fence.runId,
      attemptId: fence.attemptId, generation: fence.generation
    },
    planDigest: input.planDigest,
    ...(input.productGenomeDigest ? { productGenomeDigest: input.productGenomeDigest } : {}),
    target: structuredClone(input.target),
    goal: input.goal.trim(),
    hypothesis: input.hypothesis.trim(),
    preconditions: [...input.preconditions],
    steps,
    observations: structuredClone(input.observations),
    falsifiers: [...input.falsifiers],
    budget: structuredClone(budget)
  };
  return freezeContract({
    ...normalized,
    digest: digest(normalized),
    validatedAt: now,
    stepCount: steps.length
  });
}

/** Recheck identity immediately before execution; a validated plan is not a permit. */
export function assertAdaptiveExperimentFence(contract, currentFence) {
  if (!isRecord(contract) || !isRecord(currentFence) ||
      contract.fence?.missionId !== currentFence.missionId ||
      contract.fence?.runId !== currentFence.runId ||
      contract.fence?.attemptId !== currentFence.attemptId ||
      contract.fence?.generation !== currentFence.generation ||
      contract.planDigest !== currentFence.planDigest ||
      contract.productGenomeDigest !== currentFence.productGenomeDigest) {
    fail('ADAPTIVE_EXPERIMENT_FENCE_STALE');
  }
  const { digest: supplied, validatedAt, stepCount, ...body } = contract;
  if (!HASH.test(supplied ?? '') || digest(body) !== supplied ||
      stepCount !== body.steps?.length || !Number.isSafeInteger(validatedAt)) {
    fail('ADAPTIVE_EXPERIMENT_DIGEST_INVALID');
  }
  return true;
}

/**
 * Append a validated proposal to the existing append-only run journal.
 * The current trusted fence is required; this records intent, not execution.
 */
export async function appendAdaptiveExperimentProposal(journal, contract, currentFence, { proposalKey = null, adapterBindings = [] } = {}) {
  assertAdaptiveExperimentFence(contract, currentFence);
  if (!journal || typeof journal.append !== 'function' ||
      journal.runId !== currentFence.runId ||
      (journal.missionId && journal.missionId !== currentFence.missionId) ||
      (journal.attemptId && journal.attemptId !== currentFence.attemptId)) {
    fail('ADAPTIVE_EXPERIMENT_JOURNAL_FENCE_MISMATCH');
  }
  if (proposalKey !== null && !HASH.test(proposalKey)) fail('ADAPTIVE_EXPERIMENT_PROPOSAL_KEY_INVALID');
  if (!Array.isArray(adapterBindings) || adapterBindings.length > 64 || !adapterBindings.every(binding =>
    isRecord(binding) && ID.test(binding.capabilityId ?? '') &&
    typeof binding.capabilityVersion === 'string' && binding.capabilityVersion.length > 0 && binding.capabilityVersion.length <= 64 &&
    ID.test(binding.toolName ?? '') && typeof binding.toolVersion === 'string' && binding.toolVersion.length > 0 && binding.toolVersion.length <= 64 &&
    ID.test(binding.verifierToolName ?? '') && typeof binding.verifierToolVersion === 'string' && binding.verifierToolVersion.length > 0 && binding.verifierToolVersion.length <= 64)) {
    fail('ADAPTIVE_EXPERIMENT_ADAPTER_BINDINGS_INVALID');
  }
  const serializedContract = canonicalJson(contract);
  if (new TextEncoder().encode(serializedContract).byteLength > 64 * 1024) {
    fail('ADAPTIVE_EXPERIMENT_CONTRACT_TOO_LARGE');
  }
  const bindingManifest = adapterBindings.map(binding => ({
    capabilityId: binding.capabilityId, capabilityVersion: binding.capabilityVersion,
    toolName: binding.toolName, toolVersion: binding.toolVersion,
    verifierToolName: binding.verifierToolName, verifierToolVersion: binding.verifierToolVersion
  })).sort((a, b) => a.capabilityId.localeCompare(b.capabilityId));
  return journal.append({
    kind: 'event',
    name: 'adaptive_experiment.proposed',
    status: 'not_run',
    input: {
      contractDigest: contract.digest,
      contract: structuredClone(contract),
      ...(proposalKey ? { proposalKey } : {}),
      planDigest: contract.planDigest,
      ...(contract.productGenomeDigest ? { productGenomeDigest: contract.productGenomeDigest } : {}),
      missionId: contract.fence.missionId,
      runId: contract.fence.runId,
      attemptId: contract.fence.attemptId,
      generation: contract.fence.generation,
      target: contract.target,
      goal: contract.goal,
      hypothesis: contract.hypothesis,
      stepCount: contract.stepCount,
      capabilities: [...new Set(contract.steps.map(step => step.capability))],
      adapterBindings: bindingManifest,
      budget: contract.budget
    }
  });
}
