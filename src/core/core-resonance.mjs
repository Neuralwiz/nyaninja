import { createHash } from 'node:crypto';
import { verifyOrientationCore } from './orientation-core.mjs';
import { verifyMissionSenseFabric } from './mission-sense-fabric.mjs';
import { verifyCognitiveIntent } from './cognitive-fabric.mjs';
import { verifyQuietCore } from './quiet-core.mjs';

const SCHEMA = 'nyaninja/core-resonance/v1';
const sha = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const clamp = (value, min = 0, max = 100) => Math.max(min, Math.min(max, Number.isFinite(value) ? value : min));
const find = (signals, id) => signals.find(signal => signal.id === id) ?? null;

/**
 * Reflects the owner-approved Mission direction against the current sensory state.
 * This is a bounded, multi-dimensional advisory snapshot: it is not emotion,
 * a self-preservation drive, a policy engine, or an execution authority.
 */
export function buildCoreResonance({ orientation, senseFabric, cognitiveIntent, calibration = null, quietCore = null } = {}) {
  if (!verifyOrientationCore(orientation) || !verifyMissionSenseFabric(senseFabric) ||
      !verifyCognitiveIntent(cognitiveIntent) || (quietCore !== null && !verifyQuietCore(quietCore))) {
    throw new Error('CORE_RESONANCE_INPUT_INVALID');
  }

  const observed = senseFabric.signals.filter(signal => signal.evidenceKind === 'observation');
  const forecasts = senseFabric.signals.filter(signal => signal.evidenceKind === 'forecast');
  const riskSignals = observed.filter(signal =>
    ['resource_pressure', 'integrity_risk', 'tool_failure_risk', 'uncertainty',
      'execution_friction', 'stagnation', 'verification_gap'].includes(signal.id));
  const maximumRisk = riskSignals.reduce((max, signal) => Math.max(max, signal.value), 0);
  const uncertainty = find(observed, 'uncertainty');
  const progress = find(observed, 'productive_progress');
  const stagnation = find(observed, 'stagnation');
  const novelty = find(forecasts, 'novelty_opportunity');
  const calibrationStatus = calibration?.status ?? 'not_observed';
  const calibrationFeedback = {
    status: ['not_observed', 'unavailable', 'insufficient_sample', 'sample_available'].includes(calibrationStatus)
      ? calibrationStatus : 'unavailable',
    recorded: Number.isSafeInteger(calibration?.recorded) && calibration.recorded >= 0 ? calibration.recorded : 0,
    resolved: Number.isSafeInteger(calibration?.resolved) && calibration.resolved >= 0 ? calibration.resolved : 0,
    pending: Number.isSafeInteger(calibration?.pending) && calibration.pending >= 0 ? calibration.pending : 0,
    meanBrierScore: Number.isFinite(calibration?.meanBrierScore) ? clamp(calibration.meanBrierScore, 0, 2) : null,
    meanLogLoss: Number.isFinite(calibration?.meanLogLoss) ? clamp(calibration.meanLogLoss, 0, 1000) : null,
    hitRate: Number.isFinite(calibration?.hitRate) ? clamp(calibration.hitRate, 0, 1) : null,
    expectedCalibrationError: Number.isFinite(calibration?.confidenceProfile?.expectedCalibrationError)
      ? clamp(calibration.confidenceProfile.expectedCalibrationError, 0, 1) : null,
    calibrationClaim: false,
    policyUpdated: false,
    strategyAutomaticallyChanged: false
  };
  const tensions = [];

  if (progress?.present && stagnation?.present) tensions.push('progress_and_stagnation_coexist');
  if (progress?.present && uncertainty?.present) tensions.push('progress_with_unresolved_uncertainty');
  if (!observed.length) tensions.push('sensory_state_unobserved');

  const protectivePosture = maximumRisk >= 80 ? 'containment_review_recommended'
    : maximumRisk >= 55 ? 'heightened_protection'
    : maximumRisk >= 30 ? 'watchful'
    : observed.length ? 'open' : 'unknown';
  const reflection = !observed.length ? 'unobserved'
    : tensions.length ? 'tension_detected'
    : maximumRisk >= 55 ? 'protective'
    : 'directionally_coherent';

  const payload = {
    schema: SCHEMA,
    mission: {
      runId: orientation.runId,
      goalDigest: orientation.goalDigest,
      directionAnchor: { status: 'present', source: 'owner_approved_goal', goalDigest: orientation.goalDigest },
      directionPosture: orientation.state.posture
    },
    resonance: {
      dimensions: {
        integrity: { value: clamp(100 - maximumRisk), basis: 'observed_risk_signals', kind: 'heuristic' },
        openness: { value: clamp(40 + (novelty?.value ?? 0) * 0.4), basis: novelty ? 'novelty_forecast' : 'bounded_default', kind: 'heuristic' },
        coherence: { value: clamp(100 - tensions.length * 20 - maximumRisk * 0.25), basis: 'observed_signal_tensions', kind: 'heuristic' }
      },
      reflection,
      tensions,
      protectivePosture,
      nextReasoningIntent: cognitiveIntent.intent.primary,
      observedSignalCount: observed.length,
      forecastSignalCount: forecasts.length,
      maximumObservedRisk: maximumRisk,
      forecastCalibration: calibrationFeedback,
      earlySignalPosture: quietCore?.posture ?? 'unobserved',
      earlySignalVisibility: quietCore?.visibility ?? 'internal_only'
    },
    interpretation: {
      dimensionsAreProbabilities: false,
      forecastsAreObservations: false,
      observerAgreementIsIndependentEvidence: false,
      missingSignalsMeanUnobservedNotHealthy: true,
      reflectionIsMissionSuccess: false
    },
    boundary: {
      advisoryOnly: true,
      actionTaken: false,
      executionAuthority: 'none',
      policyRemainsSoleAuthority: true,
      ownerCanChangeMission: true,
      selfPreservationDrive: false,
      evidenceJournalRemainsAuthoritative: true,
      unknownNeverPromotedToSuccess: true
    },
    lineage: {
      orientationDigest: orientation.digest,
      senseFabricDigest: senseFabric.digest,
      cognitiveIntentDigest: cognitiveIntent.digest,
      quietCoreDigest: quietCore?.digest ?? null
    }
  };
  return Object.freeze({ ...payload, digest: sha(payload) });
}

