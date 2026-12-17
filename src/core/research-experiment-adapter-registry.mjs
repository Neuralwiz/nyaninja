import { createHash } from 'node:crypto';
import { canonicalJson } from './journal.mjs';
import { validateToolArguments, isPlainObject } from './tool-registry.mjs';

const HASH = /^[a-f0-9]{64}$/;
const ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const fail = code => { throw new Error(code); };
const digest = value => createHash('sha256').update(canonicalJson(value)).digest('hex');

function assertIdentity(value, code) {
  if (typeof value !== 'string' || !ID.test(value)) fail(code);
}

function normalizeFence(fence) {
  if (!isPlainObject(fence)) fail('RESEARCH_EXPERIMENT_FENCE_INVALID');
  for (const key of ['projectId', 'missionId', 'runId', 'attemptId']) {
    assertIdentity(fence[key], 'RESEARCH_EXPERIMENT_FENCE_INVALID');
  }
  if (!Number.isSafeInteger(fence.generation) || fence.generation < 1 ||
      !HASH.test(fence.planDigest ?? '')) fail('RESEARCH_EXPERIMENT_FENCE_INVALID');
  return {
    projectId: fence.projectId, missionId: fence.missionId, runId: fence.runId,
    attemptId: fence.attemptId, generation: fence.generation, planDigest: fence.planDigest
  };
}

function getTrustedReadTool(registry, id, version, code) {
  assertIdentity(id, code);
  if (typeof version !== 'string' || !version.trim() || version.length > 64) fail(code);
  const tool = registry?.get?.(id);
  if (!tool || tool.name !== id || tool.version !== version || tool.availability !== true ||
      tool.risk !== 'read' || !Array.isArray(tool.effects) || tool.effects.length !== 0 ||
      typeof tool.execute !== 'function' || !isPlainObject(tool.inputSchema)) fail(code);
  return tool;
}

/**
 * Pins a proposed research experiment to exact, trusted ToolRegistry entries.
 * Model-cost and deterministic work estimation are separate trusted contracts.
 * Both estimators must be pure and deterministic. This module binds their
 * outputs to the exact Mission plan, adapter version and normalized input; it
 * never grants permission, creates an owner permit, reserves budget, or executes.
 */
