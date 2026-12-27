import test from 'node:test';
import assert from 'node:assert/strict';
import { runAgent, runPolicy } from '../src/core/agent-loop.mjs';
import { ToolRegistry } from '../src/core/tool-registry.mjs';
import { compileMissionPlan } from '../src/core/mission-task-graph.mjs';
import { createMemoryMissionTaskStore, runMissionTaskGraph } from '../src/core/mission-task-scheduler.mjs';
import { createChatLaboratoryDispatch } from '../src/runner/chat-laboratory-dispatch.mjs';
import { LABORATORY_MISSION_TOOL_BINDINGS } from '../src/runner/mission-laboratory-bindings.mjs';
import { engineeringFeedback, finishEngineeringStep } from '../src/runner/engineering-proof-integration.mjs';
import { projectMutation } from '../src/runner/project-outcome.mjs';
import { needsClosingEngineeringRetest } from '../src/runner/engineering-proof-integration.mjs';

const answerPolicy = { validate: async () => ({ ok: true }), strip: async text => text };
const allow = async () => ({ allowed: true });
const PATCH = 'a'.repeat(64);
const COMMIT = 'b'.repeat(40);

function sourceCheck(exitCode, patchSha256 = PATCH) {
  return {
    kind: 'tool', name: 'terminal_exec', status: 'ok',
    input: { command: 'node --test test/sum.test.mjs', cwd: '/opt/nyaninja-source' },
    output: {
      workspaceRevision: 3, exitCode, success: exitCode === 0,
      session: { cwd: '/opt/nyaninja-source' },
      workspaceSync: { revision: 3, complete: true, exportComplete: true, rejected: [], saved: [], deleted: [] },
      checkInputsDigest: 'c'.repeat(64), patchSha256, commitSha: COMMIT
    }
  };
}

test('a small product-source defect is visible as a failed check until a later bound retest', async () => {
  const edit = {
    kind: 'tool', name: 'terminal_exec', status: 'ok',
    input: { command: 'python3 repair_sum.py', cwd: '/opt/nyaninja-source' },
    output: { session: { cwd: '/opt/nyaninja-source' }, exitCode: 0, success: true }
  };
  assert.equal(projectMutation(edit), true);
  const failed = sourceCheck(1, 'd'.repeat(64));
  const patch = { kind: 'tool', name: 'product_source_save_patch', status: 'ok',
    output: { status: 'saved', sha256: PATCH, commitSha: COMMIT, path: 'self-repair/source.patch' } };
  assert.equal(engineeringFeedback([failed, edit, patch], 3).next, 'verify');
  const repaired = engineeringFeedback([failed, edit, patch, sourceCheck(0)], 3);
  assert.equal(repaired.next, 'independent_verify');
});

test('patch B stays blocked until patch A is independently verified', async () => {
  const compiled = compileMissionPlan({
    plan: {
      schema: 'nyaninja/mission-plan/v1', missionId: 'mission-dep', projectId: 'proj-dep', maxParallelism: 1,
      tasks: [
        { id: 'patch-a', goal: 'Apply patch A', capability: { id: 'lab.construct', version: '1' },
          risk: 'write', permissions: ['workspace.write'], dependsOn: [], context: {}, resultSchema: 'nyaninja/task-result/v1' },
        { id: 'patch-b', goal: 'Apply patch B after A', capability: { id: 'lab.construct', version: '1' },
          risk: 'write', permissions: ['workspace.write'], dependsOn: ['patch-a'], context: {}, resultSchema: 'nyaninja/task-result/v1' }
      ]
    },
    capabilityProfiles: [{ id: 'lab.construct', version: '1', permissions: ['workspace.write'], maxRisk: 'write' }]
  });
  const executed = [];
  const store = createMemoryMissionTaskStore();
  const first = await runMissionTaskGraph({
    compiledPlan: compiled, store, authorizeTask: allow,
    executeTask: async ({ task }) => { executed.push(task.id); return { patch: task.id }; },
    verifyTask: async ({ task, resultDigest }) => task.id === 'patch-a'
      ? { status: 'not_run', reason: 'VERIFIER_UNAVAILABLE', resultDigest }
      : { status: 'passed', resultDigest }
  });
  assert.equal(first.status, 'needs_verification');
  assert.deepEqual(executed, ['patch-a']);
  assert.equal(first.taskStates['patch-b']?.status ?? 'pending', 'pending');
});

test('a failed check after the first repair requires a second scoped correction', async () => {
  const rows = [
    sourceCheck(1, 'd'.repeat(64)),
    { kind: 'tool', name: 'product_source_save_patch', status: 'ok',
      output: { status: 'saved', sha256: 'e'.repeat(64), path: 'self-repair/source.patch' } },
    sourceCheck(1, 'e'.repeat(64))
  ];
  const feedback = engineeringFeedback(rows, 3);
  assert.equal(feedback.next, 'diagnose');
  const guard = await finishEngineeringStep(rows, 3, async () => ({ revision: 3, files: [] }));
  assert.equal(guard.reason, 'ENGINEERING_DIAGNOSE');
});

