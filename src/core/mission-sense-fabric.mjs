import { createHash } from 'node:crypto';

const SCHEMA = 'nyaninja/mission-sense-fabric/v1';
const MAX_SIGNALS = 12;
const clamp = (value, min = 0, max = 100) => Math.max(min, Math.min(max, Number.isFinite(value) ? value : min));
const sha = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');

const DEFINITIONS = Object.freeze({
  resource_pressure: { direction: 'risk', threshold: 65 },
  uncertainty: { direction: 'risk', threshold: 1 },
  execution_friction: { direction: 'risk', threshold: 25 },
  stagnation: { direction: 'risk', threshold: 33 },
  evidence_density: { direction: 'evidence', threshold: 1 },
  productive_progress: { direction: 'evidence', threshold: 60 },
  novelty_opportunity: { direction: 'hypothesis', threshold: 60 }
});

const hasAegis = (state, id) => Array.isArray(state?.signals) && state.signals.some(item => item?.id === id);
const hasPhantom = (state, id) => Array.isArray(state?.hotpoints) && state.hotpoints.some(item => item?.id === id);

/**
 * Unifies bounded observer outputs into one Mission-local sensory snapshot.
 * Multiple observers often inspect the same journal, so agreement is corroboration,
 * not statistical independence. Forecasts remain forecasts and cannot masquerade
 * as observed evidence. This fabric has no execution or policy authority.
 */