export function createResearchExperimentAdapterResolver({
  registry, estimateCost, costEstimatorId = 'trusted-experiment-estimator',
  costEstimatorVersion = '1.0.0', maxCostMicroUsd = 5_000_000,
  estimateWork, verifyWorkEstimate,
  workEstimatorId = 'trusted-experiment-work-estimator',
  workEstimatorVersion = '1.0.0'
} = {}) {
  if (typeof registry?.get !== 'function' || typeof estimateCost !== 'function' ||
      (estimateWork !== undefined && (typeof estimateWork !== 'function' ||
        typeof verifyWorkEstimate !== 'function'))) {
    fail('RESEARCH_EXPERIMENT_RESOLVER_DEPENDENCY_INVALID');
  }
  if (estimateWork !== undefined) {
    assertIdentity(workEstimatorId, 'RESEARCH_EXPERIMENT_WORK_ESTIMATOR_INVALID');
    if (typeof workEstimatorVersion !== 'string' || !workEstimatorVersion.trim() ||
        workEstimatorVersion.length > 64) fail('RESEARCH_EXPERIMENT_WORK_ESTIMATOR_INVALID');
  }
  assertIdentity(costEstimatorId, 'RESEARCH_EXPERIMENT_COST_ESTIMATOR_INVALID');
  if (typeof costEstimatorVersion !== 'string' || !costEstimatorVersion.trim() ||
      costEstimatorVersion.length > 64 || !Number.isSafeInteger(maxCostMicroUsd) ||
      maxCostMicroUsd < 1 || maxCostMicroUsd > 1_000_000_000_000) {
    fail('RESEARCH_EXPERIMENT_COST_ESTIMATOR_INVALID');
  }

  function resolve({ experimentId, fence, adapterId, adapterVersion, verifierId,
    verifierVersion, input } = {}) {
    assertIdentity(experimentId, 'RESEARCH_EXPERIMENT_ID_INVALID');
    const normalizedFence = normalizeFence(fence);
    if (!isPlainObject(input)) fail('RESEARCH_EXPERIMENT_INPUT_INVALID');
    const adapter = getTrustedReadTool(registry, adapterId, adapterVersion,
      'RESEARCH_EXPERIMENT_ADAPTER_NOT_PINNED');
    const verifier = getTrustedReadTool(registry, verifierId, verifierVersion,
      'RESEARCH_EXPERIMENT_VERIFIER_NOT_PINNED');
    if (adapterId === verifierId) fail('RESEARCH_EXPERIMENT_VERIFIER_MUST_BE_DISTINCT');

    const validation = validateToolArguments(adapter.inputSchema, input);
    if (!validation.ok) fail('RESEARCH_EXPERIMENT_ADAPTER_INPUT_INVALID:' + validation.code);
    const normalizedInput = structuredClone(input);
    const estimatedCostMicroUsd = estimateCost({
      adapterId, adapterVersion, input: structuredClone(normalizedInput)
    });
    if (!Number.isSafeInteger(estimatedCostMicroUsd) || estimatedCostMicroUsd < 1 ||
        estimatedCostMicroUsd > maxCostMicroUsd) fail('RESEARCH_EXPERIMENT_COST_ESTIMATE_INVALID');
    let workEstimate;
    let workEstimator;
    if (estimateWork) {
      workEstimate = estimateWork({
        adapterId, adapterVersion, input: structuredClone(normalizedInput)
      });
      if (!isPlainObject(workEstimate) || workEstimate.adapterId !== adapterId ||
          !Number.isSafeInteger(workEstimate.workUnits) || workEstimate.workUnits < 1 ||
          typeof workEstimate.estimateDigest !== 'string' || !HASH.test(workEstimate.estimateDigest) ||
          verifyWorkEstimate(workEstimate) !== true) {
        fail('RESEARCH_EXPERIMENT_WORK_ESTIMATE_INVALID');
      }
      workEstimate = structuredClone(workEstimate);
      workEstimator = { id: workEstimatorId, version: workEstimatorVersion };
    }

    const body = {
      schema: 'nyaninja/research-experiment-adapter-binding/v2',
      experimentId, fence: normalizedFence,
      adapter: { id: adapterId, version: adapterVersion, inputSchemaDigest: digest(adapter.inputSchema) },
      verifier: { id: verifierId, version: verifierVersion, inputSchemaDigest: digest(verifier.inputSchema) },
      input: normalizedInput, inputDigest: digest(normalizedInput), estimatedCostMicroUsd,
      costEstimator: { id: costEstimatorId, version: costEstimatorVersion },
      ...(workEstimate ? { workEstimate, workEstimator } : {})
    };
    return Object.freeze({ ...body, bindingDigest: digest(body) });
  }

  function verify(binding) {
    if (!isPlainObject(binding) ||
        binding.schema !== 'nyaninja/research-experiment-adapter-binding/v2' ||
        !HASH.test(binding.bindingDigest ?? '')) {
      return { ok: false, reason: 'RESEARCH_EXPERIMENT_BINDING_INVALID' };
    }
    try {
      const current = resolve({
        experimentId: binding.experimentId, fence: binding.fence,
        adapterId: binding.adapter?.id, adapterVersion: binding.adapter?.version,
        verifierId: binding.verifier?.id, verifierVersion: binding.verifier?.version,
        input: binding.input
      });
      if (current.bindingDigest !== binding.bindingDigest ||
          canonicalJson(current) !== canonicalJson(binding)) {
        return { ok: false, reason: 'RESEARCH_EXPERIMENT_BINDING_DRIFT' };
      }
      return { ok: true, bindingDigest: current.bindingDigest };
    } catch (error) {
      return { ok: false, reason: error?.message || 'RESEARCH_EXPERIMENT_BINDING_INVALID' };
    }
  }

  return Object.freeze({ resolve, verify });
}
