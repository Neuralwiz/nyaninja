/**
 * Minimal typed composition of verified algorithms.
 * Parent verification never implies that the composition is verified.
 */
import { digestValue, fail, isRecord, sha256Text } from './capability-identity.mjs';
import { createAlgorithmContract, verifyAlgorithmContract } from './algorithm-contract.mjs';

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

const APPROVED_STEP_STATUSES = new Set(['ok', 'passed']);
const REJECTED_STEP_STATUSES = new Set([
  'failed', 'blocked', 'not_run', 'partial', 'unsupported', 'unknown',
  'cancelled', 'aborted', 'timeout'
]);

function compositionFailure(status, reason) {
  return Object.freeze({ ok: false, status, reason });
}

function schemaValueMatches(value, schema) {
  if (!isRecord(schema) || !schema.type) return true;
  if (schema.type === 'object') return isRecord(value);
  if (schema.type === 'array') return Array.isArray(value);
  if (schema.type === 'string') return typeof value === 'string';
  if (schema.type === 'number') return typeof value === 'number' && Number.isFinite(value);
  if (schema.type === 'integer') return Number.isSafeInteger(value);
  if (schema.type === 'boolean') return typeof value === 'boolean';
  return true;
}

function outputMatchesContract(output, contract) {
  if (!contract || !isRecord(contract.outputSchema)) return true;
  const schema = contract.outputSchema;
  if (schema.type && schema.type !== 'object') {
    return schemaValueMatches(output?.value ?? output, schema);
  }
  if (!isRecord(output)) return false;
  const required = Array.isArray(schema.required) ? schema.required : [];
  const properties = isRecord(schema.properties) ? schema.properties : {};
  return required.every(key => Object.hasOwn(output, key) && schemaValueMatches(output[key], properties[key]));
}

function classifyCompositionStep(output, { step, carried, workspaceRevision, remainingBudgetUsd, signal } = {}) {
  if (signal?.aborted) return compositionFailure('cancelled', 'COMPOSITION_ABORTED');
  if (Number.isFinite(remainingBudgetUsd) && remainingBudgetUsd <= 0) {
    return compositionFailure('blocked', 'COMPOSITION_BUDGET_EXHAUSTED');
  }
  if (output == null || typeof output !== 'object') {
    return compositionFailure('failed', 'COMPOSITION_OUTPUT_MISSING');
  }
  if (output.timedOut === true || output.status === 'timeout' || output.reason === 'BLENDER_TIMEOUT' ||
      output.reason === 'TIMEOUT' || output.reason === 'RUN_TIME_BUDGET') {
    return compositionFailure('failed', 'COMPOSITION_TIMEOUT');
  }
  if (output.aborted === true || output.status === 'cancelled' || output.status === 'aborted') {
    return compositionFailure('cancelled', 'COMPOSITION_ABORTED');
  }
  if (output.budgetExhausted === true || output.reason === 'COST_CEILING_EXCEEDED' ||
      output.reason === 'BUDGET_EXHAUSTED' || output.reason === 'COMPOSITION_BUDGET_EXHAUSTED') {
    return compositionFailure('blocked', 'COMPOSITION_BUDGET_EXHAUSTED');
  }
  const expectedRevision = Number.isSafeInteger(workspaceRevision)
    ? workspaceRevision
    : (Number.isSafeInteger(carried?.workspaceRevision) ? carried.workspaceRevision : null);
  if (Number.isSafeInteger(expectedRevision) && Number.isSafeInteger(output.workspaceRevision) &&
      output.workspaceRevision !== expectedRevision && step?.workspaceWrite !== true) {
    return compositionFailure('blocked', 'COMPOSITION_WORKSPACE_REVISION_STALE');
  }
  if (typeof output.status !== 'string' || !APPROVED_STEP_STATUSES.has(output.status)) {
    const status = REJECTED_STEP_STATUSES.has(output.status) ? output.status : 'failed';
    return compositionFailure(status, String(output.reason ?? 'COMPOSITION_STEP_NOT_APPROVED').slice(0, 80));
  }
  if (!outputMatchesContract(output, step?.contract)) {
    return compositionFailure('failed', 'COMPOSITION_OUTPUT_SCHEMA_INVALID');
  }
  return Object.freeze({ ok: true, status: 'ok', reason: 'COMPOSITION_STEP_APPROVED' });
}

