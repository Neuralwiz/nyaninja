/**
 * Minimal typed composition of verified algorithms.
 * Parent verification never implies that the composition is verified.
 */
import { digestValue, fail, isRecord } from './capability-identity.mjs';
import { verifyAlgorithmContract } from './algorithm-contract.mjs';

export const ALGORITHM_COMPOSITION_SCHEMA = 'nyaninja/algorithm-composition/v1';

function propertyCompatible(outputProperty, inputProperty) {
  if (!isRecord(outputProperty) || !isRecord(inputProperty)) return true;
  if (inputProperty.type && outputProperty.type && inputProperty.type !== outputProperty.type) return false;
  return true;
}

function schemaCompatible(outputSchema, inputSchema) {
  if (!isRecord(outputSchema) || !isRecord(inputSchema)) return false;
  if (inputSchema.type && outputSchema.type && inputSchema.type !== outputSchema.type) return false;
  const required = Array.isArray(inputSchema.required) ? inputSchema.required : [];
  if (!required.length) return true;
  if (outputSchema.type && outputSchema.type !== 'object') return false;
  const outputProperties = isRecord(outputSchema.properties) ? outputSchema.properties : {};
  const inputProperties = isRecord(inputSchema.properties) ? inputSchema.properties : {};
  return required.every(key => {
    if (!Object.hasOwn(outputProperties, key)) return false;
    return propertyCompatible(outputProperties[key], inputProperties[key]);
  });
}

export function assessAlgorithmCompositionCompatibility({
  steps = [],
  resourceBudget = { timeoutMs: 30_000 },
  allowedEffects = ['workspace.read']
} = {}) {
  if (!Array.isArray(steps) || steps.length < 2 || steps.length > 4) {
    return Object.freeze({ compatible: false, reason: 'ALGORITHM_COMPOSITION_STEPS_INVALID' });
  }
  try {
    const contracts = steps.map(step => {
      if (!verifyAlgorithmContract(step?.contract)) fail('ALGORITHM_COMPOSITION_CONTRACT_INVALID');
      return step;
    });
    for (let index = 1; index < contracts.length; index += 1) {
      const previous = contracts[index - 1].contract;
      const next = contracts[index].contract;
      if (!schemaCompatible(previous.outputSchema, next.inputSchema)) fail('ALGORITHM_COMPOSITION_IO_INCOMPATIBLE');
      const unmet = next.preconditions.filter(item => !previous.postconditions.includes(item));
      if (unmet.length) fail('ALGORITHM_COMPOSITION_PRECONDITION_UNMET');
    }
    const timeoutMs = contracts.reduce((sum, step) => sum + (step.contract.resourceLimits.timeoutMs ?? 0), 0);
    if (timeoutMs > (resourceBudget.timeoutMs ?? 0)) fail('ALGORITHM_COMPOSITION_RESOURCE_INCOMPATIBLE');
    const effects = [...new Set(contracts.flatMap(step => step.effects ?? ['workspace.read']))];
    if (effects.some(effect => !allowedEffects.includes(effect))) fail('ALGORITHM_COMPOSITION_EFFECT_DENIED');
    return Object.freeze({
      compatible: true,
      reason: 'ALGORITHM_COMPOSITION_COMPATIBLE',
      timeoutMs,
      effects: Object.freeze(effects),
      grantsPermission: false
    });
  } catch (error) {
    return Object.freeze({
      compatible: false,
      reason: String(error?.message ?? error).slice(0, 80)
    });
  }
}

