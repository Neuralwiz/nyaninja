import test from 'node:test';
import assert from 'node:assert/strict';
import { buildMissionSenseFabric, formatMissionSenseFabric } from '../src/core/mission-sense-fabric.mjs';

const thermal = { signals: [
  { id: 'uncertainty', value: 50, present: true },
  { id: 'stagnation', value: 40, present: true },
  { id: 'evidence_density', value: 70, present: true }
], productiveSignal: false };

test('combines overlapping observers without claiming independent evidence', () => {
  const state = buildMissionSenseFabric({
    thermal,
    aegis: { signals: [{ id: 'uncertain_outcomes' }], observed: { uncertainCount: 2 } },
    phantom: { hotpoints: [{ id: 'uncertain_outcomes' }], observed: { uncertain: 2 } },
    latestReceiptSeq: 17
  });
  const uncertainty = state.signals.find(item => item.id === 'uncertainty');
  assert.equal(uncertainty.value, 50);
  assert.equal(uncertainty.corroboratingObservers, 3);
  assert.equal(uncertainty.independence, 'shared_journal_lineage_not_independent');
  assert.equal(uncertainty.receiptSeq, 17);
  assert.equal(state.pulse.mode, 'investigating');
});

test('keeps novelty as a forecast instead of observed evidence', () => {
  const state = buildMissionSenseFabric({
    thermal, resonance: { analogies: [{ id: 'a' }] },
    shadowThread: { hypotheses: [{ id: 'h' }] }
  });
  const novelty = state.signals.find(item => item.id === 'novelty_opportunity');
  assert.equal(novelty.evidenceKind, 'forecast');
  assert.equal(novelty.confidence, 20);
  assert.equal(novelty.present, false);
});

test('missing observations are not silently labelled healthy', () => {
  const state = buildMissionSenseFabric();
  assert.equal(state.pulse.mode, 'steady');
  assert.equal(state.pulse.observedSignalCount, 0);
  assert.equal(state.interpretation.missingSignalsMeanUnobservedNotHealthy, true);
});

test('pulse is deterministic and formatter enforces advisory boundaries', () => {
  const input = { thermal, latestReceiptSeq: 4 };
  const state = buildMissionSenseFabric(input);
  assert.equal(state.digest, buildMissionSenseFabric(input).digest);
  assert.match(formatMissionSenseFabric(state), /shared sensory snapshot/);
  assert.throws(() => formatMissionSenseFabric({ ...state, boundary: { ...state.boundary, executionAuthority: 'execute' } }), /INVALID/);
});
