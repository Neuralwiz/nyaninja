import test from 'node:test';
import assert from 'node:assert/strict';
import { observeThermalHorizon, formatThermalHorizon } from '../src/core/thermal-horizon.mjs';

const tool = (status, seq) => ({ kind: 'tool', name: 'inspect', status, seq });
test('Thermal Horizon is deterministic, bounded and explicitly non-physical', () => {
  const input = { receipts: Array.from({ length: 120 }, (_, i) => tool(i % 3 ? 'ok' : 'unknown', i)),
    noProgressStreak: 2, remainingMs: 4000, maxRunMs: 10000 };
  const state = observeThermalHorizon(input);
  assert.deepEqual(state, observeThermalHorizon(input));
  assert.equal(state.observed.receiptCount, 80);
  assert.match(state.scale, /not_physical_temperature/);
  assert.equal(state.boundary.actionTaken, false);
  assert.match(formatThermalHorizon(state), /advisory/);
});
test('uncertainty is distinguished from resource pressure', () => {
  const state = observeThermalHorizon({ receipts: [tool('unknown', 1), tool('not_run', 2)], remainingMs: 9000, maxRunMs: 10000 });
  assert.equal(state.limitingFactor, 'insufficient_evidence');
  assert.equal(state.recommendation, 'observe_and_reconcile');
  assert.equal(state.thermal.uncertainty, 100);
});
test('resource pressure recommends budget preservation without changing budgets', () => {
  const state = observeThermalHorizon({ receipts: [tool('ok', 1)], remainingMs: 1000, maxRunMs: 10000 });
  assert.equal(state.limitingFactor, 'resource_pressure');
  assert.equal(state.recommendation, 'preserve_budget_and_reduce_scope');
  assert.equal(state.boundary.executionAuthority, 'none');
});
test('stagnation recommends a change of approach, not more reasoning', () => {
  const state = observeThermalHorizon({ receipts: [tool('ok', 1), tool('ok', 2)], noProgressStreak: 5 });
  assert.equal(state.limitingFactor, 'stagnation');
  assert.equal(state.recommendation, 'change_approach_before_more_reasoning');
});
test('productive evidence supports continuing current reasoning depth', () => {
  const state = observeThermalHorizon({ receipts: [tool('ok', 1), tool('ok', 2), tool('ok', 3)], noProgressStreak: 0 });
  assert.equal(state.productiveSignal, true);
  assert.equal(state.recommendation, 'continue_with_current_reasoning_depth');
});
test('formatter rejects malformed state', () => {
  assert.throws(() => formatThermalHorizon({}), /THERMAL_HORIZON_STATE_INVALID/);
});
