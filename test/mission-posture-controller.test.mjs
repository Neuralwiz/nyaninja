import test from 'node:test';
import assert from 'node:assert/strict';
import { createMissionPostureController } from '../src/core/mission-posture-controller.mjs';

test('scoped signals raise readiness and cap concurrency without interrupting work', () => {
  const field = createMissionPostureController();
  const posture = field.observe({ scope: 'mission:alpha', nowMs: 1000, signals: [
    { id: 'runner-lag', score: 68, evidence: 'observed' }
  ] });
  assert.equal(posture.level, 'cautious');
  assert.equal(posture.actionTaken, false);
  assert.equal(posture.permissionsChanged, false);
  assert.equal(field.getConcurrencyBudget({
    scope: 'mission:alpha', planMaxParallelism: 4, resourceMaxParallelism: 3, nowMs: 1001
  }).maxParallelism, 1);
  assert.equal(field.getPosture('mission:beta', 1001).level, 'normal');
});

test('inferred signals can increase monitoring but cannot independently trigger protective posture', () => {
  const field = createMissionPostureController();
  const posture = field.observe({ scope: 'runner:browser', nowMs: 1000, signals: [
    { id: 'predicted-failure', score: 100, evidence: 'inferred' }
  ] });
  assert.equal(posture.level, 'cautious');
  assert.equal(field.getConcurrencyBudget({
    scope: 'runner:browser', planMaxParallelism: 4, nowMs: 1001
  }).maxParallelism, 1);
});

test('observed protective signal pauses new dispatch and expires back to normal', () => {
  const field = createMissionPostureController();
  field.observe({ scope: 'mission:alpha', nowMs: 1000, signals: [
    { id: 'verified-integrity-risk', score: 95, evidence: 'observed', ttlMs: 500 }
  ] });
  assert.equal(field.getConcurrencyBudget({
    scope: 'mission:alpha', planMaxParallelism: 4, nowMs: 1100
  }).maxParallelism, 0);
  assert.equal(field.getPosture('mission:alpha', 1500).level, 'normal');
});

test('posture survives checkpoint restore and expires deterministically', () => {
  const first = createMissionPostureController();
  first.observe({ scope: 'project:demo', nowMs: 1000, signals: [
    { id: 'pressure', score: 40, evidence: 'observed', ttlMs: 2000 }
  ] });
  const restored = createMissionPostureController(JSON.parse(JSON.stringify(first.snapshot())));
  assert.equal(restored.getPosture('project:demo', 1500).level, 'alert');
  assert.equal(restored.getPosture('project:demo', 3000).level, 'normal');
});

test('malformed sensor data fails closed', () => {
  const field = createMissionPostureController();
  assert.throws(() => field.observe({ scope: 'mission:a', nowMs: 1, signals: [{ id: 'x', score: 101 }] }),
    /MISSION_POSTURE_SIGNAL_INVALID/);
  assert.throws(() => field.getConcurrencyBudget({ scope: 'mission:a', planMaxParallelism: 5 }),
    /MISSION_POSTURE_BUDGET_INVALID/);
});
