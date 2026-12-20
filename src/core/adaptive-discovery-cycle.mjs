import { createHash } from 'node:crypto';
import { runBalanceTrial, verifyBalanceTrial, validateBalanceConfig } from '../reality/balance-fixture.mjs';
import { runWorldExperiment, verifyWorldExperiment } from '../reality/world-experiment-protocol.mjs';

const fail = code => { throw new Error(code); };
const ID = /^[a-z][a-z0-9._-]{1,63}$/;
const DIGEST = /^[a-f0-9]{64}$/;
const canonical = value => Array.isArray(value) ? '[' + value.map(canonical).join(',') + ']' :
  value && typeof value === 'object' ? '{' + Object.keys(value).sort()
    .map(key => JSON.stringify(key) + ':' + canonical(value[key])).join(',') + '}' :
    JSON.stringify(value);
const hash = value => createHash('sha256').update(canonical(value)).digest('hex');
const median = values => {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
};

const RUNTIMES = Object.freeze({
  balance_fixture: 'balance_fixture',
  deterministic_world: 'deterministic_world'
});

function selectRuntime(domain) {
  const runtime = RUNTIMES[domain];
  if (!runtime) fail('DISCOVERY_RUNTIME_UNAVAILABLE');
  return runtime;
}

function transferStatus(priorLesson, domain) {
  if (priorLesson == null) return { status: 'none' };
  if (!priorLesson || typeof priorLesson !== 'object' || Array.isArray(priorLesson) ||
      typeof priorLesson.domain !== 'string' || typeof priorLesson.claim !== 'string' ||
      !DIGEST.test(priorLesson.evidenceDigest ?? '')) {
    fail('DISCOVERY_PRIOR_LESSON_INVALID');
  }
  if (priorLesson.domain === domain) {
    return { status: 'same_domain_unverified_until_replay', domain: priorLesson.domain, claim: priorLesson.claim };
  }
  return {
    status: 'requires_reverification',
    fromDomain: priorLesson.domain,
    toDomain: domain,
    claim: priorLesson.claim,
    evidenceDigest: priorLesson.evidenceDigest
  };
}

function runBalanceCycle(input) {
  const baseline = validateBalanceConfig(input.baseline);
  if (!Array.isArray(input.hypotheses) || input.hypotheses.length < 2 || input.hypotheses.length > 4) {
    fail('DISCOVERY_HYPOTHESES_INVALID');
  }
  const hypotheses = input.hypotheses.map(item => {
    if (!item || !ID.test(item.id ?? '') || typeof item.statement !== 'string' || item.statement.length < 8 || item.statement.length > 280) {
      fail('DISCOVERY_HYPOTHESIS_INVALID');
    }
    return { id: item.id, statement: item.statement, config: validateBalanceConfig(item.config) };
  });
  if (new Set(hypotheses.map(item => item.id)).size !== hypotheses.length) fail('DISCOVERY_HYPOTHESIS_INVALID');
  const seeds = input.discoverySeeds;
  const holdout = input.holdoutSeeds;
  if (!Array.isArray(seeds) || seeds.length !== 3 || !Array.isArray(holdout) || holdout.length !== 2) fail('DISCOVERY_SEEDS_INVALID');
  if (new Set([...seeds, ...holdout]).size !== 5) fail('DISCOVERY_SEEDS_INVALID');
  if ([...seeds, ...holdout].some(seed => !Number.isSafeInteger(seed) || seed < 0)) fail('DISCOVERY_SEEDS_INVALID');
  const maxTicks = input.maxTicks ?? 40;

  const trial = (config, seed) => {
    const result = runBalanceTrial({ config, seed, maxTicks });
    if (!verifyBalanceTrial(result)) fail('DISCOVERY_EVIDENCE_UNVERIFIED');
    return result;
  };
  const score = (config, splitSeeds) => {
    const rows = splitSeeds.map(seed => trial(config, seed));
    return { median: median(rows.map(row => row.ticksUpright)), rows };
  };

  const baselineDiscovery = score(baseline, seeds);
  const discovery = hypotheses.map(hypothesis => {
    const scored = score(hypothesis.config, seeds);
    return {
      hypothesisId: hypothesis.id,
      median: scored.median,
      delta: scored.median - baselineDiscovery.median,
      evidenceDigests: scored.rows.map(row => row.evidenceDigest)
    };
  }).sort((a, b) => b.delta - a.delta || a.hypothesisId.localeCompare(b.hypothesisId));

  const selected = discovery[0];
  const selectedHypothesis = hypotheses.find(item => item.id === selected.hypothesisId);
  const baselineHoldout = score(baseline, holdout);
  const selectedHoldout = score(selectedHypothesis.config, holdout);
  const holdoutDelta = selectedHoldout.median - baselineHoldout.median;
  const retained = holdoutDelta > 0;
  return {
    runtime: 'balance_fixture',
    metric: 'ticks_upright',
    baselineDiscoveryMedian: baselineDiscovery.median,
    discovery,
    selectedHypothesisId: retained ? selected.hypothesisId : null,
    holdout: {
      baselineMedian: baselineHoldout.median,
      selectedMedian: selectedHoldout.median,
      delta: holdoutDelta
    },
    outcome: retained ? 'retained' : holdoutDelta < 0 ? 'falsified' : 'inconclusive',
    retainedConfig: retained ? selectedHypothesis.config : baseline,
    nextWeakness: retained
      ? hypotheses.filter(item => item.id !== selected.hypothesisId).map(item => item.id)
      : hypotheses.map(item => item.id)
  };
}

