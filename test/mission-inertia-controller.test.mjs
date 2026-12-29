import test from 'node:test';
import assert from 'node:assert/strict';
import { createMissionInertiaController } from '../src/core/mission-inertia-controller.mjs';

const config = { windowMs: 60000, halfLifeMs: 60000, deepThreshold: 1, freezeThreshold: 2, freezeDurationMs: 30000 };
const repeatedFailure = { tool: 'terminal', transition: 'STAGNATED', failure: 'TEST_FAILURE', actionFingerprint: 'a'.repeat(64), fingerprint: 'b'.repeat(64) };

test('repeated identical failures increase inertia and freeze only that strategy', () => {
  const controller = createMissionInertiaController(null, config);
  assert.equal(controller.observe({ transitions: [repeatedFailure], nowMs: 1000 })[0].directive, 'ALTERNATIVE_PROBE');
  const decision = controller.observe({ transitions: [repeatedFailure], nowMs: 1001 })[0];
  assert.equal(decision.directive, 'HOLD_AND_ESCALATE');
  assert.equal(decision.allowed, false);
  assert.equal(controller.isFrozen('terminal', 'TEST_FAILURE', 1002, 'a'.repeat(64)), true);
  assert.equal(controller.isFrozen('terminal', 'OTHER_FAILURE', 1002, 'a'.repeat(64)), false);
  assert.equal(controller.isFrozen('terminal', 'TEST_FAILURE', 1002, 'c'.repeat(64)), false);
  assert.equal(controller.getActionFreeze('terminal', 'a'.repeat(64), 1002).failure, 'TEST_FAILURE');
  assert.equal(controller.getActionFreeze('terminal', 'c'.repeat(64), 1002), null);
});

test('freeze and inertia survive a checkpoint round trip', () => {
  const first = createMissionInertiaController(null, config);
  first.observe({ transitions: [repeatedFailure], nowMs: 1000 });
  first.observe({ transitions: [repeatedFailure], nowMs: 1001 });
  const resumed = createMissionInertiaController(JSON.parse(JSON.stringify(first.snapshot())), config);
  assert.equal(resumed.observe({ transitions: [repeatedFailure], nowMs: 1002 })[0].directive, 'HOLD_AND_ESCALATE');
});

test('verified progress clears a matching freeze and explicitly resumes the strategy', () => {
  const controller = createMissionInertiaController(null, config);
  controller.observe({ transitions: [repeatedFailure, repeatedFailure], nowMs: 1000 });
  const decision = controller.observe({ transitions: [{ tool: 'terminal', transition: 'RESOLVED', failure: null, actionFingerprint: 'a'.repeat(64) }], nowMs: 1001 })[0];
  assert.equal(decision.directive, 'RESUME_STRATEGY');
  assert.equal(controller.isFrozen('terminal', 'TEST_FAILURE', 1001), false);
});

test('expired freezes decay and malformed checkpoint state is ignored', () => {
  const malformed = createMissionInertiaController({
    schema: 'nyaninja/mission-inertia/v1',
    history: [{ fingerprint: 'bad', tool: 'terminal', failure: 'TEST_FAILURE', tsMs: 1000, weight: 1 }],
    frozen: [{ key: 'terminal:TEST_FAILURE', fingerprint: 'bad', tool: 'terminal', failure: 'TEST_FAILURE', untilMs: 999999 }]
  }, config);
  assert.equal(malformed.isFrozen('terminal', 'TEST_FAILURE', 1000), false);
  const fresh = createMissionInertiaController(null, config);
  fresh.observe({ transitions: [repeatedFailure, repeatedFailure], nowMs: 1000 });
  assert.notEqual(fresh.observe({ transitions: [repeatedFailure], nowMs: 62000 })[0].directive, 'HOLD_AND_ESCALATE');
});

test('unknown transitions are ignored and invalid times fail closed', () => {
  const controller = createMissionInertiaController(null, config);
  assert.deepEqual(controller.observe({ transitions: [{ tool: 'terminal', transition: 'MAGIC', failure: 'X' }], nowMs: 1000 }), []);
  assert.throws(() => controller.observe({ transitions: [], nowMs: -1 }), /MISSION_INERTIA_TIME_INVALID/);
});

test('a changed revision or argument fingerprint is not frozen with the previous identical failure', () => {
  const controller = createMissionInertiaController(null, config);
  const scoped = { ...repeatedFailure, scope: '1:aaa' };
  controller.observe({ transitions: [scoped, scoped], nowMs: 1000 });
  assert.equal(controller.getActionFreeze('terminal', 'a'.repeat(64), 1001, '1:aaa').failure, 'TEST_FAILURE');
  assert.equal(controller.getActionFreeze('terminal', 'a'.repeat(64), 1001, '2:aaa'), null);
  assert.equal(controller.getActionFreeze('terminal', 'c'.repeat(64), 1001, '1:aaa'), null);
});

test('a verified recovery breaks the failure streak for only the resolved action', () => {
  const controller = createMissionInertiaController(null, config);
  const other = { ...repeatedFailure, actionFingerprint: 'd'.repeat(64) };
  controller.observe({ transitions: [repeatedFailure, repeatedFailure, other, other], nowMs: 1000 });
  controller.observe({ transitions: [{ ...repeatedFailure, transition: 'RESOLVED', failure: null }], nowMs: 1001 });
  const resumed = createMissionInertiaController(controller.snapshot(), config);
  assert.equal(resumed.observe({ transitions: [repeatedFailure], nowMs: 1002 })[0].allowed, true);
  assert.equal(resumed.observe({ transitions: [other], nowMs: 1002 })[0].allowed, false);
});