test('budget stop with an open verification step stays resumable and unverified', async () => {
  let modelCalls = 0;
  const registry = new ToolRegistry().register({
    name: 'read_source', description: 'Read a source', risk: 'read',
    inputSchema: { type: 'object', properties: { id: { type: 'integer' } }, required: ['id'], additionalProperties: false },
    execute: async ({ id }) => ({ id, text: 'source-' + id })
  });
  const result = await runAgent({
    runId: 'product-source-budget',
    goal: 'Repair the checkout and verify independently',
    registry, authorizeTool: allow, answerPolicy, missionMemory: true,
    policy: runPolicy({ maxSteps: 8, maxToolCalls: 8, remainingUsd: 0.12 }),
    model: {
      complete: async () => {
        modelCalls++;
        const telemetry = { costUsd: 0.06, costSource: 'provider', inputTokens: 800, outputTokens: 40, effectiveModel: 'fixture' };
        if (modelCalls === 1) {
          return { kind: 'tool_calls', calls: [{ id: 'p1', name: 'update_plan', arguments: { plan: [
            { title: 'Save patch', status: 'in_progress' },
            { title: 'Independent verification', status: 'pending' }
          ] } }], telemetry };
        }
        return { kind: 'final', text: 'Patch saved.', telemetry };
      }
    }
  });
  assert.equal(result.status, 'blocked');
  assert.equal(result.reason, 'OPEN_PLAN_BUDGET_RESERVED');
  assert.match(result.answer, /Independent verification: not_run/);
  assert.equal(modelCalls, 2);
});

test('ordinary chat refuses a finished Laboratory result that is not independently verified', async () => {
  const binding = LABORATORY_MISSION_TOOL_BINDINGS.find(item => item.toolName === 'mission_laboratory_verify')
    ?? LABORATORY_MISSION_TOOL_BINDINGS[0];
  const args = { candidateId: 'candidate-1' };
  const resultDigest = 'f'.repeat(64);
  const task = {
    id: 'verify-candidate',
    capability: { id: binding.capabilityId, version: binding.capabilityVersion },
    context: { toolArguments: args }
  };
  const compiledPlan = { planDigest: '1'.repeat(64), tasks: [task] };
  const dispatch = createChatLaboratoryDispatch({
    coordinator: {
      getMission: async () => ({ state: 'executing', planDigest: compiledPlan.planDigest, compiledPlan }),
      appendMissionEvent: async () => { throw new Error('must not mutate the committed plan'); }
    },
    runtime: {
      runMissionTaskGraph: async () => ({
        status: 'needs_verification',
        taskStates: {
          [task.id]: {
            status: 'completed', claimId: 'claim-1', resultDigest,
            result: { status: 'inspected', patchSha256: PATCH },
            verification: { status: 'not_run', resultDigest }
          }
        }
      })
    },
    registry: { get: name => name === binding.toolName ? { name, risk: 'write' } : null },
    bindings: [], authorizeTask: allow, verifyTask: async () => ({ status: 'not_run' }),
    projectId: 'project', missionId: 'mission', runId: 'run', ownerId: 'owner'
  });
  const result = await dispatch({ toolName: binding.toolName, args });
  assert.equal(result.status, 'blocked');
  assert.equal(result.reason, 'LABORATORY_VERIFICATION_PENDING');
  assert.equal(result.resultDigest, undefined);
});

test('find -delete in the checkout is a mutation and closing retest targets the outstanding check', () => {
  assert.equal(projectMutation({
    kind: 'tool', name: 'terminal_exec', status: 'ok',
    input: { command: 'find src -name obsolete.mjs -delete', cwd: '/opt/nyaninja-source' },
    output: { session: { cwd: '/opt/nyaninja-source' }, exitCode: 0 }
  }), true);
  const rows = [
    sourceCheck(1, 'd'.repeat(64)),
    { kind: 'tool', name: 'product_source_save_patch', status: 'ok',
      output: { status: 'saved', sha256: PATCH, path: 'self-repair/source.patch' } },
    { kind: 'tool', name: 'terminal_exec', status: 'ok',
      input: { command: 'npm run lint', cwd: '/opt/nyaninja-source' },
      output: {
        workspaceRevision: 3, exitCode: 0, success: true,
        session: { cwd: '/opt/nyaninja-source' },
        workspaceSync: { revision: 3, complete: true, exportComplete: true, rejected: [], saved: [], deleted: [] },
        checkInputsDigest: 'c'.repeat(64), patchSha256: PATCH, commitSha: COMMIT
      } }
  ];
  assert.deepEqual(needsClosingEngineeringRetest(rows), {
    name: 'terminal_exec',
    arguments: { command: 'node --test test/sum.test.mjs', cwd: '/opt/nyaninja-source' }
  });
});
