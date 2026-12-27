import test from 'node:test';
import assert from 'node:assert/strict';
import { createChatLaboratoryDispatch } from '../src/runner/chat-laboratory-dispatch.mjs';
import { LABORATORY_MISSION_TOOL_BINDINGS } from '../src/runner/mission-laboratory-bindings.mjs';

const binding = LABORATORY_MISSION_TOOL_BINDINGS[0];
assert.ok(binding, 'Laboratory capability bindings must exist');
const args = { fixture: 'the same committed task' };
const resultDigest = 'a'.repeat(64);

function harness(verification) {
  const task = {
    id: 'existing-laboratory-task',
    capability: { id: binding.capabilityId, version: binding.capabilityVersion },
    context: { toolArguments: args }
  };
  const compiledPlan = { planDigest: 'b'.repeat(64), tasks: [task] };
  const mission = { state: 'executing', planDigest: compiledPlan.planDigest, compiledPlan };
  let runs = 0;
  let committed = 0;
  const coordinator = {
    getMission: async () => mission,
    appendMissionEvent: async () => { committed++; throw new Error('must not change committed plan'); }
  };
  const runtime = {
    runMissionTaskGraph: async () => {
      runs++;
      return {
        status: 'completed',
        taskStates: {
          [task.id]: {
            status: 'completed', claimId: 'original-claim', resultDigest,
            result: { status: 'ok', editedFiles: ['src/sample.mjs'] }, verification
          }
        }
      };
    }
  };
  const registry = { get: name => name === binding.toolName ? { name, risk: 'read' } : null };
  const dispatch = createChatLaboratoryDispatch({
    coordinator, runtime, registry, bindings: [], authorizeTask: async () => ({ allowed: true }),
    verifyTask: async () => ({ status: 'passed' }),
    projectId: 'project', missionId: 'mission', runId: 'run', ownerId: 'owner'
  });
  return { dispatch, counters: () => ({ runs, committed }) };
}

test('ordinary chat receives completed Laboratory results only after digest-bound independent verification', async () => {
  const { dispatch, counters } = harness({ status: 'passed', resultDigest });
  const result = await dispatch({ toolName: binding.toolName, args });
  assert.equal(result.status, 'ok');
  assert.equal(result.verification, 'passed');
  assert.equal(result.resultDigest, resultDigest);
  assert.equal(result.claimId, 'original-claim');
  assert.deepEqual(counters(), { runs: 1, committed: 0 });
});

for (const [label, verification, reason, status] of [
  ['not run', { status: 'not_run', resultDigest }, 'LABORATORY_VERIFICATION_PENDING', 'blocked'],
  ['missing', null, 'LABORATORY_VERIFICATION_PENDING', 'blocked'],
  ['failed', { status: 'failed', resultDigest }, 'LABORATORY_VERIFICATION_FAILED', 'failed'],
  ['stale digest', { status: 'passed', resultDigest: 'c'.repeat(64) }, 'LABORATORY_VERIFICATION_BINDING_INVALID', 'failed']
]) {
  test('ordinary chat refuses an unverified Laboratory result: ' + label, async () => {
    const { dispatch, counters } = harness(verification);
    const result = await dispatch({ toolName: binding.toolName, args });
    assert.equal(result.status, status);
    assert.equal(result.reason, reason);
    assert.equal(result.requestedTaskId, 'existing-laboratory-task');
    assert.equal(result.verification, undefined);
    assert.equal(result.resultDigest, undefined);
    assert.equal(result.editedFiles, undefined, 'unverified patch output must not leak as delivered success');
    assert.deepEqual(counters(), { runs: 1, committed: 0 }, 'must not replay a possibly mutating task');
  });
}