export function verifyCoreResonance(state) {
  if (!state || state.schema !== SCHEMA || !/^[a-f0-9]{64}$/.test(state.digest ?? '') ||
      state.boundary?.advisoryOnly !== true || state.boundary?.actionTaken !== false ||
      state.boundary?.executionAuthority !== 'none' || state.boundary?.policyRemainsSoleAuthority !== true ||
      state.boundary?.ownerCanChangeMission !== true || state.boundary?.selfPreservationDrive !== false ||
      state.boundary?.evidenceJournalRemainsAuthoritative !== true ||
      state.boundary?.unknownNeverPromotedToSuccess !== true ||
      state.interpretation?.dimensionsAreProbabilities !== false ||
      state.interpretation?.forecastsAreObservations !== false ||
      state.interpretation?.reflectionIsMissionSuccess !== false) return false;
  const { digest, ...payload } = state;
  const dimensions = state.resonance?.dimensions;
  const dimensionNames = ['integrity', 'openness', 'coherence'];
  const dimensionsValid = dimensions && dimensionNames.every(name =>
    Number.isFinite(dimensions[name]?.value) && dimensions[name].value >= 0 &&
    dimensions[name].value <= 100 && ['structural', 'heuristic'].includes(dimensions[name].kind) &&
    typeof dimensions[name].basis === 'string' && dimensions[name].basis.length <= 64);
  const lineageValid = ['orientationDigest', 'senseFabricDigest', 'cognitiveIntentDigest']
    .every(key => /^[a-f0-9]{64}$/.test(state.lineage?.[key] ?? '')) &&
    (state.lineage?.quietCoreDigest === null || /^[a-f0-9]{64}$/.test(state.lineage?.quietCoreDigest ?? '')) &&
    ['unobserved', 'quiet', 'attentive', 'prepare', 'urgent_review'].includes(state.resonance?.earlySignalPosture) &&
    ['internal_only', 'surface_concise_summary', 'surface_urgent'].includes(state.resonance?.earlySignalVisibility);
  return sha(payload) === digest && dimensionsValid && lineageValid &&
    typeof state.mission?.runId === 'string' && state.mission.runId.length > 0 &&
    state.mission.directionAnchor?.status === 'present' && state.mission.directionAnchor?.source === 'owner_approved_goal' &&
    state.mission.directionAnchor.goalDigest === state.mission.goalDigest &&
    /^[a-f0-9]{64}$/.test(state.mission?.goalDigest ?? '') &&
    Array.isArray(state.resonance?.tensions) && state.resonance.tensions.length <= 4 &&
    Number.isSafeInteger(state.resonance?.observedSignalCount) && state.resonance.observedSignalCount >= 0 &&
    Number.isSafeInteger(state.resonance?.forecastSignalCount) && state.resonance.forecastSignalCount >= 0 &&
    Number.isFinite(state.resonance?.maximumObservedRisk) &&
    state.resonance.maximumObservedRisk >= 0 && state.resonance.maximumObservedRisk <= 100 &&
    (() => {
      const feedback = state.resonance?.forecastCalibration;
      const metric = (value, max) => value === null || (Number.isFinite(value) && value >= 0 && value <= max);
      return feedback && ['not_observed', 'unavailable', 'insufficient_sample', 'sample_available'].includes(feedback.status) &&
        ['recorded', 'resolved', 'pending'].every(key => Number.isSafeInteger(feedback[key]) && feedback[key] >= 0) &&
        feedback.resolved <= feedback.recorded && feedback.pending <= feedback.recorded &&
        feedback.resolved + feedback.pending === feedback.recorded &&
        (feedback.status !== 'sample_available' || feedback.resolved >= 20) &&
        (feedback.status !== 'insufficient_sample' || feedback.resolved < 20) &&
        metric(feedback.meanBrierScore, 2) && metric(feedback.meanLogLoss, 1000) &&
        metric(feedback.hitRate, 1) && metric(feedback.expectedCalibrationError, 1) &&
        feedback.calibrationClaim === false && feedback.policyUpdated === false &&
        feedback.strategyAutomaticallyChanged === false;
    })() &&
    ['unobserved', 'tension_detected', 'protective', 'directionally_coherent'].includes(state.resonance?.reflection) &&
    ['unknown', 'open', 'watchful', 'heightened_protection', 'containment_review_recommended'].includes(state.resonance?.protectivePosture) &&
    ['explore_hypotheses', 'gather_evidence', 'change_strategy', 'reduce_scope',
      'diagnose_execution', 'verify_result', 'continue'].includes(state.resonance?.nextReasoningIntent);
}

export function formatCoreResonance(state) {
  if (!verifyCoreResonance(state)) throw new Error('CORE_RESONANCE_STATE_INVALID');
  return 'CORE RESONANCE (mission alignment and reflection; advisory only): ' +
    JSON.stringify({ mission: state.mission, resonance: state.resonance,
      interpretation: state.interpretation, boundary: state.boundary }) +
    '\nKeep the owner-approved goal as the direction anchor. Protect evidence and authority boundaries without resisting owner-approved change. Treat dimensions as heuristic signals, not probabilities or proof of success. Reflect tensions honestly, and use the next reasoning intent only as guidance; Policy alone authorizes actions.';
}
