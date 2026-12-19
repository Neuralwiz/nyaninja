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


test('journal failures flow through cognitive attention into readiness and live scheduler budget', async () => {
  const runtime = createNyaNinjaRuntime({ runId: 'attention-readiness-runtime', missionId: 'm-attention' });
  await runtime.journal.append({
    kind: 'tool', name: 'browser.verify', status: 'failed',
    input: { scenario: 'gameplay-mobile-smoke' },
    output: { reason: 'MOBILE_SCENE_UNREADABLE' }
  });
  const readiness = await runtime.evaluateMissionReadiness({ scope: 'mission:m-attention', nowMs: Date.now() });
  assert.equal(readiness.schema, 'nyaninja/mission-readiness/v1');
  assert.equal(readiness.posture.level, 'cautious');
  assert.ok(readiness.attention.signalCount >= 1);
  assert.ok(readiness.preparation.includes('checkpoint_before_mutation'));
  assert.equal(readiness.permissionsChanged, false);

  const compiledPlan = compileMissionPlan({
    plan: {
      schema: 'nyaninja/mission-plan/v1', missionId: 'm-attention', projectId: 'p-attention',
      maxParallelism: 3,
      tasks: [0, 1, 2].map(index => ({
        id: 'task-' + index, goal: 'Run bounded verification ' + index,
        capability: { id: 'test-capability', version: '1' },
        risk: 'read', permissions: [], dependsOn: [], context: {},
        resultSchema: 'nyaninja/task-result/v1'
      }))
    },
    capabilityProfiles: [{ id: 'test-capability', version: '1', permissions: [], maxRisk: 'read' }]
  });
  let active = 0, peak = 0;
  const result = await runtime.runMissionTaskGraph({
    compiledPlan, store: createMemoryMissionTaskStore(),
    authorizeTask: async () => ({ allowed: true, approved: true }),
    executeTask: async () => {
      active++; peak = Math.max(peak, active);
      await new Promise(resolve => setTimeout(resolve, 5));
      active--;
      return { status: 'ok' };
    },
    verifyTask: async ({ resultDigest }) => ({ status: 'passed', resultDigest })
  });
  assert.equal(result.status, 'completed');
  assert.equal(peak, 1, 'cautious readiness serializes new task dispatch');
  assert.equal(runtime.getMissionPosture('mission:m-attention').level, 'cautious');
});

test('readiness state can be restored from an explicit runtime checkpoint', async () => {
  const first = createNyaNinjaRuntime({ runId: 'readiness-checkpoint-a' });
  await first.journal.append({
    kind: 'tool', name: 'browser.verify', status: 'failed',
    input: { scenario: 'restore-posture' }, output: { reason: 'CHECK_FAILED' }
  });
  await first.evaluateMissionReadiness({ scope: 'mission:checkpoint', nowMs: 1000 });
  const checkpoint = first.getMissionPostureSnapshot();
  const restored = createNyaNinjaRuntime({
    runId: 'readiness-checkpoint-b', missionPostureState: checkpoint
  });
  assert.equal(restored.getMissionPosture('mission:checkpoint', 1001).level, 'cautious');
});