export function buildMissionSenseFabric({
  thermal = null, aegis = null, phantom = null, resonance = null,
  shadowThread = null, latestReceiptSeq = null
} = {}) {
  const sources = new Map();
  const add = (id, value, observer, evidenceKind = 'observation', present = null) => {
    if (!DEFINITIONS[id] || !['observation', 'forecast'].includes(evidenceKind)) return;
    const rows = sources.get(id) ?? [];
    rows.push({ observer, value: clamp(value), evidenceKind, present });
    sources.set(id, rows);
  };
  for (const signal of Array.isArray(thermal?.signals) ? thermal.signals : []) {
    if (DEFINITIONS[signal?.id] && signal.id !== 'novelty_opportunity') {
      add(signal.id, signal.value, 'thermal_horizon', 'observation', signal.present === true);
    }
  }
  if (hasAegis(aegis, 'uncertain_outcomes')) {
    add('uncertainty', clamp((aegis.observed?.uncertainCount ?? 1) * 25), 'aegis', 'observation', true);
  }
  if (hasAegis(aegis, 'execution_failures')) {
    add('execution_friction', clamp((aegis.observed?.failureCount ?? 1) * 25), 'aegis', 'observation', true);
  }
  if (hasAegis(aegis, 'stagnation')) {
    add('stagnation', clamp((aegis.observed?.noProgressStreak ?? 2) * 15), 'aegis', 'observation', true);
  }
  if (hasAegis(aegis, 'budget_pressure')) {
    add('resource_pressure', Math.round((aegis.observed?.remainingMs === 0 ? 100 : Math.max(65, (aegis.pressure ?? 0) * 100))), 'aegis', 'observation', true);
  }
  if (hasPhantom(phantom, 'uncertain_outcomes')) {
    add('uncertainty', clamp((phantom.observed?.uncertain ?? 1) * 25), 'phantom', 'observation', true);
  }
  if (hasPhantom(phantom, 'tool_failures')) {
    add('execution_friction', clamp((phantom.observed?.failed ?? 1) * 25), 'phantom', 'observation', true);
  }
  if (hasPhantom(phantom, 'stagnation')) {
    add('stagnation', clamp((phantom.observed?.noProgressStreak ?? 2) * 15), 'phantom', 'observation', true);
  }
  if (hasPhantom(phantom, 'run_budget')) {
    add('resource_pressure', clamp((phantom.pressure ?? 0.65) * 100), 'phantom', 'observation', true);
  }
  if (thermal?.productiveSignal === true) {
    add('productive_progress', 75, 'thermal_horizon', 'observation', true);
  }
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
    // Risk signals retain the strongest supported warning; evidence signals retain
    // the strongest supported positive observation. Conflicting rows are preserved
    // in provenance rather than averaged into a misleading middle value.
    const value = definition.direction === 'evidence'
      ? Math.max(...active.map(row => row.value))
      : Math.max(...active.map(row => row.value));
    const observers = [...new Set(active.map(row => row.observer))].sort();
    const isForecast = observations.length === 0;
    signals.push({
      id, value, present: active.some(row => row.present === true) || value >= definition.threshold,
      source: observers.join('+').slice(0, 64),
      confidence: isForecast ? 20 : observers.length > 1 ? 65 : 55,
      evidenceKind: isForecast ? 'forecast' : 'observation',
      receiptSeq: Number.isSafeInteger(latestReceiptSeq) && latestReceiptSeq >= 0 ? latestReceiptSeq : null,
      provenance: rows.map(row => ({ observer: row.observer, evidenceKind: row.evidenceKind, value: row.value })),
      corroboratingObservers: observers.length,
      independence: observers.length > 1 ? 'shared_journal_lineage_not_independent' : 'single_observer'
    });
  }
  signals.sort((a, b) => {
    const order = ['resource_pressure', 'integrity_risk', 'uncertainty', 'execution_friction',
      'stagnation', 'verification_gap', 'evidence_density', 'productive_progress', 'novelty_opportunity'];
    return order.indexOf(a.id) - order.indexOf(b.id);
  });
  const boundedSignals = signals.slice(0, MAX_SIGNALS);
  const observed = boundedSignals.filter(signal => signal.evidenceKind === 'observation');
  const risk = observed.filter(signal => DEFINITIONS[signal.id]?.direction === 'risk');
  const maxRisk = risk.reduce((value, signal) => Math.max(value, signal.value), 0);
  const hasUncertainty = observed.some(signal => signal.id === 'uncertainty' && signal.present);
  const hasStagnation = observed.some(signal => signal.id === 'stagnation' && signal.present);
  const hasProgress = observed.some(signal => signal.id === 'productive_progress' && signal.present);
  const mode = maxRisk >= 80 ? 'protective'
    : hasUncertainty ? 'investigating'
    : hasStagnation ? 'adapting'
    : hasProgress && maxRisk < 35 ? 'recovering'
    : maxRisk >= 45 ? 'watchful' : 'steady';
  const payload = {
    schema: SCHEMA,
    missionLocal: true,
    pulse: { mode, pressure: maxRisk, observedSignalCount: observed.length, hypothesisCount: boundedSignals.filter(signal => signal.evidenceKind === 'forecast').length },
    signals: boundedSignals,
    interpretation: {
      corroborationIsNotIndependence: true,
      forecastsCannotOverrideObservations: true,
      missingSignalsMeanUnobservedNotHealthy: true
    },
    boundary: {
      advisoryOnly: true, actionTaken: false, executionAuthority: 'none',
      policyRemainsSoleAuthority: true, unknownNeverPromotedToSuccess: true
    }
  };
  return Object.freeze({ ...payload, digest: sha(payload) });
}

export function formatMissionSenseFabric(state) {
  if (!state || state.schema !== SCHEMA || !/^[a-f0-9]{64}$/.test(state.digest ?? '') ||
      state.boundary?.executionAuthority !== 'none' || state.boundary?.actionTaken !== false ||
      state.boundary?.policyRemainsSoleAuthority !== true ||
      state.interpretation?.forecastsCannotOverrideObservations !== true) {
    throw new Error('MISSION_SENSE_FABRIC_INVALID');
  }
  return 'MISSION SENSE FABRIC (shared sensory snapshot; advisory only): ' +
    JSON.stringify({ pulse: state.pulse, signals: state.signals,
      interpretation: state.interpretation, boundary: state.boundary }) +
    '\nTreat observations as bounded evidence and forecasts as hypotheses. Agreement between observers sharing a journal is corroboration, not independent verification. Missing signals do not mean healthy.';
}
