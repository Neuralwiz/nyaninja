import { createHash } from 'node:crypto';
import { createWorld, runScenario, snapshotWorld, restoreWorld } from './deterministic-world.mjs';

export const WORLD_EXPERIMENT_SCHEMA = 'nyaninja/world-experiment/v1';
const DIGEST = /^[a-f0-9]{64}$/;
const fail = code => { throw new Error(code); };
const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const canonical = value => Array.isArray(value) ? '[' + value.map(canonical).join(',') + ']' :
  value && typeof value === 'object' ? '{' + Object.keys(value).sort()
    .map(key => JSON.stringify(key) + ':' + canonical(value[key])).join(',') + '}' :
    JSON.stringify(value);
const hash = value => createHash('sha256').update(canonical(value)).digest('hex');
const validId = value => typeof value === 'string' && /^[a-z][a-z0-9._-]{1,63}$/.test(value);
const STRATEGIES = new Set(['rush', 'sidestep', 'guard']);
const IGNITION_RULES = new Set(['legacy', 'edge-triggered', 'single-use']);
const ACTIONS = new Set(['wait', 'ignite', 'strike']);
const METRICS = new Set(['boss_health_remaining', 'player_health_remaining', 'ticks_survived']);
const MAX_SCENARIOS = 12;
const MAX_ACTIONS = 200;

function validateConfig(config, code) {
  if (!isRecord(config) || !STRATEGIES.has(config.strategy) || !IGNITION_RULES.has(config.ignitionRule)) fail(code);
  return { strategy: config.strategy, ignitionRule: config.ignitionRule };
}

function validateScenario(scenario, ids) {
  if (!isRecord(scenario) || !validId(scenario.id) || ids.has(scenario.id) ||
      !Array.isArray(scenario.actions) || scenario.actions.length < 1 || scenario.actions.length > MAX_ACTIONS) {
    fail('WORLD_EXPERIMENT_SCENARIO_INVALID');
  }
  ids.add(scenario.id);
  const actions = scenario.actions.map(action => {
    if (!isRecord(action) || !ACTIONS.has(action.type) || Object.keys(action).some(key => key !== 'type')) {
      fail('WORLD_EXPERIMENT_ACTION_INVALID');
    }
    return { type: action.type };
  });
  return { id: scenario.id, actions };
}

function metricOf(run, metric) {
  if (metric === 'boss_health_remaining') return run.finalState.boss.health;
  if (metric === 'player_health_remaining') return run.finalState.player.health;
  return run.finalState.tick;
}

function executeArm({ seed, config, maxTicks, actions, metric }) {
  const initial = createWorld({ seed, ...config, maxTicks });
  const snapshot = snapshotWorld(initial);
  const first = runScenario({ initialState: restoreWorld(snapshot), actions });
  const replay = runScenario({ initialState: restoreWorld(snapshot), actions });
  const reproducible = first.traceDigest === replay.traceDigest &&
    first.stateDigest === replay.stateDigest;
  const body = {
    seed, config, maxTicks, actions,
    initialStateDigest: snapshot.stateDigest,
    traceDigest: first.traceDigest,
    stateDigest: first.stateDigest,
    outcome: first.finalState.outcome,
    metric: metricOf(first, metric),
    ticks: first.finalState.tick,
    reproducible
  };
  return Object.freeze({ ...body, evidenceDigest: hash(body), status: reproducible ? 'observed' : 'inconclusive' });
}

/**
 * Run matched, deterministic baseline/treatment simulations on disjoint discovery
 * and holdout seeds. This produces reproducible simulation observations, not a
 * causal lesson or a game-quality certification; those still require independent
 * evaluation and the existing causal-learning admission protocol.
 */
