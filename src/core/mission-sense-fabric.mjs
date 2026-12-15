import { createHash } from 'node:crypto';

const SCHEMA = 'nyaninja/mission-sense-fabric/v1';
const MAX_SIGNALS = 12;
const MAX_PROVENANCE = 8;
const clamp = (value, min = 0, max = 100) => Math.max(min, Math.min(max, Number.isFinite(value) ? value : min));
const sha = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const deepFreeze = value => {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    for (const child of Object.values(value)) deepFreeze(child);
    Object.freeze(value);
  }
  return value;
};

const DEFINITIONS = Object.freeze({
  resource_pressure: { direction: 'risk', threshold: 65 },
  tool_failure_risk: { direction: 'risk', threshold: 50 },
  uncertainty: { direction: 'risk', threshold: 1 },
  execution_friction: { direction: 'risk', threshold: 25 },
  stagnation: { direction: 'risk', threshold: 33 },
  evidence_density: { direction: 'evidence', threshold: 1 },
  productive_progress: { direction: 'evidence', threshold: 60 },
  novelty_opportunity: { direction: 'hypothesis', threshold: 60 }
});

const hasSignal = (state, id) => Array.isArray(state?.signals) && state.signals.some(item => item?.id === id);
const hasHotpoint = (state, id) => Array.isArray(state?.hotpoints) && state.hotpoints.some(item => item?.id === id);

/**
 * Unifies bounded observer outputs into one Mission-local sensory snapshot.
 * Observer agreement over a shared journal is corroboration, not independent evidence.
 * Missing measurements remain unobserved; this fabric has no execution authority.
 */
export function buildMissionSenseFabric({
  thermal = null, aegis = null, phantom = null, resonance = null, shadowThread = null, toolForecast = null
} = {}) {
  const sources = new Map();
  const add = (id, value, observer, evidenceKind = 'observation', present = null) => {
    if (!DEFINITIONS[id] || !['observation', 'forecast'].includes(evidenceKind)) return;
    const rows = sources.get(id) ?? [];
    if (rows.length < MAX_PROVENANCE) rows.push({ observer, value: clamp(value), evidenceKind, present });
    sources.set(id, rows);
  };

  for (const signal of Array.isArray(thermal?.signals) ? thermal.signals : []) {
    if (DEFINITIONS[signal?.id] && signal.observed === true && signal.id !== 'novelty_opportunity') {
      add(signal.id, signal.value, 'thermal_horizon', 'observation', signal.present === true);
    }
  }
  if (hasSignal(aegis, 'uncertain_outcomes')) {
    add('uncertainty', clamp((aegis.observed?.uncertainCount ?? 1) * 25), 'aegis', 'observation', true);
  }
  if (hasSignal(aegis, 'execution_failures')) {
    add('execution_friction', clamp((aegis.observed?.failureCount ?? 1) * 25), 'aegis', 'observation', true);
  }
  if (hasSignal(aegis, 'stagnation')) {
    add('stagnation', clamp((aegis.observed?.noProgressStreak ?? 2) * 15), 'aegis', 'observation', true);
  }
  if (hasHotpoint(phantom, 'uncertain_outcomes')) {
    add('uncertainty', clamp((phantom.observed?.uncertain ?? 1) * 25), 'phantom', 'observation', true);
  }
  if (hasHotpoint(phantom, 'tool_failures')) {
    add('execution_friction', clamp((phantom.observed?.failed ?? 1) * 25), 'phantom', 'observation', true);
  }
  if (hasHotpoint(phantom, 'stagnation')) {
    add('stagnation', clamp((phantom.observed?.noProgressStreak ?? 2) * 15), 'phantom', 'observation', true);
  }
  if (thermal?.productiveSignal === true) {
    add('productive_progress', 75, 'thermal_horizon', 'observation', true);
  }

  const forecastRisk = Array.isArray(toolForecast?.forecasts)
    ? toolForecast.forecasts.reduce((best, item) => Math.max(best, Number.isFinite(item?.score) ? item.score : 0), 0) : 0;
  if (forecastRisk >= 50) add('tool_failure_risk', forecastRisk, 'tool_failure_forecast', 'forecast', false);

  const noveltyCount = Math.min(6,
    (Array.isArray(resonance?.analogies) ? resonance.analogies.length : 0) +
    (Array.isArray(shadowThread?.hypotheses) ? shadowThread.hypotheses.length : 0));
  if (noveltyCount > 0) add('novelty_opportunity', 40 + noveltyCount * 8, 'resonance_shadow_hypothesis', 'forecast', false);

  const signals = [];
  for (const [id, rows] of sources) {
    const definition = DEFINITIONS[id];
    const observations = rows.filter(row => row.evidenceKind === 'observation');
    const forecasts = rows.filter(row => row.evidenceKind === 'forecast');
    const active = observations.length ? observations : forecasts;
    if (!active.length) continue;
    const value = Math.max(...active.map(row => row.value));
    const observers = [...new Set(active.map(row => row.observer))].sort();
    const isForecast = observations.length === 0;
    signals.push({
      id, value, present: isForecast ? false : active.some(row => row.present === true) || value >= definition.threshold,
      source: observers.join('+').slice(0, 64),
      confidence: isForecast ? 20 : observers.length > 1 ? 65 : 55,
      confidenceKind: 'uncalibrated_heuristic',
      evidenceKind: isForecast ? 'forecast' : 'observation',
      provenance: rows.map(row => ({ observer: row.observer, evidenceKind: row.evidenceKind, value: row.value })),
      corroboratingObservers: observers.length,
      independence: observers.length > 1 ? 'shared_journal_lineage_not_independent' : 'single_observer'
    });
  }
  const order = ['resource_pressure', 'integrity_risk', 'tool_failure_risk', 'uncertainty', 'execution_friction',
    'stagnation', 'verification_gap', 'evidence_density', 'productive_progress', 'novelty_opportunity'];
  signals.sort((a, b) => order.indexOf(a.id) - order.indexOf(b.id));
  const boundedSignals = signals.slice(0, MAX_SIGNALS);
  const observed = boundedSignals.filter(signal => signal.evidenceKind === 'observation');
  const risk = observed.filter(signal => DEFINITIONS[signal.id]?.direction === 'risk');
  const maxRisk = risk.reduce((value, signal) => Math.max(value, signal.value), 0);
  const hasUncertainty = observed.some(signal => signal.id === 'uncertainty' && signal.present);
  const hasStagnation = observed.some(signal => signal.id === 'stagnation' && signal.present);
  const hasProgress = observed.some(signal => signal.id === 'productive_progress' && signal.present);
  const mode = observed.length === 0 ? 'unobserved'
    : maxRisk >= 80 ? 'protective'
    : hasUncertainty ? 'investigating'
    : hasStagnation ? 'adapting'
    : hasProgress && maxRisk < 35 ? 'recovering'
    : maxRisk >= 45 ? 'watchful' : 'steady';
  const payload = {
    schema: SCHEMA,
    missionLocal: true,
    pulse: { mode, pressure: maxRisk, observedSignalCount: observed.length,
      hypothesisCount: boundedSignals.filter(signal => signal.evidenceKind === 'forecast').length },
    signals: boundedSignals,
    interpretation: {
      corroborationIsNotIndependence: true,
      forecastsCannotOverrideObservations: true,
      missingSignalsMeanUnobservedNotHealthy: true,
      confidenceValuesAreHeuristicsNotCalibratedProbabilities: true
    },
    boundary: {
      advisoryOnly: true, actionTaken: false, executionAuthority: 'none',
      policyRemainsSoleAuthority: true, unknownNeverPromotedToSuccess: true
    }
  };
  return deepFreeze({ ...payload, digest: sha(payload) });
}

