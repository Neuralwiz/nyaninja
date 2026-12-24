import test from 'node:test';
import assert from 'node:assert/strict';
import { deriveMissionConcurrencyBudget } from '../src/core/mission-concurrency-budget.mjs';

test('resource budget takes the tightest CPU, memory, runner and model capacity', () => {
  assert.deepEqual(deriveMissionConcurrencyBudget({
    planMaxParallelism: 4,
    telemetry: {
      cpuSlots: 8, activeCpuProcesses: 2,
      availableMemoryBytes: 12_000, memoryPerTaskBytes: 3_000,
      runnerSlots: 3, modelSlots: 2, apiSlots: 4
    }
  }), { maxParallelism: 2, source: 'resource-telemetry' });
});

test('resource pressure conservatively reduces concurrency', () => {
  const result = deriveMissionConcurrencyBudget({
    planMaxParallelism: 4,
    telemetry: {
      cpuSlots: 8, availableMemoryBytes: 64_000, memoryPerTaskBytes: 4_000,
      cpuPressure: 0.94
    }
  });
  assert.equal(result.maxParallelism, 1);
});

test('zero available runner slots means wait instead of dispatch', () => {
  const result = deriveMissionConcurrencyBudget({
    planMaxParallelism: 4,
    telemetry: {
      cpuSlots: 8, availableMemoryBytes: 64_000, memoryPerTaskBytes: 4_000,
      runnerSlots: 0
    }
  });
  assert.equal(result.maxParallelism, 0);
});

test('low disk capacity reduces parallelism without raising the plan ceiling', () => {
  const result = deriveMissionConcurrencyBudget({
    planMaxParallelism: 4,
    telemetry: {
      cpuSlots: 8, availableMemoryBytes: 64_000, memoryPerTaskBytes: 4_000,
      diskFreeBytes: 500, diskPerTaskBytes: 400
    }
  });
  assert.equal(result.maxParallelism, 1);
});

test('missing or malformed telemetry is rejected rather than treated as unlimited capacity', () => {
  assert.throws(() => deriveMissionConcurrencyBudget({ planMaxParallelism: 4 }), /MISSION_CONCURRENCY_TELEMETRY_INVALID/);
  assert.throws(() => deriveMissionConcurrencyBudget({
    planMaxParallelism: 4,
    telemetry: { cpuSlots: 8, availableMemoryBytes: 100, memoryPerTaskBytes: 0 }
  }), /MISSION_CONCURRENCY_TELEMETRY_INVALID/);
});
