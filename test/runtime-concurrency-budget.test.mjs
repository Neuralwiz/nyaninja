import test from 'node:test';
import assert from 'node:assert/strict';
import { createNyaNinjaRuntime } from '../src/core/runtime.mjs';
import { compileMissionPlan } from '../src/core/mission-task-graph.mjs';
import { createMemoryMissionTaskStore } from '../src/core/mission-task-scheduler.mjs';

const capabilityProfiles = [{ id: 'test-capability', version: '1', permissions: [], maxRisk: 'read' }];

const compiledPlan = (missionId, projectId) => compileMissionPlan({
  plan: {
    schema: 'nyaninja/mission-plan/v1', missionId, projectId,
    maxParallelism: 3,
    tasks: [{
      id: 'task-a', goal: 'Run a bounded task',
      capability: { id: 'test-capability', version: '1' },
      risk: 'read', permissions: [], dependsOn: [], context: {},
      resultSchema: 'nyaninja/task-result/v1'
    }]
  },
  capabilityProfiles
});

const containerTelemetry = (projectId, overrides = {}) => ({
  runtimeId: projectId,
  observedAtMs: Date.now(),
  cpuSlots: 4,
  activeCpuProcesses: 0,
  availableMemoryBytes: 2_147_483_648,
  memoryPerTaskBytes: 536_870_912,
  runnerSlots: 6,
  activeRunnerJobs: 0,
  cpuPressure: null,
  memoryPressure: null,
  diskFreeBytes: 8_000_000_000,
  diskPerTaskBytes: 268_435_456,
  ...overrides
});

test('runtime accepts container telemetry with absent PSI and keeps a non-zero execution budget', async () => {
  const projectId = 'p-capacity-null-psi';
  const runtime = createNyaNinjaRuntime({
    runId: 'capacity-null-psi-runtime',
    getMissionConcurrencyTelemetry: async () => containerTelemetry(projectId)
  });
  let executions = 0;
  const result = await runtime.runMissionTaskGraph({
    compiledPlan: compiledPlan('m-capacity-null-psi', projectId),
    store: createMemoryMissionTaskStore(),
    authorizeTask: async () => ({ allowed: true, approved: true }),
    executeTask: async () => {
      executions++;
      return { status: 'ok' };
    },
    verifyTask: async ({ resultDigest }) => ({ status: 'passed', resultDigest })
  });
  assert.equal(result.status, 'completed');
  assert.equal(executions, 1);
  const unavailable = runtime.journal.entries.filter(entry => entry.name === 'mission.concurrency_budget_unavailable');
  assert.equal(unavailable.length, 0);
  const budgetEvents = runtime.journal.entries.filter(entry => entry.name === 'mission.concurrency_budget');
  assert.equal(budgetEvents.at(-1).output.effectiveParallelism >= 1, true);
});

test('runtime journal retains error and code when concurrency telemetry is invalid', async () => {
  const projectId = 'p-capacity-invalid-psi';
  const runtime = createNyaNinjaRuntime({
    runId: 'capacity-invalid-psi-runtime',
    getMissionConcurrencyTelemetry: async () => containerTelemetry(projectId, { cpuPressure: Number.NaN })
  });
  let executions = 0;
  const result = await runtime.runMissionTaskGraph({
    compiledPlan: compiledPlan('m-capacity-invalid-psi', projectId),
    store: createMemoryMissionTaskStore(),
    authorizeTask: async () => ({ allowed: true, approved: true }),
    executeTask: async () => {
      executions++;
      return { status: 'ok' };
    },
    verifyTask: async ({ resultDigest }) => ({ status: 'passed', resultDigest })
  });
  assert.equal(result.status, 'in_progress');
  assert.equal(result.reason, 'NO_EXECUTION_CAPACITY');
  assert.equal(executions, 0);
  const unavailable = runtime.journal.entries.find(entry => entry.name === 'mission.concurrency_budget_unavailable');
  assert.ok(unavailable);
  assert.equal(unavailable.status, 'blocked');
  assert.equal(unavailable.input.error, 'MISSION_CONCURRENCY_TELEMETRY_INVALID');
  assert.equal(unavailable.input.code, 'MISSION_CONCURRENCY_TELEMETRY_INVALID');
  assert.equal(unavailable.output.error, 'MISSION_CONCURRENCY_TELEMETRY_INVALID');
  assert.equal(unavailable.output.code, 'MISSION_CONCURRENCY_TELEMETRY_INVALID');
});