function runWorldCycle(input) {
  if (!input.worldExperiment) fail('DISCOVERY_WORLD_EXPERIMENT_REQUIRED');
  const result = runWorldExperiment(input.worldExperiment);
  if (!verifyWorldExperiment(result)) fail('DISCOVERY_EVIDENCE_UNVERIFIED');
  const ranked = [...result.candidatesSummary].sort((a, b) =>
    b.discovery.medianDelta - a.discovery.medianDelta || a.candidateId.localeCompare(b.candidateId));
  const best = ranked[0];
  // Holdout confirms the discovery winner. It does not choose among candidates.
  const retained = best && best.holdout.medianDelta > 0 && best.holdout.allReproducible;
  return {
    runtime: 'deterministic_world',
    metric: result.metric,
    experimentDigest: result.experimentDigest,
    candidatesSummary: result.candidatesSummary,
    selectedHypothesisId: retained ? best.candidateId : null,
    outcome: retained ? 'retained' : 'inconclusive',
    nextWeakness: ranked.filter(item => !retained || item.candidateId !== best.candidateId).map(item => item.candidateId),
    caveat: result.caveat
  };
}

/**
 * One Mission-scoped discovery cycle over an already registered runtime.
 * It observes, tests declared hypotheses, verifies receipts and names the next
 * weakness. It does not write project files or admit a causal lesson.
 */
export function runAdaptiveDiscoveryCycle(input = {}) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) fail('DISCOVERY_INPUT_INVALID');
  if (!ID.test(input.cycleId ?? '')) fail('DISCOVERY_CYCLE_ID_INVALID');
  const runtime = selectRuntime(input.domain);
  const transfer = transferStatus(input.priorLesson ?? null, input.domain);
  const observation = input.observation;
  if (!observation || typeof observation !== 'object' || typeof observation.summary !== 'string' ||
      observation.summary.length < 8 || observation.summary.length > 400) {
    fail('DISCOVERY_OBSERVATION_INVALID');
  }
  const executed = runtime === 'balance_fixture' ? runBalanceCycle(input) : runWorldCycle(input);
  const body = {
    schema: 'nyaninja/adaptive-discovery-cycle/v1',
    cycleId: input.cycleId,
    domain: input.domain,
    runtime,
    observation: { summary: observation.summary },
    transfer,
    ...executed,
    admission: 'simulation_evidence_only',
    causalLesson: 'not_admitted',
    supervisor: executed.outcome === 'retained' && executed.nextWeakness.length
      ? { status: 'continue', reason: 'NEXT_WEAKNESS_REMAINS' }
      : executed.outcome === 'retained'
        ? { status: 'stop', reason: 'NO_REMAINING_DECLARED_WEAKNESS' }
        : { status: 'continue', reason: 'HOLDOUT_DID_NOT_RETAIN_A_CHANGE' }
  };
  return Object.freeze({ ...body, cycleDigest: hash(body) });
}

export function verifyAdaptiveDiscoveryCycle(result) {
  if (!result || result.schema !== 'nyaninja/adaptive-discovery-cycle/v1' || !DIGEST.test(result.cycleDigest ?? '')) return false;
  const { cycleDigest, ...body } = result;
  return hash(body) === cycleDigest;
}
