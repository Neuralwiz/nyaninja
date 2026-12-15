import test from 'node:test';
import assert from 'node:assert/strict';
import { buildMissionSenseFabric, formatMissionSenseFabric, verifyMissionSenseFabric } from '../src/core/mission-sense-fabric.mjs';

const thermal = { signals: [
  { id: 'uncertainty', value: 50, observed: true, present: true },
  { id: 'stagnation', value: 40, observed: true, present: true },
  { id: 'evidence_density', value: 70, observed: true, present: true },
  { id: 'resource_pressure', value: 0, observed: false, present: false }
], productiveSignal: false };

test('combines overlapping observers without claiming independent evidence or false receipt lineage', () => {
  const state = buildMissionSenseFabric({
    thermal,
    aegis: { signals: [{ id: 'uncertain_outcomes' }], observed: { uncertainCount: 2 } },
    phantom: { hotpoints: [{ id: 'uncertain_outcomes' }], observed: { uncertain: 2 } }
  });
  const uncertainty = state.signals.find(item => item.id === 'uncertainty');
  assert.equal(uncertainty.value, 50);
  assert.equal(uncertainty.corroboratingObservers, 3);
  assert.equal(uncertainty.independence, 'shared_journal_lineage_not_independent');
  assert.equal('receiptSeq' in uncertainty, false);
  assert.equal(state.pulse.mode, 'investigating');
});

test('keeps novelty as an uncalibrated forecast instead of observed evidence', () => {
  const state = buildMissionSenseFabric({
    thermal, resonance: { analogies: [{ id: 'a' }] },
    shadowThread: { hypotheses: [{ id: 'h' }] }
  });
  const novelty = state.signals.find(item => item.id === 'novelty_opportunity');
  assert.equal(novelty.evidenceKind, 'forecast');
  assert.equal(novelty.confidence, 20);
  assert.equal(novelty.confidenceKind, 'uncalibrated_heuristic');
  assert.equal(novelty.present, false);
});

test('missing observations are explicitly unobserved, never labelled steady', () => {
  const state = buildMissionSenseFabric();
  assert.equal(state.pulse.mode, 'unobserved');
  assert.equal(state.pulse.observedSignalCount, 0);
  assert.equal(state.interpretation.missingSignalsMeanUnobservedNotHealthy, true);
});

test('does not mislabel aggregate observer pressure as resource pressure', () => {
  const state = buildMissionSenseFabric({
    aegis: { pressure: 0.9, signals: [{ id: 'budget_pressure' }] },
    phantom: { pressure: 0.9, hotpoints: [{ id: 'run_budget' }] }
  });
  assert.equal(state.signals.some(item => item.id === 'resource_pressure'), false);
});

test('ignores phantom forecasts and maps only actual phantom hotpoints', () => {
  const state = buildMissionSenseFabric({
    phantom: {
      forecast: { likelyState: 'stagnation_or_budget_pressure' },
      hotpoints: [{ id: 'tool_failures' }],
      observed: { failed: 2 }
    }
  });
  assert.equal(state.signals.find(item => item.id === 'execution_friction').value, 50);
  assert.equal(state.pulse.mode, 'watchful');
});

test('adds elevated tool risk as a forecast, not an observed fact', () => {
  const state = buildMissionSenseFabric({
    toolForecast: { forecasts: [{ toolName: 'dangerous_tool', score: 82, level: 'critical' }] }
  });
  const risk = state.signals.find(item => item.id === 'tool_failure_risk');
  assert.equal(risk.evidenceKind, 'forecast');
  assert.equal(risk.present, false);
  assert.equal(risk.value, 82);
});

test('verifies digest, bounds and advisory boundaries', () => {
  const state = buildMissionSenseFabric({ thermal });
  assert.equal(verifyMissionSenseFabric(state), true);
  assert.match(formatMissionSenseFabric(state), /shared sensory snapshot/);
  assert.equal(verifyMissionSenseFabric({ ...state, pulse: { ...state.pulse, mode: 'steady' } }), false);
  assert.throws(() => formatMissionSenseFabric({ ...state, boundary: { ...state.boundary, executionAuthority: 'execute' } }), /INVALID/);
  assert.equal(Object.isFrozen(state.signals), true);
  assert.equal(Object.isFrozen(state.signals[0].provenance), true);
});
