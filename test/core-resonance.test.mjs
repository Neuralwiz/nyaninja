import test from 'node:test';
import assert from 'node:assert/strict';
import { buildCoreResonance, formatCoreResonance, verifyCoreResonance } from '../src/core/core-resonance.mjs';
import { buildOrientationCore } from '../src/core/orientation-core.mjs';
import { buildMissionSenseFabric } from '../src/core/mission-sense-fabric.mjs';
import { resolveCognitiveIntent } from '../src/core/cognitive-fabric.mjs';

const orientation = buildOrientationCore({ runId: 'run-1', goal: 'Build a safe and useful system' });
const senseFabric = buildMissionSenseFabric({ thermal: { signals: [
  { id: 'uncertainty', value: 25, observed: true, present: false },
  { id: 'productive_progress', value: 75, observed: true, present: true }
], productiveSignal: true } });
const cognitiveIntent = resolveCognitiveIntent({ signals: senseFabric.signals });

test('reflects mission direction, sensory evidence and reasoning intent with lineage', () => {
  const state = buildCoreResonance({ orientation, senseFabric, cognitiveIntent });
  assert.equal(state.mission.goalDigest, orientation.goalDigest);
  assert.equal(state.resonance.dimensions.alignment.value, 100);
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

test('rejects tampering and any attempt to grant execution authority', () => {
  const state = buildCoreResonance({ orientation, senseFabric, cognitiveIntent });
  assert.equal(verifyCoreResonance({ ...state, boundary: { ...state.boundary, executionAuthority: 'execute' } }), false);
  assert.throws(() => formatCoreResonance({ ...state, resonance: { ...state.resonance, reflection: 'success' } }), /INVALID/);
  assert.throws(() => buildCoreResonance({ orientation, senseFabric: {}, cognitiveIntent }), /INPUT_INVALID/);
});