export function runWorldExperiment(input = {}) {
  if (!isRecord(input) || !validId(input.experimentId) ||
      !Number.isSafeInteger(input.maxTicks) || input.maxTicks < 1 || input.maxTicks > 1000 ||
      !METRICS.has(input.metric) || !Array.isArray(input.scenarios) ||
      input.scenarios.length < 1 || input.scenarios.length > MAX_SCENARIOS ||
      !Array.isArray(input.discoverySeeds) || input.discoverySeeds.length < 3 || input.discoverySeeds.length > 24 ||
      !Array.isArray(input.holdoutSeeds) || input.holdoutSeeds.length < 2 || input.holdoutSeeds.length > 24 ||
      !Array.isArray(input.candidates) || input.candidates.length < 1 || input.candidates.length > 8) {
    fail('WORLD_EXPERIMENT_INPUT_INVALID');
  }
  const baseline = validateConfig(input.baseline, 'WORLD_EXPERIMENT_BASELINE_INVALID');
  const candidates = input.candidates.map(candidate => {
    if (!isRecord(candidate) || !validId(candidate.id)) fail('WORLD_EXPERIMENT_CANDIDATE_INVALID');
    return { id: candidate.id, config: validateConfig(candidate.config, 'WORLD_EXPERIMENT_CANDIDATE_CONFIG_INVALID') };
  });
  if (new Set(candidates.map(row => row.id)).size !== candidates.length ||
      candidates.some(row => row.config.strategy === baseline.strategy && row.config.ignitionRule === baseline.ignitionRule)) {
    fail('WORLD_EXPERIMENT_CANDIDATE_DUPLICATE_OR_UNCHANGED');
  }
  const ids = new Set();
  const scenarios = input.scenarios.map(row => validateScenario(row, ids));
  const discovery = [...input.discoverySeeds];
  const holdout = [...input.holdoutSeeds];
  const allSeeds = [...discovery, ...holdout];
  if (allSeeds.some(seed => !Number.isSafeInteger(seed) || seed < 0) ||
      new Set(discovery).size !== discovery.length || new Set(holdout).size !== holdout.length ||
      new Set(allSeeds).size !== allSeeds.length) fail('WORLD_EXPERIMENT_SEED_SPLIT_INVALID');

  const arms = [];
  for (const split of ['discovery', 'holdout']) {
    const seeds = split === 'discovery' ? discovery : holdout;
    for (const seed of seeds) for (const scenario of scenarios) {
      const inputDigest = hash({ seed, scenario });
      const base = executeArm({ seed, config: baseline, maxTicks: input.maxTicks, actions: scenario.actions, metric: input.metric });
      for (const candidate of candidates) {
        const treatment = executeArm({ seed, config: candidate.config, maxTicks: input.maxTicks, actions: scenario.actions, metric: input.metric });
        arms.push(Object.freeze({
          split, caseId: split + '-' + seed + '-' + scenario.id + '-' + candidate.id,
          candidateId: candidate.id, seed, scenarioId: scenario.id, inputDigest,
          baseline: base, treatment,
          delta: Number((treatment.metric - base.metric).toFixed(8)),
          reproducible: base.reproducible && treatment.reproducible
        }));
      }
    }
  }
  const payload = {
    schema: WORLD_EXPERIMENT_SCHEMA,
    experimentId: input.experimentId,
    metric: input.metric,
    maxTicks: input.maxTicks,
    baseline,
    candidates,
    scenarios,
    discoverySeeds: discovery,
    holdoutSeeds: holdout,
    arms
  };
  const candidatesSummary = candidates.map(candidate => {
    const summarize = split => {
      const rows = arms.filter(row => row.candidateId === candidate.id && row.split === split);
      const deltas = rows.map(row => row.delta).sort((a, b) => a - b);
      const median = deltas.length % 2 ? deltas[(deltas.length - 1) / 2]
        : (deltas[deltas.length / 2 - 1] + deltas[deltas.length / 2]) / 2;
      return {
        pairs: rows.length, medianDelta: median,
        improvedPairs: rows.filter(row => row.delta > 0).length,
        degradedPairs: rows.filter(row => row.delta < 0).length,
        unchangedPairs: rows.filter(row => row.delta === 0).length,
        allReproducible: rows.every(row => row.reproducible)
      };
    };
    return Object.freeze({ candidateId: candidate.id, discovery: summarize('discovery'), holdout: summarize('holdout') });
  });
  const experimentDigest = hash({ ...payload, candidatesSummary });
  return Object.freeze({
    ...payload,
    experimentDigest,
    candidatesSummary,
    status: arms.every(row => row.reproducible) ? 'observed' : 'inconclusive',
    admission: 'simulation_evidence_only',
    causalLesson: 'not_admitted',
    caveat: 'Matched deterministic simulations are scoped to these seeds, scenarios, rules and metric. They do not prove real-player fun, general world stability or causal effects.'
  });
}

/** Recompute the immutable experiment envelope digest before downstream use. */
export function verifyWorldExperiment(result) {
  if (!isRecord(result) || result.schema !== WORLD_EXPERIMENT_SCHEMA ||
      !Array.isArray(result.arms) || !Array.isArray(result.candidates) ||
      !Array.isArray(result.scenarios) || !Array.isArray(result.discoverySeeds) ||
      !Array.isArray(result.holdoutSeeds) || !DIGEST.test(result.experimentDigest ?? '')) return false;
  const payload = {
    schema: result.schema,
    experimentId: result.experimentId,
    metric: result.metric,
    maxTicks: result.maxTicks,
    baseline: result.baseline,
    candidates: result.candidates,
    scenarios: result.scenarios,
    discoverySeeds: result.discoverySeeds,
    holdoutSeeds: result.holdoutSeeds,
    arms: result.arms
  };
  return hash({ ...payload, candidatesSummary: result.candidatesSummary }) === result.experimentDigest &&
    result.arms.every(row => row.baseline?.evidenceDigest === hash({
      seed: row.baseline.seed, config: row.baseline.config, maxTicks: row.baseline.maxTicks,
      actions: row.baseline.actions, initialStateDigest: row.baseline.initialStateDigest,
      traceDigest: row.baseline.traceDigest, stateDigest: row.baseline.stateDigest,
      outcome: row.baseline.outcome, metric: row.baseline.metric, ticks: row.baseline.ticks,
      reproducible: row.baseline.reproducible
    }) && row.treatment?.evidenceDigest === hash({
      seed: row.treatment.seed, config: row.treatment.config, maxTicks: row.treatment.maxTicks,
      actions: row.treatment.actions, initialStateDigest: row.treatment.initialStateDigest,
      traceDigest: row.treatment.traceDigest, stateDigest: row.treatment.stateDigest,
      outcome: row.treatment.outcome, metric: row.treatment.metric, ticks: row.treatment.ticks,
      reproducible: row.treatment.reproducible
    }));
}
