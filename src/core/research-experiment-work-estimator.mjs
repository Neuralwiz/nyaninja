import { createHash } from 'node:crypto';
import { canonicalJson } from './journal.mjs';

const SCHEMA = 'nyaninja/research-experiment-work-estimate/v1';
const LIMITS = Object.freeze({
  game_world_experiment: 10_000_000,
  game_ecosystem_experiment: 25_000_000,
  mission_habitat_experiment: 25_000_000,
  mission_failure_cascade_experiment: 25_000_000
});
const fail = code => { throw new Error(code); };
const digest = value => createHash('sha256').update(canonicalJson(value)).digest('hex');
const isRecord = value => value !== null && typeof value === 'object' &&
  !Array.isArray(value) && (Object.getPrototypeOf(value) === Object.prototype ||
  Object.getPrototypeOf(value) === null);
const integer = (value, min, max) => Number.isSafeInteger(value) && value >= min && value <= max;
const array = (value, min, max) => Array.isArray(value) && value.length >= min && value.length <= max;

function safeProduct(values) {
  let result = 1;
  for (const value of values) {
    if (!Number.isSafeInteger(value) || value < 0 || result > Number.MAX_SAFE_INTEGER / Math.max(1, value)) {
      fail('RESEARCH_EXPERIMENT_WORK_ESTIMATE_OVERFLOW');
    }
    result *= value;
  }
  return result;
}

function estimateWorld(input) {
  if (!isRecord(input) || !integer(input.maxTicks, 1, 1000) ||
      !array(input.candidates, 1, 3) || !array(input.scenarios, 1, 4) ||
      !array(input.discoverySeeds, 3, 3) || !array(input.holdoutSeeds, 2, 2)) {
    fail('RESEARCH_EXPERIMENT_WORK_INPUT_INVALID');
  }
  for (const scenario of input.scenarios) {
    if (!isRecord(scenario) || !array(scenario.actions, 1, 100)) fail('RESEARCH_EXPERIMENT_WORK_INPUT_INVALID');
  }
  const arms = safeProduct([1 + input.candidates.length,
    input.discoverySeeds.length + input.holdoutSeeds.length, input.scenarios.length]);
  // Each baseline/treatment arm is executed twice for determinism replay.
  const maxActionsPerScenario = Math.max(...input.scenarios.map(row => row.actions.length));
  const units = safeProduct([arms, 2, input.maxTicks, maxActionsPerScenario]);
  return { workUnits: units, dimensions: { arms, replayRunsPerArm: 2, maxTicks: input.maxTicks, maxActionsPerScenario } };
}

function estimateEcosystem(input) {
  if (!isRecord(input) || !array(input.candidates, 1, 4) ||
      !array(input.discoverySeeds, 2, 6) || !array(input.holdoutSeeds, 2, 6) ||
      !integer(input.maxTicks ?? 100, 1, 250) || !isRecord(input.baseline) ||
      !array(input.baseline.species, 1, 6)) fail('RESEARCH_EXPERIMENT_WORK_INPUT_INVALID');
  const candidateSpecies = input.candidates.map(row => row?.world?.species?.length ?? 0);
  if (candidateSpecies.some(count => !integer(count, 1, 6))) fail('RESEARCH_EXPERIMENT_WORK_INPUT_INVALID');
  const species = Math.max(input.baseline.species.length, ...candidateSpecies);
  const discoveryRuns = safeProduct([1 + input.candidates.length, input.discoverySeeds.length]);
  const holdoutRuns = safeProduct([2, input.holdoutSeeds.length]);
  const units = safeProduct([discoveryRuns + holdoutRuns, input.maxTicks ?? 100, 1 + species]);
  return { workUnits: units, dimensions: { discoveryRuns, holdoutRuns, maxTicks: input.maxTicks ?? 100, speciesPerWorld: species } };
}