export async function executeAlgorithmComposition({
  steps = [],
  runStep,
  initialInput = {},
  workspaceRevision = null,
  remainingBudgetUsd = null,
  signal = null
} = {}) {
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
  if (signal?.aborted) {
    return Object.freeze({
      status: 'cancelled',
      reason: 'COMPOSITION_ABORTED',
      receipts: Object.freeze([]),
      carried: Object.freeze({ ...initialInput }),
      verification: 'not_run',
      parentVerificationInherited: false,
      requiresIndependentVerification: true
    });
  }
  if (Number.isFinite(remainingBudgetUsd) && remainingBudgetUsd <= 0) {
    return Object.freeze({
      status: 'blocked',
      reason: 'COMPOSITION_BUDGET_EXHAUSTED',
      receipts: Object.freeze([]),
      carried: Object.freeze({ ...initialInput }),
      verification: 'not_run',
      parentVerificationInherited: false,
      requiresIndependentVerification: true
    });
  }
  let carried = { ...initialInput };
  const receipts = [];
  let failure = null;
  for (const step of steps) {
    const input = { ...carried, ...(step.input ?? {}) };
    let output;
    try {
      output = await runStep({ ...step, input, carried, workspaceRevision, remainingBudgetUsd, signal });
    } catch (error) {
      const message = String(error?.message ?? error);
      output = {
        status: /ABORT|CANCEL/i.test(message) ? 'cancelled' : /TIMEOUT|TIME_BUDGET/i.test(message) ? 'timeout' : 'failed',
        reason: message.slice(0, 120)
      };
    }
    const classified = classifyCompositionStep(output, {
      step, carried, workspaceRevision, remainingBudgetUsd, signal
    });
    receipts.push(Object.freeze({
      algorithmId: step.algorithmId ?? step.op ?? null,
      input,
      output: output ?? null,
      status: classified.ok ? 'ok' : classified.status,
      reason: classified.reason
    }));
    if (!classified.ok) {
      failure = classified;
      break;
    }
    carried = { ...carried, ...output };
  }
  const executed = !failure && receipts.length === steps.length && receipts.every(item => item.status === 'ok');
  return Object.freeze({
    status: executed ? 'executed' : (failure?.status ?? 'failed'),
    reason: executed ? 'COMPOSITION_EXECUTED' : (failure?.reason ?? 'COMPOSITION_STEP_NOT_APPROVED'),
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

const FIELD = /^[A-Za-z_][A-Za-z0-9_]{0,47}$/;
const kinds = value => String(value ?? '').split('|');
const kindsCompatible = (available, required) => kinds(available).some(kind => kinds(required).includes(kind));

function methodContract(method, inputFields, outputFields) {
  const schema = fields => ({
    type: 'object',
    properties: Object.fromEntries(Object.entries(fields).map(([key, value]) => [key, { type: value }])),
    required: Object.keys(fields)
  });
  return createAlgorithmContract({
    algorithmId: method.algorithmId, version: method.version, sourceDigest: method.sourceDigest,
    inputSchema: schema(inputFields), outputSchema: schema(outputFields),
    resourceLimits: { timeoutMs: method.resourceLimits?.fixtureTimeoutMs ?? 5_000 },
    verificationStatus: method.independentVerification ? 'passed' : 'not_run',
    acceptanceDigest: method.identity
  });
}

function pythonComposition(stages, expose = []) {
  const lines = [];
  stages.forEach(({ method }, index) => {
    if (/'''|"""/.test(method.source) || /^\s*(?:global|from\s+__future__)\b/m.test(method.source)) fail('ALGORITHM_COMPOSITION_SOURCE_UNSUPPORTED');
    lines.push('def _nyaninja_stage_' + index + '():');
    for (const line of method.source.replace(/\r\n/g, '\n').split('\n')) lines.push(line.trim() ? '    ' + line : '');
    lines.push('    return solve', '_nyaninja_solve_' + index + ' = _nyaninja_stage_' + index + '()');
  });
  lines.push('def solve(data):', '    if not isinstance(data, dict):', '        raise ValueError("composition input")', '    carried = dict(data)');
  stages.forEach(({ bind }, index) => {
    const mapped = Object.entries(bind).map(([target, from]) => JSON.stringify(target) + ': carried[' + JSON.stringify(from) + ']').join(', ');
    lines.push('    stage = dict(carried)');
    if (mapped) lines.push('    stage.update({' + mapped + '})');
    lines.push('    output = _nyaninja_solve_' + index + '(stage)',
      '    if not isinstance(output, dict):', '        raise ValueError("composition stage ' + index + '")',
      '    if output.get("rejected") is True:', '        return output',
      '    carried.update(output)');
  });
  if (expose.length) lines.push('    return {**output, ' + expose.map(key => JSON.stringify(key) + ': carried[' + JSON.stringify(key) + ']').join(', ') + '}', '');
  else lines.push('    return output', '');
  return lines.join('\n');
}

function javascriptComposition(stages, expose = []) {
  const lines = [];
  stages.forEach(({ method }, index) => {
    const body = method.source.replace(/\bexport\s+\{\s*solve\s*\}\s*;?/, '').replace(/\bexport\s+((?:async\s+)?function\s+solve\b)/, '$1');
    if (/\b(?:import|export)\b/.test(body)) fail('ALGORITHM_COMPOSITION_SOURCE_UNSUPPORTED');
    lines.push('const stage' + index + ' = (() => {', body, ';return solve;', '})();');
  });
  lines.push('export async function solve(data) {',
    "  if (!data || typeof data !== 'object' || Array.isArray(data)) throw new TypeError('composition input');",
    '  const carried = { ...data };', '  let output;');
  stages.forEach(({ bind }, index) => {
    const mapped = Object.entries(bind).map(([target, from]) => JSON.stringify(target) + ': carried[' + JSON.stringify(from) + ']').join(', ');
    lines.push('  output = await stage' + index + '({ ...carried' + (mapped ? ', ' + mapped : '') + ' });',
      "  if (!output || typeof output !== 'object' || Array.isArray(output)) throw new TypeError('composition stage " + index + "');",
      '  if (output.rejected === true) return output;', '  Object.assign(carried, output);');
  });
  if (expose.length) lines.push('  return { ...output, ' + expose.map(key => JSON.stringify(key) + ': carried[' + JSON.stringify(key) + ']').join(', ') + ' };', '}', '');
  else lines.push('  return output;', '}', '');
  return lines.join('\n');
}

/**
 * Build one executable candidate from stored methods. Each stage sees the
 * original input plus earlier outputs, optionally renamed by `bind`. The
 * result is an unverified candidate that must pass its own evaluation.
 */
export function composeAlgorithmMethods(steps = [], { provided = {}, expose = [] } = {}) {
  if (!Array.isArray(steps) || steps.length < 2 || steps.length > 4) fail('ALGORITHM_COMPOSITION_STEPS_INVALID');
  const language = steps[0]?.method?.language;
  const stages = steps.map(({ method, bind = {} }) => {
    if (!isRecord(method) || method.language !== language) fail('ALGORITHM_COMPOSITION_LANGUAGE_MISMATCH');
    if (method.contract?.input?.type !== 'object' || method.contract?.output?.type !== 'object') fail('ALGORITHM_COMPOSITION_IO_INCOMPATIBLE');
    if (!isRecord(bind) || Object.entries(bind).some(([target, from]) => !FIELD.test(target) || !FIELD.test(from ?? '') ||
        !Object.hasOwn(method.contract.input.fields, target))) fail('ALGORITHM_COMPOSITION_BINDING_INVALID');
    return { method, bind: Object.fromEntries(Object.entries(bind).sort(([a], [b]) => a.localeCompare(b))) };
  });
  if (Object.keys(stages[0].bind).length) fail('ALGORITHM_COMPOSITION_BINDING_INVALID');
  const intermediate = new Set(stages.slice(0, -1).flatMap(({ method }) => Object.keys(method.contract.output.fields)));
  const final = stages.at(-1).method.contract.output.fields;
  if (!Array.isArray(expose) || expose.length > 8 || new Set(expose).size !== expose.length ||
      expose.some(key => !FIELD.test(key ?? '') || !intermediate.has(key) || Object.hasOwn(final, key))) fail('ALGORITHM_COMPOSITION_EXPOSE_INVALID');
  const exposed = [...expose].sort();
  let carried = { ...provided, ...stages[0].method.contract.input.fields };
  const planned = stages.map(({ method, bind }, index) => {
    const required = method.contract.input.fields;
    const supplied = index === 0 ? { ...required } : Object.fromEntries(Object.entries(required).map(([field, type]) => {
      const from = bind[field] ?? field;
      if (!Object.hasOwn(carried, from) || !kindsCompatible(carried[from], type)) fail('ALGORITHM_COMPOSITION_IO_INCOMPATIBLE');
      return [field, type];
    }));
    const next = { ...carried, ...method.contract.output.fields };
    const following = stages[index + 1];
    // Describe what this stage hands on in the names the next stage expects.
    const handed = following ? Object.fromEntries(Object.entries(following.method.contract.input.fields).map(([field, type]) => {
      const from = following.bind[field] ?? field;
      if (!Object.hasOwn(next, from) || !kindsCompatible(next[from], type)) fail('ALGORITHM_COMPOSITION_IO_INCOMPATIBLE');
      return [field, type];
    })) : method.contract.output.fields;
    carried = next;
    return { contract: methodContract(method, supplied, handed), independentlyVerified: Boolean(method.independentVerification) };
  });
  const plannedBody = { ...planAlgorithmComposition({ steps: planned }) };
  delete plannedBody.compositionDigest;
  const source = language === 'python' ? pythonComposition(stages, exposed) : javascriptComposition(stages, exposed);
  const body = {
    ...plannedBody,
    bindings: stages.map(({ bind }) => bind),
    ...(exposed.length ? { expose: exposed } : {}),
    sourceDigest: sha256Text(source)
  };
  const plan = Object.freeze({ ...body, compositionDigest: digestValue(body) });
  return Object.freeze({
    plan, language, source,
    parents: Object.freeze(stages.map(({ method, bind }) => Object.freeze({
      identity: method.identity, algorithmId: method.algorithmId, version: method.version, sourceDigest: method.sourceDigest,
      ...(Object.keys(bind).length ? { bind } : {})
    }))),
    dependencies: Object.freeze([...new Set(stages.flatMap(({ method }) => method.dependencies ?? []))].sort())
  });
}
