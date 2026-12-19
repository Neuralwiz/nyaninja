import test from 'node:test';
import assert from 'node:assert/strict';
import { createNyaNinjaRuntime } from '../src/core/runtime.mjs';
import { compileMissionPlan } from '../src/core/mission-task-graph.mjs';
import { createMemoryMissionTaskStore } from '../src/core/mission-task-scheduler.mjs';

test('runtime posture sensors flow into the real mission scheduler dispatch budget', async () => {
  let sensorReads = 0;
  const runtime = createNyaNinjaRuntime({
    runId: 'posture-pipeline-runtime',
    getMissionPostureSignals: async context => {
      sensorReads++;
      assert.equal(context.missionId, 'm-posture');
      return [{ id: 'verified-runner-integrity-risk', score: 96, evidence: 'observed', ttlMs: 60_000 }];
    }
  });
  const compiledPlan = compileMissionPlan({
    plan: {
      schema: 'nyaninja/mission-plan/v1', missionId: 'm-posture', projectId: 'p-posture',
      maxParallelism: 3,
      tasks: [{
        id: 'task-a', goal: 'Run a bounded task',
        capability: { id: 'test-capability', version: '1' },
        risk: 'read', permissions: [], dependsOn: [], context: {},
        resultSchema: 'nyaninja/task-result/v1'
      }]
    },
    capabilityProfiles: [{ id: 'test-capability', version: '1', permissions: [], maxRisk: 'read' }]
  });
  const result = await runtime.runMissionTaskGraph({
    compiledPlan, store: createMemoryMissionTaskStore(),
    authorizeTask: async () => ({ allowed: true, approved: true }),
    executeTask: async () => { throw new Error('protective posture must prevent new dispatch'); },
    verifyTask: async ({ resultDigest }) => ({ status: 'passed', resultDigest })
  });
  assert.equal(sensorReads, 1);
  assert.equal(result.status, 'in_progress');
  assert.equal(result.reason, 'NO_EXECUTION_CAPACITY');
  assert.equal(runtime.getMissionPosture('mission:m-posture').level, 'protective');
  const budgetEvents = runtime.journal.entries.filter(entry => entry.name === 'mission.concurrency_budget');
  assert.equal(budgetEvents.at(-1).output.effectiveParallelism, 0);
});
