import test from 'node:test';
import assert from 'node:assert/strict';
import { buildCoreResonance, formatCoreResonance, verifyCoreResonance } from '../src/core/core-resonance.mjs';
import { buildOrientationCore } from '../src/core/orientation-core.mjs';
import { buildMissionSenseFabric } from '../src/core/mission-sense-fabric.mjs';
import { resolveCognitiveIntent } from '../src/core/cognitive-fabric.mjs';
import { buildQuietCore } from '../src/core/quiet-core.mjs';

const orientation = buildOrientationCore({ runId: 'run-1', goal: 'Build a safe and useful system' });
const senseFabric = buildMissionSenseFabric({ thermal: { signals: [
  { id: 'uncertainty', value: 25, observed: true, present: false },
  { id: 'productive_progress', value: 75, observed: true, present: true }
], productiveSignal: true } });
const cognitiveIntent = resolveCognitiveIntent({ signals: senseFabric.signals });

test('reflects mission direction, sensory evidence and reasoning intent with lineage', () => {
  const state = buildCoreResonance({ orientation, senseFabric, cognitiveIntent });
  assert.equal(state.mission.goalDigest, orientation.goalDigest);
  assert.equal(state.mission.directionAnchor.status, 'present');
  assert.equal(state.mission.directionAnchor.goalDigest, orientation.goalDigest);
  assert.equal('alignment' in state.resonance.dimensions, false);
  assert.equal(state.resonance.nextReasoningIntent, cognitiveIntent.intent.primary);
  assert.equal(state.lineage.senseFabricDigest, senseFabric.digest);
  assert.equal(state.boundary.executionAuthority, 'none');
  assert.equal(verifyCoreResonance(state), true);
  assert.match(formatCoreResonance(state), /Policy alone authorizes actions/);
});

test('keeps missing sensory information unknown rather than calling it healthy', () => {
  const empty = buildMissionSenseFabric();
  const state = buildCoreResonance({
    orientation, senseFabric: empty,
    cognitiveIntent: resolveCognitiveIntent({ signals: empty.signals })
  });
  assert.equal(state.resonance.reflection, 'unobserved');
  assert.equal(state.resonance.protectivePosture, 'unknown');
  assert.equal(state.interpretation.missingSignalsMeanUnobservedNotHealthy, true);
});

test('detects conflicting progress and stagnation signals without inventing a verdict', () => {
  const mixed = buildMissionSenseFabric({ thermal: { signals: [
    { id: 'productive_progress', value: 75, observed: true, present: true },
    { id: 'stagnation', value: 60, observed: true, present: true }
  ] } });
  const state = buildCoreResonance({
    orientation, senseFabric: mixed,
    cognitiveIntent: resolveCognitiveIntent({ signals: mixed.signals })
  });
  assert.equal(state.resonance.reflection, 'tension_detected');
  assert.ok(state.resonance.tensions.includes('progress_and_stagnation_coexist'));
});

test('forecasts can inform openness but cannot become observed facts or permissions', () => {
  const forecast = buildMissionSenseFabric({ resonance: { analogies: [{}, {}] } });
  const state = buildCoreResonance({
    orientation, senseFabric: forecast,
    cognitiveIntent: resolveCognitiveIntent({ signals: forecast.signals })
  });
  assert.equal(state.resonance.forecastSignalCount, 1);
  assert.equal(state.interpretation.forecastsAreObservations, false);
  assert.equal(state.boundary.actionTaken, false);
});

test('feeds verified forecast calibration back into resonance without changing policy', () => {
  const calibration = {
    status: 'sample_available', recorded: 24, resolved: 20, pending: 4,
    meanBrierScore: 0.31, meanLogLoss: 0.62, hitRate: 0.8,
    confidenceProfile: { expectedCalibrationError: 0.12 }, calibrationClaim: false
  };
  const state = buildCoreResonance({ orientation, senseFabric, cognitiveIntent, calibration });
  assert.equal(state.resonance.forecastCalibration.status, 'sample_available');
  assert.equal(state.resonance.forecastCalibration.resolved, 20);
  assert.equal(state.resonance.forecastCalibration.meanBrierScore, 0.31);
  assert.equal(state.resonance.forecastCalibration.expectedCalibrationError, 0.12);
  assert.equal(state.resonance.forecastCalibration.policyUpdated, false);
  assert.equal(verifyCoreResonance(state), true);
});

test('does not claim calibration from missing or insufficient resolved outcomes', () => {
  const state = buildCoreResonance({
    orientation, senseFabric, cognitiveIntent,
    calibration: { status: 'insufficient_sample', recorded: 3, resolved: 1, pending: 2,
      meanBrierScore: 0.2, meanLogLoss: 0.3, hitRate: 1,
      confidenceProfile: { expectedCalibrationError: null }, calibrationClaim: false }
  });
  assert.equal(state.resonance.forecastCalibration.status, 'insufficient_sample');
  assert.equal(state.resonance.forecastCalibration.expectedCalibrationError, null);
  assert.equal(state.resonance.forecastCalibration.calibrationClaim, false);
});

test('carries Quiet Core posture into the central resonance without granting authority', () => {
  const quietCore = buildQuietCore({ senseFabric });
  const state = buildCoreResonance({ orientation, senseFabric, cognitiveIntent, quietCore });
  assert.equal(state.resonance.earlySignalPosture, quietCore.posture);
  assert.equal(state.resonance.earlySignalVisibility, quietCore.visibility);
  assert.equal(state.lineage.quietCoreDigest, quietCore.digest);
  assert.equal(state.boundary.executionAuthority, 'none');
  assert.equal(verifyCoreResonance(state), true);
});

test('rejects tampering and any attempt to grant execution authority', () => {
  const state = buildCoreResonance({ orientation, senseFabric, cognitiveIntent });
  assert.equal(verifyCoreResonance({ ...state, boundary: { ...state.boundary, executionAuthority: 'execute' } }), false);
  assert.throws(() => formatCoreResonance({ ...state, resonance: { ...state.resonance, reflection: 'success' } }), /INVALID/);
  assert.throws(() => buildCoreResonance({ orientation, senseFabric: {}, cognitiveIntent }), /INPUT_INVALID/);
});
