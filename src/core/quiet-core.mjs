import { createHash } from 'node:crypto';
import { verifyMissionSenseFabric } from './mission-sense-fabric.mjs';

const SCHEMA = 'nyaninja/quiet-core/v1';
const MAX_HISTORY = 6;
const MAX_SENSORS = 12;
const sha = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const clamp = (value, min = 0, max = 100) => Math.max(min, Math.min(max, Number.isFinite(value) ? value : min));
const RISK_IDS = new Set([
  'resource_pressure', 'integrity_risk', 'tool_failure_risk', 'uncertainty',
  'execution_friction', 'stagnation', 'verification_gap'
]);

function sensorVector(senseFabric, thermal, aegis) {
  const values = new Map();
  for (const signal of senseFabric.signals) {
    if (signal.evidenceKind !== 'observation' || !RISK_IDS.has(signal.id)) continue;
    values.set(signal.id, Math.max(values.get(signal.id) ?? 0, clamp(signal.value)));
  }
  for (const signal of thermal?.signals ?? []) {
    if (RISK_IDS.has(signal.id) && signal.observed === true) {
      values.set(signal.id, Math.max(values.get(signal.id) ?? 0, clamp(signal.value)));
    }
  }
  if (aegis && Number.isFinite(aegis.pressure)) {
    values.set('containment_pressure', clamp(aegis.pressure * 100));
  }
  if (thermal?.thermal && Number.isFinite(thermal.thermal.cognitiveHeat)) {
    values.set('cognitive_heat', clamp(thermal.thermal.cognitiveHeat));
  }
  return Object.fromEntries([...values.entries()].sort(([a], [b]) => a.localeCompare(b)).slice(0, MAX_SENSORS));
}

/**
 * Quiet Core detects precursors from existing observations and short journal history.
 * It routes low-grade changes to internal telemetry, never suppresses a trusted
 * critical event, and has no execution or policy authority.
 */
export function buildQuietCore({ senseFabric, thermal = null, aegis = null, history = [], criticalEvents = [] } = {}) {
  if (!verifyMissionSenseFabric(senseFabric)) throw new Error('QUIET_CORE_INPUT_INVALID');
  const current = sensorVector(senseFabric, thermal, aegis);
  const prior = (Array.isArray(history) ? history : []).slice(-MAX_HISTORY)
    .filter(row => row && row.schema === SCHEMA && row.sensorVector && typeof row.sensorVector === 'object')
    .map(row => row.sensorVector);
  const keys = Object.keys(current);
  const rising = [];
  let weightedPressure = 0;
  let weightedCount = 0;
  for (const id of keys) {
    const value = current[id];
    const previous = prior.map(row => row[id]).filter(Number.isFinite);
    const baseline = previous.length ? previous[previous.length - 1] : null;
    const delta = baseline === null ? 0 : value - baseline;
    const acceleration = previous.length >= 2 ? delta - (previous[previous.length - 1] - previous[previous.length - 2]) : 0;
    const precursor = clamp(value * 0.55 + Math.max(0, delta) * 1.8 + Math.max(0, acceleration) * 0.8);
    weightedPressure += precursor;
    weightedCount++;
    if (delta >= 8 || acceleration >= 10 || (value >= 35 && value < 55)) {
      rising.push({ id, value, delta: Math.round(delta), acceleration: Math.round(acceleration), precursor: Math.round(precursor) });
    }
  }
  const pressure = weightedCount ? Math.round(weightedPressure / weightedCount) : null;
  const risingDomains = rising.length;
  const highest = Math.max(0, ...Object.values(current));
  const historyReady = prior.length >= 2;
  const fastRise = rising.some(item => item.delta >= 20 || item.acceleration >= 18);
  const convergence = risingDomains >= 2;
  const critical = Array.isArray(criticalEvents) && criticalEvents.some(event =>
    event && event.trusted === true && event.severity === 'critical');
  const posture = critical ? 'urgent_review'
    : (pressure !== null && pressure >= 65 && (fastRise || convergence)) || highest >= 90 ? 'prepare'
    : (pressure !== null && pressure >= 32 && (fastRise || convergence || risingDomains > 0)) ? 'attentive'
    : 'quiet';
  const visibility = critical ? 'surface_urgent'
    : posture === 'prepare' ? 'surface_concise_summary'
    : 'internal_only';
  const payload = {
    schema: SCHEMA,
    posture,
    visibility,
    pressure,
    history: { snapshots: prior.length, trendReady: historyReady },
    sensorVector: current,
    precursors: rising.slice(0, 6),
    interpretation: {
      crossLayerAgreementIsNotIndependentProof: true,
      noHistoryMeansTrendUnknown: !historyReady,
      absenceOfSignalsIsNotProofOfHealth: keys.length === 0,
      forecastsExcludedFromPrecursorEvidence: true
    },
    boundary: {
      advisoryOnly: true,
      actionTaken: false,
      executionAuthority: 'none',
      policyRemainsSoleAuthority: true,
      criticalTrustedEventsNeverSilenced: true,
      userAuthorityPreserved: true
    }
  };
  return Object.freeze({ ...payload, digest: sha(payload) });
}

export function verifyQuietCore(state) {
  if (!state || state.schema !== SCHEMA || !/^[a-f0-9]{64}$/.test(state.digest ?? '') ||
      !['quiet', 'attentive', 'prepare', 'urgent_review'].includes(state.posture) ||
      !['internal_only', 'surface_concise_summary', 'surface_urgent'].includes(state.visibility) ||
      state.boundary?.advisoryOnly !== true || state.boundary?.actionTaken !== false ||
      state.boundary?.executionAuthority !== 'none' || state.boundary?.policyRemainsSoleAuthority !== true ||
      state.boundary?.criticalTrustedEventsNeverSilenced !== true || state.boundary?.userAuthorityPreserved !== true ||
      state.interpretation?.forecastsExcludedFromPrecursorEvidence !== true ||
      state.interpretation?.crossLayerAgreementIsNotIndependentProof !== true) return false;
  const { digest, ...payload } = state;
  return sha(payload) === digest &&
    (state.posture !== 'urgent_review' || state.visibility === 'surface_urgent') &&
    (state.posture !== 'quiet' || state.visibility === 'internal_only') &&
    Object.values(state.sensorVector ?? {}).every(value => Number.isFinite(value) && value >= 0 && value <= 100) &&
    Array.isArray(state.precursors) && state.precursors.length <= 6;
}

export function formatQuietCore(state) {
  if (!verifyQuietCore(state)) throw new Error('QUIET_CORE_STATE_INVALID');
  return 'QUIET CORE (early-signal observer; advisory only): ' + JSON.stringify({
    posture: state.posture, visibility: state.visibility, pressure: state.pressure,
    history: state.history, precursors: state.precursors,
    interpretation: state.interpretation, boundary: state.boundary
  }) + '\\nKeep low-grade precursor noise internal. Surface concise summaries only when multiple signals or rapid deterioration justify attention. Never silence a trusted critical event. Do not treat quiet as proof of health or this observer as authority.';
}
