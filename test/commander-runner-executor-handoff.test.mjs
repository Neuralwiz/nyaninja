import test from 'node:test';
import assert from 'node:assert/strict';
import { createCommanderMissionBridge } from '../src/core/mission-commander-bridge.mjs';
import { fixture, compiledPlan, adapters } from './mission-commander-bridge-fixtures.mjs';

test('Commander passes an explicitly bound Runner executor and authorizes Runner capabilities separately from ToolRegistry', async () => {
  const f = fixture();
  const runnerBinding = {
    capabilityId: 'research', capabilityVersion: '1',
    id: 'mission-runner-bridge', version: '1',
    permissions: ['web.read'], maxRisk: 'read', requireApproval: false
  };
  let authorizedRunner = null;
  let runtimeInput = null;
  f.runtime.runMissionTaskGraph = async input => {
    runtimeInput = input;
    const decision = await input.authorizeTask({
      task: structuredClone(compiledPlan.tasks[0]),
      missionId: 'mission-1', projectId: 'project-1',
      planDigest: compiledPlan.planDigest
    });
    assert.equal(decision.allowed, true);
    return { status: 'completed', taskStates: {} };
  };
  const runnerExecutor = async () => ({ deferred: true, runnerJobId: 'a'.repeat(32), leaseMs: 60_000 });
  const bridge = createCommanderMissionBridge({
    coordinator: f.coordinator,
    runtime: f.runtime,
    registry: null,
    bindings: [],
    verifyTask: adapters.verifyTask,
    missionRunnerExecutor: runnerExecutor,
    missionRunnerBindings: [runnerBinding],
    authorizeRunnerTask: async input => {
      authorizedRunner = input.runnerBinding;
      return { allowed: true, approved: true };
    }
  });

  const result = await bridge.executeCommitted({ projectId: 'project-1', missionId: 'mission-1' });
  assert.equal(result.status, 'completed');
  assert.equal(runtimeInput.missionRunnerExecutor, runnerExecutor);
  assert.deepEqual(runtimeInput.missionRunnerBindings, [runnerBinding]);
  assert.deepEqual(authorizedRunner, {
    id: 'mission-runner-bridge', version: '1',
    capabilityId: 'research', capabilityVersion: '1',
    permissions: ['web.read'], maxRisk: 'read', requireApproval: false
  });
});