export function planAlgorithmComposition({ steps = [], resourceBudget = { timeoutMs: 30_000 }, allowedEffects = ['workspace.read'] } = {}) {
  if (!Array.isArray(steps) || steps.length < 2 || steps.length > 4) fail('ALGORITHM_COMPOSITION_STEPS_INVALID');
  const verified = steps.map(step => {
    if (!verifyAlgorithmContract(step?.contract)) fail('ALGORITHM_COMPOSITION_CONTRACT_INVALID');
    if (step.contract.verificationStatus !== 'passed' || step.independentlyVerified !== true) {
      fail('ALGORITHM_COMPOSITION_PARENT_UNVERIFIED');
    }
    return step;
  });
  for (let index = 1; index < verified.length; index += 1) {
    const previous = verified[index - 1].contract;
    const next = verified[index].contract;
    if (!schemaCompatible(previous.outputSchema, next.inputSchema)) fail('ALGORITHM_COMPOSITION_IO_INCOMPATIBLE');
    const unmet = next.preconditions.filter(item => !previous.postconditions.includes(item));
    if (unmet.length) fail('ALGORITHM_COMPOSITION_PRECONDITION_UNMET');
  }
  const timeoutMs = verified.reduce((sum, step) => sum + (step.contract.resourceLimits.timeoutMs ?? 0), 0);
  if (timeoutMs > (resourceBudget.timeoutMs ?? 0)) fail('ALGORITHM_COMPOSITION_RESOURCE_INCOMPATIBLE');
  const effects = [...new Set(verified.flatMap(step => step.effects ?? ['workspace.read']))];
  if (effects.some(effect => !allowedEffects.includes(effect))) fail('ALGORITHM_COMPOSITION_EFFECT_DENIED');
  const body = {
    schema: ALGORITHM_COMPOSITION_SCHEMA,
    steps: verified.map(step => ({
      algorithmId: step.contract.algorithmId,
      contractDigest: step.contract.contractDigest
    })),
    timeoutMs,
    effects,
    parentVerificationInherited: false,
    requiresIndependentVerification: true,
    grantsPermission: false
  };
  return Object.freeze({ ...body, compositionDigest: digestValue(body) });
}

export async function executeAlgorithmComposition({ steps = [], runStep, initialInput = {} } = {}) {
  if (!Array.isArray(steps) || !steps.length || typeof runStep !== 'function') {
    return Object.freeze({
      status: 'not_run',
      reason: 'COMPOSITION_EXECUTOR_MISSING',
      receipts: Object.freeze([]),
      carried: Object.freeze({ ...initialInput }),
      verification: 'not_run',
      parentVerificationInherited: false
    });
  }
  let carried = { ...initialInput };
  const receipts = [];
  for (const step of steps) {
    const input = { ...carried, ...(step.input ?? {}) };
    let output;
    try {
      output = await runStep({ ...step, input, carried });
    } catch (error) {
      output = { status: 'failed', reason: String(error?.message ?? error).slice(0, 120) };
    }
    const status = output?.status === 'failed' ? 'failed' : 'ok';
    receipts.push(Object.freeze({
      algorithmId: step.algorithmId ?? step.op ?? null,
      input,
      output: output ?? null,
      status
    }));
    if (status !== 'ok') break;
    if (output && typeof output === 'object') carried = { ...carried, ...output };
  }
  return Object.freeze({
    status: receipts.length === steps.length && receipts.every(item => item.status === 'ok') ? 'executed' : 'failed',
    receipts: Object.freeze(receipts),
    carried: Object.freeze(carried),
    verification: 'not_run',
    parentVerificationInherited: false,
    requiresIndependentVerification: true
  });
}

export function verifyAlgorithmComposition({ plan, verification } = {}) {
  if (!plan || plan.schema !== ALGORITHM_COMPOSITION_SCHEMA) fail('ALGORITHM_COMPOSITION_PLAN_INVALID');
  if (verification?.independent !== true || verification?.status !== 'passed' ||
      verification?.compositionDigest !== plan.compositionDigest ||
      verification?.evaluatorId === verification?.constructorId) {
    return Object.freeze({
      status: 'failed',
      reason: 'COMPOSITION_NOT_INDEPENDENTLY_VERIFIED',
      parentVerificationInherited: false
    });
  }
  return Object.freeze({
    status: 'passed',
    compositionDigest: plan.compositionDigest,
    parentVerificationInherited: false,
    independent: true
  });
}
