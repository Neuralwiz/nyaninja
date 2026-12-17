import { createHash } from 'node:crypto';
import { canonicalJson } from './journal.mjs';

const SCHEMA = 'nyaninja/research-experiment-work-estimate/v1';
const SEMANTICS = 'bounded_dimension_estimate_not_cpu_time_or_usd';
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
const exactKeys = (value, expected) => isRecord(value) &&
  Object.keys(value).sort().join(',') === [...expected].sort().join(',');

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
      !array(input.candidates, 1, 3) || !input.candidates.every(isRecord) ||
      !array(input.scenarios, 1, 4) || !array(input.discoverySeeds, 3, 3) ||
      !array(input.holdoutSeeds, 2, 2)) {
    fail('RESEARCH_EXPERIMENT_WORK_INPUT_INVALID');
  }
  for (const scenario of input.scenarios) {
    if (!isRecord(scenario) || !array(scenario.actions, 1, 100)) fail('RESEARCH_EXPERIMENT_WORK_INPUT_INVALID');
  }
  const arms = safeProduct([1 + input.candidates.length,
    input.discoverySeeds.length + input.holdoutSeeds.length, input.scenarios.length]);
  const maxActionsPerScenario = Math.max(...input.scenarios.map(row => row.actions.length));
  const units = safeProduct([arms, 2, input.maxTicks, maxActionsPerScenario]);
  return { workUnits: units, dimensions: { arms, replayRunsPerArm: 2, maxTicks: input.maxTicks, maxActionsPerScenario } };
}

function estimateEcosystem(input) {
  if (!isRecord(input) || !array(input.candidates, 1, 4) || !input.candidates.every(isRecord) ||
      !array(input.discoverySeeds, 2, 6) || !array(input.holdoutSeeds, 2, 6) ||
      !integer(input.maxTicks ?? 100, 1, 250) || !isRecord(input.baseline) ||
      !array(input.baseline.species, 1, 6)) fail('RESEARCH_EXPERIMENT_WORK_INPUT_INVALID');
  const candidateSpecies = input.candidates.map(row => row?.world?.species?.length ?? 0);
  if (candidateSpecies.some(count => !integer(count, 1, 6))) fail('RESEARCH_EXPERIMENT_WORK_INPUT_INVALID');
  const species = Math.max(input.baseline.species.length, ...candidateSpecies);
  const discoveryRuns = safeProduct([1 + input.candidates.length, input.discoverySeeds.length]);
  const holdoutRuns = safeProduct([2, input.holdoutSeeds.length]);
  const maxTicks = input.maxTicks ?? 100;
  const units = safeProduct([discoveryRuns + holdoutRuns, maxTicks, 1 + species]);
  return { workUnits: units, dimensions: { discoveryRuns, holdoutRuns, maxTicks, speciesPerWorld: species } };
}

function estimateHabitat(input) {
  if (!isRecord(input) || !array(input.candidates, 1, 4) || !input.candidates.every(isRecord) ||
      !array(input.discoveryScenarios, 2, 16) || !array(input.holdoutScenarios, 2, 16) ||
      !integer(input.days ?? 90, 1, 365)) fail('RESEARCH_EXPERIMENT_WORK_INPUT_INVALID');
  const eventCount = [...input.discoveryScenarios, ...input.holdoutScenarios]
    .reduce((sum, row) => {
      if (!isRecord(row) || !array(row.events, 0, 32)) fail('RESEARCH_EXPERIMENT_WORK_INPUT_INVALID');
      return sum + row.events.length;
    }, 0);
  const discoveryRuns = safeProduct([1 + input.candidates.length, input.discoveryScenarios.length]);
  const holdoutRuns = safeProduct([2, input.holdoutScenarios.length]);
  const days = input.days ?? 90;
  const maxEventsPerScenario = Math.max(...[...input.discoveryScenarios, ...input.holdoutScenarios].map(row => row.events.length));
  const units = safeProduct([discoveryRuns + holdoutRuns, days, 6 + maxEventsPerScenario]);
  return { workUnits: units, dimensions: { discoveryRuns, holdoutRuns, days, maxEventsPerScenario, totalDeclaredEvents: eventCount } };
}