export function verifyMissionSenseFabric(state) {
  if (!state || state.schema !== SCHEMA || state.missionLocal !== true ||
      !Array.isArray(state.signals) || state.signals.length > MAX_SIGNALS ||
      !state.pulse || !['unobserved', 'protective', 'investigating', 'adapting', 'recovering', 'watchful', 'steady'].includes(state.pulse.mode) ||
      state.boundary?.advisoryOnly !== true || state.boundary?.actionTaken !== false ||
      state.boundary?.executionAuthority !== 'none' || state.boundary?.policyRemainsSoleAuthority !== true ||
      state.boundary?.unknownNeverPromotedToSuccess !== true ||
      state.interpretation?.forecastsCannotOverrideObservations !== true ||
      state.interpretation?.missingSignalsMeanUnobservedNotHealthy !== true ||
      !/^[a-f0-9]{64}$/.test(state.digest ?? '')) return false;
  const { digest, ...payload } = state;
  return sha(payload) === digest && state.signals.every(signal =>
    DEFINITIONS[signal?.id] && Number.isFinite(signal.value) && signal.value >= 0 && signal.value <= 100 &&
    ['observation', 'forecast'].includes(signal.evidenceKind) &&
    Array.isArray(signal.provenance) && signal.provenance.length <= MAX_PROVENANCE &&
    signal.confidenceKind === 'uncalibrated_heuristic');
}

export function formatMissionSenseFabric(state) {
  if (!verifyMissionSenseFabric(state)) throw new Error('MISSION_SENSE_FABRIC_INVALID');
  return 'MISSION SENSE FABRIC (shared sensory snapshot; advisory only): ' +
    JSON.stringify({ pulse: state.pulse, signals: state.signals,
      interpretation: state.interpretation, boundary: state.boundary }) +
    '\nTreat observations as bounded evidence and forecasts as hypotheses. Agreement between observers sharing a journal is corroboration, not independent verification. Missing signals mean unobserved, not healthy.';
}
