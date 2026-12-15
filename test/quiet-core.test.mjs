import test from 'node:test';
import assert from 'node:assert/strict';
import { buildQuietCore, formatQuietCore, verifyQuietCore } from '../src/core/quiet-core.mjs';
import { buildMissionSenseFabric } from '../src/core/mission-sense-fabric.mjs';

const fabric = signals => buildMissionSenseFabric({ thermal: { signals } });
const observed = (id, value, present = value >= 30) => ({ id, value, observed: true, present });

test('quiet core keeps low-grade isolated signals internal', () => {
  const state = buildQuietCore({ senseFabric: fabric([observed('resource_pressure', 12)]) });
  assert.equal(state.posture, 'quiet');
  assert.equal(state.visibility, 'internal_only');
  assert.equal(verifyQuietCore(state), true);
  assert.match(formatQuietCore(state), /Never silence a trusted critical event/);
});

test('detects an early rising pattern before hard warning thresholds', () => {
  const history = [
    { schema: 'nyaninja/quiet-core/v1', sensorVector: { resource_pressure: 14, execution_friction: 10 } },
    { schema: 'nyaninja/quiet-core/v1', sensorVector: { resource_pressure: 24, execution_friction: 18 } }
  ];
  const state = buildQuietCore({
    senseFabric: fabric([observed('resource_pressure', 43), observed('execution_friction', 37)]),
    history
  });
  assert.ok(['attentive', 'prepare'].includes(state.posture));
  assert.ok(state.precursors.length >= 1);
  assert.equal(state.visibility, state.posture === 'prepare' ? 'surface_concise_summary' : 'internal_only');
});

test('trusted critical events are never hidden by quiet-core filtering', () => {
  const state = buildQuietCore({
    senseFabric: fabric([observed('resource_pressure', 4)]),
    criticalEvents: [{ trusted: true, severity: 'critical' }]
  });
  assert.equal(state.posture, 'urgent_review');
  assert.equal(state.visibility, 'surface_urgent');
});

test('missing history remains unknown rather than inventing a trend', () => {
  const state = buildQuietCore({ senseFabric: fabric([]) });
  assert.equal(state.history.trendReady, false);
  assert.equal(state.interpretation.noHistoryMeansTrendUnknown, true);
  assert.equal(state.interpretation.absenceOfSignalsIsNotProofOfHealth, true);
});

test('rejects tampering and malformed sensor snapshots', () => {
  const state = buildQuietCore({ senseFabric: fabric([observed('uncertainty', 20)]) });
  assert.equal(verifyQuietCore({ ...state, visibility: 'silent_forever' }), false);
  assert.throws(() => buildQuietCore({ senseFabric: {} }), /QUIET_CORE_INPUT_INVALID/);
});