function estimateFailureCascade(input) {
  if (!isRecord(input) || !isRecord(input.config) ||
      !array(input.config.components, 1, 24) || !array(input.config.dependencies, 0, 64) ||
      !array(input.scenarios, 1, 32) || !integer(input.days ?? 90, 1, 365)) {
    fail('RESEARCH_EXPERIMENT_WORK_INPUT_INVALID');
  }
  const faultCounts = input.scenarios.map(row => {
    if (!isRecord(row) || !array(row.faults, 0, 32)) fail('RESEARCH_EXPERIMENT_WORK_INPUT_INVALID');
    return row.faults.length;
  });
  const components = input.config.components.length;
  const dependencies = input.config.dependencies.length;
  const days = input.days ?? 90;
  const declaredFaults = faultCounts.reduce((sum, count) => sum + count, 0);
  const conservativeOperationsPerDay = components + dependencies + 1 + Math.max(...faultCounts);
  const units = safeProduct([input.scenarios.length, days, conservativeOperationsPerDay]);
  return { workUnits: units, dimensions: { scenarios: input.scenarios.length, days, components, dependencies, declaredFaults, conservativeOperationsPerDay } };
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
    semantics: SEMANTICS
  };
  return Object.freeze({ ...body, dimensions: Object.freeze({ ...body.dimensions }), estimateDigest: digest(body) });
}

function validDimensions(adapterId, dimensions, workUnits) {
  switch (adapterId) {
    case 'game_world_experiment':
      return exactKeys(dimensions, ['arms', 'replayRunsPerArm', 'maxTicks', 'maxActionsPerScenario']) &&
        integer(dimensions.arms, 10, 80) && dimensions.replayRunsPerArm === 2 &&
        integer(dimensions.maxTicks, 1, 1000) && integer(dimensions.maxActionsPerScenario, 1, 100) &&
        safeProduct([dimensions.arms, dimensions.replayRunsPerArm, dimensions.maxTicks, dimensions.maxActionsPerScenario]) === workUnits;
    case 'game_ecosystem_experiment':
      return exactKeys(dimensions, ['discoveryRuns', 'holdoutRuns', 'maxTicks', 'speciesPerWorld']) &&
        integer(dimensions.discoveryRuns, 4, 30) && integer(dimensions.holdoutRuns, 4, 12) &&
        integer(dimensions.maxTicks, 1, 250) && integer(dimensions.speciesPerWorld, 1, 6) &&
        safeProduct([dimensions.discoveryRuns + dimensions.holdoutRuns, dimensions.maxTicks, 1 + dimensions.speciesPerWorld]) === workUnits;
    case 'mission_habitat_experiment':
      return exactKeys(dimensions, ['discoveryRuns', 'holdoutRuns', 'days', 'maxEventsPerScenario', 'totalDeclaredEvents']) &&
        integer(dimensions.discoveryRuns, 4, 80) && integer(dimensions.holdoutRuns, 4, 32) &&
        integer(dimensions.days, 1, 365) && integer(dimensions.maxEventsPerScenario, 0, 32) &&
        integer(dimensions.totalDeclaredEvents, 0, 1024) &&
        safeProduct([dimensions.discoveryRuns + dimensions.holdoutRuns, dimensions.days, 6 + dimensions.maxEventsPerScenario]) === workUnits;
    case 'mission_failure_cascade_experiment':
      return exactKeys(dimensions, ['scenarios', 'days', 'components', 'dependencies', 'declaredFaults', 'conservativeOperationsPerDay']) &&
        integer(dimensions.scenarios, 1, 32) && integer(dimensions.days, 1, 365) &&
        integer(dimensions.components, 1, 24) && integer(dimensions.dependencies, 0, 64) &&
        integer(dimensions.declaredFaults, 0, dimensions.scenarios * 32) &&
        integer(dimensions.conservativeOperationsPerDay, dimensions.components + dimensions.dependencies + 1,
          dimensions.components + dimensions.dependencies + 33) &&
        safeProduct([dimensions.scenarios, dimensions.days, dimensions.conservativeOperationsPerDay]) === workUnits;
    default: return false;
  }
}

/**
 * Verify structure, adapter-specific dimensions, ceilings and the content digest.
 * A SHA-256 digest detects mutation; it is not a signature or provenance attestation.
 */
export function verifyResearchExperimentWorkEstimate(estimate) {
  try {
    if (!exactKeys(estimate, ['schema', 'adapterId', 'estimatorVersion', 'workUnits', 'maxWorkUnits', 'dimensions', 'semantics', 'estimateDigest']) || estimate.schema !== SCHEMA ||
        !Object.hasOwn(LIMITS, estimate.adapterId) ||
        estimate.estimatorVersion !== '1.0.0' ||
        estimate.maxWorkUnits !== LIMITS[estimate.adapterId] ||
        !integer(estimate.workUnits, 1, estimate.maxWorkUnits) ||
        estimate.semantics !== SEMANTICS ||
        typeof estimate.estimateDigest !== 'string' || !/^[a-f0-9]{64}$/.test(estimate.estimateDigest) ||
        !validDimensions(estimate.adapterId, estimate.dimensions, estimate.workUnits)) return false;
    const { estimateDigest, ...body } = estimate;
    return digest(body) === estimateDigest;
  } catch {
    return false;
  }
}