function estimateHabitat(input) {
  if (!isRecord(input) || !array(input.candidates, 1, 4) ||
      !array(input.discoveryScenarios, 2, 16) || !array(input.holdoutScenarios, 2, 16) ||
      !integer(input.days ?? 90, 1, 365)) fail('RESEARCH_EXPERIMENT_WORK_INPUT_INVALID');
  const eventCount = [...input.discoveryScenarios, ...input.holdoutScenarios]
    .reduce((sum, row) => {
      if (!isRecord(row) || !array(row.events, 0, 32)) fail('RESEARCH_EXPERIMENT_WORK_INPUT_INVALID');
      return sum + row.events.length;
    }, 0);
  const discoveryRuns = safeProduct([1 + input.candidates.length, input.discoveryScenarios.length]);
  const holdoutRuns = safeProduct([2, input.holdoutScenarios.length]);
  const maxEventsPerScenario = Math.max(...[...input.discoveryScenarios, ...input.holdoutScenarios].map(row => row.events.length));
  const units = safeProduct([discoveryRuns + holdoutRuns, input.days, 6 + maxEventsPerScenario]);
  return { workUnits: units, dimensions: { discoveryRuns, holdoutRuns, days: input.days ?? 90, maxEventsPerScenario, totalDeclaredEvents: eventCount } };
}

function estimateFailureCascade(input) {
  if (!isRecord(input) || !isRecord(input.config) ||
      !array(input.config.components, 1, 24) || !array(input.config.dependencies, 0, 64) ||
      !array(input.scenarios, 1, 32) || !integer(input.days ?? 90, 1, 365)) {
    fail('RESEARCH_EXPERIMENT_WORK_INPUT_INVALID');
  }
  const faultCount = input.scenarios.reduce((sum, row) => {
    if (!isRecord(row) || !array(row.faults, 0, 32)) fail('RESEARCH_EXPERIMENT_WORK_INPUT_INVALID');
    return sum + row.faults.length;
  }, 0);
  const components = input.config.components.length;
  const dependencies = input.config.dependencies.length;
  const perDay = components + dependencies + 1 + Math.max(...input.scenarios.map(row => row.faults.length));
  const units = safeProduct([input.scenarios.length, input.days ?? 90, perDay]);
  return { workUnits: units, dimensions: { scenarios: input.scenarios.length, days: input.days ?? 90, components, dependencies, declaredFaults: faultCount, conservativeOperationsPerDay: perDay } };
}

/**
 * Conservative deterministic work-unit estimator for the four bounded research
 * adapters. Units are dimension-based admission estimates, not CPU measurements,
 * elapsed time, USD, or a promise of runtime consumption.
 */
export function estimateResearchExperimentWork({ adapterId, input } = {}) {
  const estimator = {
    game_world_experiment: estimateWorld,
    game_ecosystem_experiment: estimateEcosystem,
    mission_habitat_experiment: estimateHabitat,
    mission_failure_cascade_experiment: estimateFailureCascade
  }[adapterId];
  if (!estimator || !isRecord(input)) fail('RESEARCH_EXPERIMENT_WORK_ADAPTER_UNSUPPORTED');
  const estimate = estimator(structuredClone(input));
  const maxWorkUnits = LIMITS[adapterId];
  if (!Number.isSafeInteger(estimate.workUnits) || estimate.workUnits < 1 ||
      estimate.workUnits > maxWorkUnits) fail('RESEARCH_EXPERIMENT_WORK_LIMIT_EXCEEDED');
  const body = {
    schema: SCHEMA, adapterId, estimatorVersion: '1.0.0',
    workUnits: estimate.workUnits, maxWorkUnits,
    dimensions: estimate.dimensions,
    semantics: 'bounded_dimension_estimate_not_cpu_time_or_usd'
  };
  return Object.freeze({ ...body, estimateDigest: digest(body) });
}

export function verifyResearchExperimentWorkEstimate(estimate) {
  if (!isRecord(estimate) || estimate.schema !== SCHEMA ||
      typeof estimate.adapterId !== 'string' || typeof estimate.estimateDigest !== 'string') return false;
  try {
    const { estimateDigest, ...body } = estimate;
    if (digest(body) !== estimateDigest) return false;
    return digest(body) === estimateDigest;
  } catch {
    return false;
  }
}
