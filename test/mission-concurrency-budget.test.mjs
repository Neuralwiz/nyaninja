import test from 'node:test';
import assert from 'node:assert/strict';
import { deriveMissionConcurrencyBudget } from '../src/core/mission-concurrency-budget.mjs';

const fresh = (overrides = {}) => ({
  runtimeId: 'project-runtime',
  observedAtMs: 1_000_000,
  cpuSlots: 8,
  activeCpuProcesses: 2,
  availableMemoryBytes: 12_000,
  memoryPerTaskBytes: 3_000,
  runnerSlots: 3,
  modelSlots: 2,
  apiSlots: 4,
  ...overrides
});

test('resource budget takes the tightest CPU, memory, runner and model capacity', () => {
  assert.deepEqual(deriveMissionConcurrencyBudget({
    planMaxParallelism: 4,
    expectedRuntimeId: 'project-runtime',
    nowMs: 1_000_500,
    telemetry: fresh()
  }), { maxParallelism: 2, source: 'resource-telemetry', runtimeId: 'project-runtime', observedAtMs: 1_000_000 });
});

test('resource pressure conservatively reduces concurrency', () => {
  const result = deriveMissionConcurrencyBudget({
    planMaxParallelism: 4,
    nowMs: 1_000_500,
    telemetry: fresh({ cpuPressure: 0.94, availableMemoryBytes: 64_000, memoryPerTaskBytes: 4_000 })
  });
  assert.equal(result.maxParallelism, 1);
});

test('zero available runner slots means wait instead of dispatch', () => {
  const result = deriveMissionConcurrencyBudget({
    planMaxParallelism: 4,
    nowMs: 1_000_500,
    telemetry: fresh({ availableMemoryBytes: 64_000, memoryPerTaskBytes: 4_000, runnerSlots: 0 })
  });
  assert.equal(result.maxParallelism, 0);
});

test('low disk capacity reduces parallelism without raising the plan ceiling', () => {
  const result = deriveMissionConcurrencyBudget({
    planMaxParallelism: 4,
    nowMs: 1_000_500,
    telemetry: fresh({
      availableMemoryBytes: 64_000, memoryPerTaskBytes: 4_000,
      diskFreeBytes: 500, diskPerTaskBytes: 400
    })
  });
  assert.equal(result.maxParallelism, 1);
});

test('missing process telemetry is rejected rather than treated as idle capacity', () => {
  assert.throws(() => deriveMissionConcurrencyBudget({ planMaxParallelism: 4 }), /MISSION_CONCURRENCY_TELEMETRY_INVALID/);
  assert.throws(() => deriveMissionConcurrencyBudget({
    planMaxParallelism: 4,
    nowMs: 1_000_500,
    telemetry: fresh({ activeCpuProcesses: undefined })
  }), /MISSION_CONCURRENCY_TELEMETRY_INVALID/);
  assert.throws(() => deriveMissionConcurrencyBudget({
    planMaxParallelism: 4,
    telemetry: { cpuSlots: 8, availableMemoryBytes: 100, memoryPerTaskBytes: 0 }
  }), /MISSION_CONCURRENCY_TELEMETRY_INVALID/);
});

test('absent optional PSI telemetry still yields a usable concurrency budget', () => {
  for (const pressure of [null, undefined]) {
    const result = deriveMissionConcurrencyBudget({
      planMaxParallelism: 4,
      nowMs: 1_000_500,
      telemetry: fresh({
        availableMemoryBytes: 64_000, memoryPerTaskBytes: 4_000,
        cpuPressure: pressure, memoryPressure: pressure
      })
    });
    assert.equal(result.maxParallelism >= 1, true);
    assert.equal(result.source, 'resource-telemetry');
  }
});

test('invalid optional PSI telemetry still fails closed', () => {
  for (const cpuPressure of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, -1, 1.01, 'high']) {
    assert.throws(() => deriveMissionConcurrencyBudget({
      planMaxParallelism: 4,
      nowMs: 1_000_500,
      telemetry: fresh({ cpuPressure, availableMemoryBytes: 64_000, memoryPerTaskBytes: 4_000 })
    }), /MISSION_CONCURRENCY_TELEMETRY_INVALID/);
  }
  for (const memoryPressure of [Number.NaN, Number.POSITIVE_INFINITY, -1, 'high']) {
    assert.throws(() => deriveMissionConcurrencyBudget({
      planMaxParallelism: 4,
      nowMs: 1_000_500,
      telemetry: fresh({ memoryPressure, availableMemoryBytes: 64_000, memoryPerTaskBytes: 4_000 })
    }), /MISSION_CONCURRENCY_TELEMETRY_INVALID/);
  }
});

test('stale or foreign runtime telemetry is rejected', () => {
  assert.throws(() => deriveMissionConcurrencyBudget({
    planMaxParallelism: 4,
    nowMs: 1_020_000,
    telemetry: fresh()
  }), /MISSION_CONCURRENCY_TELEMETRY_STALE/);
  assert.throws(() => deriveMissionConcurrencyBudget({
    planMaxParallelism: 4,
    expectedRuntimeId: 'other-runtime',
    nowMs: 1_000_500,
    telemetry: fresh()
  }), /MISSION_CONCURRENCY_TELEMETRY_IDENTITY_MISMATCH/);
});
