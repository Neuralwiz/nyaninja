import test from 'node:test';
import assert from 'node:assert/strict';
import { createMissionWaveCoordinator } from '../src/core/mission-wave-coordinator.mjs';
import { compileMissionPlan } from '../src/core/mission-task-graph.mjs';

const profiles = [{ id: 'research', version: '1.0.0', permissions: ['web.read'], maxRisk: 'read' }];
const makePlan = (goal, missionId = 'mission-1', projectId = 'project-1') => compileMissionPlan({
  plan: {
    schema: 'nyaninja/mission-plan/v1', missionId, projectId, maxParallelism: 1,
    tasks: [{
      id: 'inspect', goal, capability: { id: 'research', version: '1.0.0' },
      risk: 'read', permissions: ['web.read'], dependsOn: [],
      context: { scope: 'bounded' }, resultSchema: 'nyaninja/specialist-result/v1'
    }]
  },
  capabilityProfiles: profiles
});

function fixture(taskStates = { inspect: { status: 'completed', verification: { status: 'passed' } } }) {
  const priorPlan = makePlan('Inspect the current repository');
  const mission = {
    projectId: 'project-1', missionId: 'mission-1', state: 'completed',
    planDigest: priorPlan.planDigest, compiledPlan: priorPlan, waveIndex: 1
  };
  let appended = null;
  const missionStore = {
    async getMission() { return structuredClone(mission); },
    async append(command) {
      appended = structuredClone(command);
      const nextPlan = makePlan(command.payload.plan.tasks[0].goal);
      return {
        created: true,
        mission: {
          ...mission, state: 'planned', planDigest: nextPlan.planDigest,
          compiledPlan: nextPlan, waveIndex: 2
        }
      };
    }
  };
  const taskStore = {
    async getTaskStates(input) {
      assert.equal(input.planDigest, priorPlan.planDigest);
      return structuredClone(taskStates);
    }
  };
  return { mission, missionStore, taskStore, get appended() { return appended; }, priorPlan };
}

test('next wave is blocked unless every task in the exact previous plan is verified', async () => {
  const f = fixture({ inspect: { status: 'completed' } });
  let authorizationCalls = 0;
  const coordinator = createMissionWaveCoordinator({
    missionStore: f.missionStore, taskStore: f.taskStore,
    authorizeWave: async () => { authorizationCalls++; return { approved: true, ownerId: 'owner', authorizationId: 'permit_1234567890123456' }; }
  });
  const result = await coordinator.startNextWave({
    projectId: 'project-1', missionId: 'mission-1',
    plan: { projectId: 'project-1', missionId: 'mission-1', tasks: [{ goal: 'Improve tests' }] },
    correlationId: 'corr-1'
  });
  assert.equal(result.started, false);
  assert.equal(result.reason, 'MISSION_PREVIOUS_WAVE_NOT_FULLY_VERIFIED');
  assert.equal(authorizationCalls, 0);
  assert.equal(f.appended, null);
});

test('owner-approved next wave preserves mission identity and carries verified predecessor evidence', async () => {
  const f = fixture();
  let authorizationInput = null;
  const coordinator = createMissionWaveCoordinator({
    missionStore: f.missionStore, taskStore: f.taskStore,
    authorizeWave: async input => {
      authorizationInput = input;
      return { approved: true, ownerId: 'owner-1', authorizationId: 'permit_1234567890123456' };
    },
    now: () => Date.parse('2026-12-19T12:00:00.000Z')
  });
  const plan = {
    schema: 'nyaninja/mission-plan/v1', missionId: 'mission-1', projectId: 'project-1',
    maxParallelism: 1,
    tasks: [{
      id: 'improve', goal: 'Improve tests and verify the build',
      capability: { id: 'research', version: '1.0.0' }, risk: 'read',
      permissions: ['web.read'], dependsOn: [], context: { scope: 'bounded' },
      resultSchema: 'nyaninja/specialist-result/v1'
    }]
  };
  const result = await coordinator.startNextWave({
    projectId: 'project-1', missionId: 'mission-1', plan, correlationId: 'corr-2',
    authorization: { permitId: 'permit_1234567890123456', ownerId: 'owner-1', actionDigest: 'a'.repeat(64) }
  });
  assert.equal(result.started, true);
  assert.equal(result.nextWave.waveIndex, 2);
  assert.equal(result.nextWave.state, 'planned');
  assert.equal(f.appended.type, 'mission.wave_started');
  assert.deepEqual(f.appended.actor, { kind: 'owner', id: 'owner-1' });
  assert.equal(f.appended.payload.previousPlanDigest, f.priorPlan.planDigest);
  assert.equal(f.appended.payload.previousWaveEvidenceDigest, authorizationInput.previousWaveEvidenceDigest);
  assert.match(f.appended.payload.previousWaveEvidenceDigest, /^[a-f0-9]{64}$/);
  assert.equal(f.appended.payload.authorizationId, 'permit_1234567890123456');
});

test('wave preparation is read-only and returns the evidence digest needed for an owner permit', async () => {
  const f = fixture();
  const coordinator = createMissionWaveCoordinator({
    missionStore: f.missionStore, taskStore: f.taskStore,
    authorizeWave: async () => { throw new Error('PREPARE_MUST_NOT_AUTHORIZE'); }
  });
  const result = await coordinator.prepareNextWave({ projectId: 'project-1', missionId: 'mission-1' });
  assert.equal(result.ready, true);
  assert.equal(result.nextWaveIndex, 2);
  assert.equal(result.previousPlanDigest, f.priorPlan.planDigest);
  assert.match(result.previousWaveEvidenceDigest, /^[a-f0-9]{64}$/);
});
