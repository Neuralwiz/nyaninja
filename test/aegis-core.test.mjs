import test from 'node:test';
import assert from 'node:assert/strict';
import { observeAegis, formatAegisObservation, AEGIS_SIGNAL_CODES } from '../src/core/aegis-core.mjs';

const receipt = (status, seq) => ({ kind: 'tool', name: 'inspect', status, seq });
test('Aegis is deterministic, bounded and exposes a passive protective envelope', () => {
  const input = { receipts: Array.from({ length: 120 }, (_, i) => receipt(i % 4 ? 'ok' : 'unknown', i)),
    noProgressStreak: 3, remainingMs: 1000, maxRunMs: 10000 };
  const a = observeAegis(input);
  assert.deepEqual(a, observeAegis(input));
  assert.equal(a.observed.receiptCount, 80);
  assert.equal(a.boundary.actionTaken, false);
  assert.equal(a.boundary.executionAuthority, 'none');
  assert.match(formatAegisObservation(a), /not authority/i);
});
test('unknown and not_run remain uncertainty and are never counted as success', () => {
  const state = observeAegis({ receipts: [receipt('unknown', 1), receipt('not_run', 2)] });
  assert.equal(state.observed.uncertainCount, 2);
  assert.equal(state.observed.successCount, 0);
  assert.equal(state.signals[0].code, AEGIS_SIGNAL_CODES.UNCERTAIN);
});
test('high pressure recommends containment without performing it', () => {
  const state = observeAegis({ receipts: Array.from({ length: 12 }, (_, i) => receipt('failed', i)),
    noProgressStreak: 8, remainingMs: 100, maxRunMs: 1000 });
  assert.equal(state.containment, 'isolate_and_request_policy_review');
  assert.equal(state.boundary.actionTaken, false);
});
test('forecasts are explicitly distinct from observations', () => {
  const state = observeAegis({ receipts: [receipt('ok', 1), receipt('ok', 2)] });
  assert.equal(state.forecast.certainty, 'forecast_not_observation');
  assert.ok(state.signals.every(signal => signal.kind === 'observation'));
});
test('malformed state is rejected by formatter', () => {
  assert.throws(() => formatAegisObservation({}), /AEGIS_STATE_INVALID/);
});
