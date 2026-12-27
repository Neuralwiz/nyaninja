import test from 'node:test';
import assert from 'node:assert/strict';
import { compileMissionPlan } from '../src/core/mission-task-graph.mjs';
import { createMissionTaskDispatcher } from '../src/core/mission-task-dispatcher.mjs';
import { createMemoryMissionTaskStore } from '../src/core/mission-task-scheduler.mjs';
import { ToolRegistry } from '../src/core/tool-registry.mjs';
import { composeMissionOutcomeVerification } from '../src/core/mission-outcome-verification.mjs';
import { runAgent, runPolicy } from '../src/core/agent-loop.mjs';
import {
  createChatLaboratoryDispatch,
  laboratoryIdentityFromReceipts,
  bindLaboratoryToolArguments
} from '../src/runner/chat-laboratory-dispatch.mjs';
import {
  LABORATORY_MISSION_CAPABILITY_PROFILES,
  LABORATORY_MISSION_TOOL_BINDINGS
} from '../src/runner/mission-laboratory-bindings.mjs';
import { finishEngineeringStep } from '../src/runner/engineering-proof-integration.mjs';

const COMMIT = '7e54a7ae' + 'a'.repeat(32);
const PATCH = 'b'.repeat(64);
const PROJECT = '31b026065a17a1e17a14ad8a67001c7a';
const MISSION = 'e4e83f11-88c1-4e30-956b-247caf5b21f8';
const answerPolicy = { validate: async () => ({ ok: true }), strip: async text => text };
const allow = async () => ({ allowed: true });

const verifySchema = {
  type: 'object',
  properties: {
    commitSha: { type: 'string', pattern: '^[a-f0-9]{40}$' },
    allowedWritePaths: { type: 'array', minItems: 1, maxItems: 16, items: { type: 'string' } },
    candidateId: { type: 'string', minLength: 1, maxLength: 64 },
    acceptanceTests: { type: 'array', minItems: 1, maxItems: 100, items: { type: 'string', minLength: 1, maxLength: 240 } },
    verificationScope: { type: 'string', enum: ['focused', 'affected', 'integration', 'full'] }
  },
  required: ['commitSha', 'allowedWritePaths', 'candidateId', 'acceptanceTests', 'verificationScope'],
  additionalProperties: false
};

function laboratoryHarness({ identity = null } = {}) {
  const executed = [];
  const registry = new ToolRegistry()
    .register({
      name: 'mission_laboratory_checkout', description: 'checkout', risk: 'write', version: '1.0.0',
      capabilities: ['process.execute', 'workspace.read'], effects: ['process'],
      inputSchema: {
        type: 'object', properties: { commitSha: { type: 'string', pattern: '^[a-f0-9]{40}$' } },
        required: ['commitSha'], additionalProperties: false
      },
      execute: async (args, context) => {
        executed.push({ name: 'checkout', taskId: context.taskId, claimId: context.claimId });
        return { status: 'checked_out', commitSha: args.commitSha };
      }
    })
    .register({
      name: 'mission_laboratory_verify', description: 'verify', risk: 'write', version: '1.0.0',
      capabilities: ['process.execute', 'workspace.read'], effects: ['process'],
      inputSchema: verifySchema,
      execute: async (args, context) => {
        executed.push({ name: 'verify', args, taskId: context.taskId, claimId: context.claimId });
        return { status: 'inspected', commitSha: args.commitSha, patchSha256: PATCH, candidateId: args.candidateId };
      }
    })
    .register({
      name: 'mission_laboratory_export', description: 'export', risk: 'write', version: '1.0.0',
      capabilities: ['process.execute', 'workspace.read'], effects: ['process'],
      inputSchema: {
        type: 'object', properties: { commitSha: { type: 'string', pattern: '^[a-f0-9]{40}$' } },
        required: ['commitSha'], additionalProperties: false
      },
      execute: async (args, context) => {
        executed.push({ name: 'export', args, taskId: context.taskId, claimId: context.claimId });
        return { status: 'saved', commitSha: args.commitSha, sha256: PATCH, saved: true, patchSha256: PATCH };
      }
    });
  const store = createMemoryMissionTaskStore();
  const dispatcher = createMissionTaskDispatcher({
    registry, bindings: LABORATORY_MISSION_TOOL_BINDINGS,
    authorizeTask: allow, verifyTask: async ({ resultDigest }) => ({ status: 'passed', resultDigest })
  });
  let mission = { state: 'understanding', compiledPlan: null, planDigest: null };
  const coordinator = {
    async getMission() { return mission; },
    async getMissionTaskStates(query) {
      return store.getTaskStates(query);
    },
    async appendMissionEvent({ type, payload }) {
      if (payload?.plan) {
        const compiled = compileMissionPlan({
          plan: payload.plan, capabilityProfiles: LABORATORY_MISSION_CAPABILITY_PROFILES
        });
        mission = {
          ...mission,
          state: type === 'mission.plan_committed' ? 'planned' : mission.state,
          compiledPlan: compiled, planDigest: compiled.planDigest
        };
      }
      if (type === 'mission.execution_started') mission = { ...mission, state: 'executing' };
      return { mission };
    },
    async migrateMissionTaskPlanDigest(input) { return store.migratePlanDigest(input); }
  };
  const dispatch = createChatLaboratoryDispatch({
    coordinator, runtime: { runMissionTaskGraph: input => dispatcher.run({ ...input, store }) },
    registry, bindings: LABORATORY_MISSION_TOOL_BINDINGS,
    authorizeTask: allow, verifyTask: async ({ resultDigest }) => ({ status: 'passed', resultDigest }),
    projectId: PROJECT, missionId: MISSION, runId: 'run-e4e83f11', ownerId: PROJECT,
    getLaboratoryIdentity: () => identity
  });
  return { dispatch, executed, mission: () => mission, store };
}

test('invalid Laboratory verify args are rejected once without poisoning later correct calls', async () => {
  const { dispatch, executed, mission } = laboratoryHarness();
  const checkout = await dispatch({ toolName: 'mission_laboratory_checkout', args: { commitSha: COMMIT } });
  assert.equal(checkout.verification, 'passed');
  assert.equal(typeof checkout.taskId, 'string');
  assert.equal(typeof checkout.claimId, 'string');

  const bad = await dispatch({ toolName: 'mission_laboratory_verify', args: { commitSha: COMMIT } });
  assert.equal(bad.status, 'blocked');
  assert.equal(bad.reason, 'MISSION_TOOL_ARGUMENTS_INVALID');
  assert.deepEqual(bad.argumentNames, ['allowedWritePaths', 'candidateId', 'acceptanceTests', 'verificationScope']);
  assert.equal(bad.taskState, 'uncommitted');
  assert.equal(mission().compiledPlan.tasks.length, 1, 'invalid args must not enter the committed plan');

  const good = await dispatch({
    toolName: 'mission_laboratory_verify',
    args: {
      commitSha: COMMIT,
      allowedWritePaths: ['src/core/computer-working-set.mjs', 'test/unified-execution-identity.test.mjs'],
      candidateId: 'working-set-linux-mutation',
      acceptanceTests: ['test/unified-execution-identity.test.mjs'],
      verificationScope: 'focused'
    }
  });
  assert.equal(good.verification, 'passed');
  assert.equal(good.patchSha256, PATCH);
  assert.equal(typeof good.claimId, 'string');
  assert.deepEqual(executed.map(item => item.name), ['checkout', 'verify']);
});

test('saved-patch identity auto-binds missing Laboratory export commitSha', async () => {
  const identity = { commitSha: COMMIT, patchSha256: PATCH };
  const { dispatch, executed } = laboratoryHarness({ identity });
  await dispatch({ toolName: 'mission_laboratory_checkout', args: { commitSha: COMMIT } });
  const exported = await dispatch({ toolName: 'mission_laboratory_export', args: {} });
  assert.equal(exported.verification, 'passed');
  assert.equal(exported.sha256, PATCH);
  assert.equal(executed.at(-1).name, 'export');
  assert.equal(executed.at(-1).args.commitSha, COMMIT);
});

test('replay independentVerification stays not_run when only an early plan task completed', () => {
  const outcome = composeMissionOutcomeVerification({
    executionStatus: 'completed_with_caveat',
    receipts: [
      { id: 'r70', kind: 'mission', name: 'mission.task_completed', status: 'completed',
        input: { taskId: 'laboratory-checkout-1' },
        output: { verification: 'passed', resultDigest: 'c'.repeat(64) } },
      { id: 'r96', kind: 'tool', name: 'product_source_save_patch', status: 'ok',
        output: { status: 'saved', sha256: PATCH, commitSha: COMMIT, path: 'self-repair/nyaninja-7e54a7aed2c4.patch' } }
    ]
  });
  assert.equal(outcome.independentVerification, 'not_run');
  assert.equal(outcome.independentReceiptId, null);
  assert.notEqual(outcome.independentReceiptId, 'r70');
});

test('replay independentVerification binds only to the delivered patch digest', () => {
  const outcome = composeMissionOutcomeVerification({
    executionStatus: 'completed',
    receipts: [
      { id: 'r70', kind: 'mission', name: 'mission.task_completed', status: 'completed',
        input: { taskId: 'laboratory-checkout-1' },
        output: { verification: 'passed', resultDigest: 'c'.repeat(64) } },
      { id: 'r96', kind: 'tool', name: 'product_source_save_patch', status: 'ok',
        output: { status: 'saved', sha256: PATCH, commitSha: COMMIT } },
      { id: 'r120', kind: 'tool', name: 'mission_laboratory_verify', status: 'ok',
        output: { verification: 'passed', patchSha256: PATCH, resultDigest: 'd'.repeat(64) } }
    ]
  });
  assert.equal(outcome.independentVerification, 'passed');
  assert.equal(outcome.independentReceiptId, 'r120');
});

test('post-patch finish guard schedules patch read then bound Laboratory verify', async () => {
  const rows = [
    { kind: 'tool', name: 'product_source_checkout', status: 'ok', output: { commitSha: COMMIT } },
    { kind: 'tool', name: 'product_source_save_patch', status: 'ok',
      output: { status: 'saved', sha256: PATCH, commitSha: COMMIT, path: 'self-repair/nyaninja-7e54a7aed2c4.patch' } },
    { kind: 'tool', name: 'terminal_exec', status: 'ok',
      input: { command: 'node --test test/unified-execution-identity.test.mjs', cwd: '/opt/nyaninja-source' },
      output: {
        workspaceRevision: 3, exitCode: 0, success: true,
        session: { cwd: '/opt/nyaninja-source' },
        workspaceSync: { revision: 3, complete: true, exportComplete: true, rejected: [], saved: [], deleted: [] },
        checkInputsDigest: 'c'.repeat(64), patchSha256: PATCH, commitSha: COMMIT
      } }
  ];
  const first = await finishEngineeringStep(rows, 3, async () => ({ revision: 3, files: [] }));
  assert.equal(first.retest.name, 'workspace_read_file');
  const withPatch = [...rows, {
    kind: 'tool', name: 'workspace_read_file', status: 'ok',
    input: { path: 'self-repair/nyaninja-7e54a7aed2c4.patch' },
    output: {
      path: 'self-repair/nyaninja-7e54a7aed2c4.patch',
      content: 'diff --git a/src/core/computer-working-set.mjs b/src/core/computer-working-set.mjs\n'
    }
  }];
  const second = await finishEngineeringStep(withPatch, 3, async () => ({ revision: 3, files: [] }));
  assert.equal(second.retest.name, 'mission_laboratory_verify');
  assert.equal(second.retest.arguments.commitSha, COMMIT);
  assert.deepEqual(second.retest.arguments.allowedWritePaths, ['src/core/computer-working-set.mjs']);
  assert.deepEqual(second.retest.arguments.acceptanceTests, ['test/unified-execution-identity.test.mjs']);
});

test('identical invalid Laboratory call is not fed back as new work', async () => {
  let calls = 0;
  const registry = new ToolRegistry().register({
    name: 'mission_laboratory_verify', description: 'verify', risk: 'write',
    inputSchema: verifySchema,
    execute: async () => { calls++; return { status: 'inspected' }; }
  });
  let turn = 0;
  const args = { commitSha: COMMIT };
  const result = await runAgent({
    runId: 'identical-lab-fail',
    goal: 'Verify the saved patch',
    registry, authorizeTool: allow, answerPolicy,
    policy: runPolicy({ maxSteps: 6, maxToolCalls: 6 }),
    model: {
      complete: async () => {
        turn++;
        if (turn <= 2) return { kind: 'tool_calls', calls: [{ id: 'v' + turn, name: 'mission_laboratory_verify', arguments: args }] };
        return { kind: 'final', text: 'Verification arguments were incomplete.' };
      }
    }
  });
  assert.equal(calls, 0);
  const blocked = result.receipts.filter(row => row.name === 'mission_laboratory_verify');
  assert.equal(blocked[0].output.reason, 'TOOL_ARGUMENTS_INVALID');
  assert.equal(blocked[1].output.reason, 'TOOL_IDENTICAL_FAILURE_REPEATED');
});

test('recorded fixture replay finishes saved-patch delivery within 15 model calls', async () => {
  const { dispatch } = laboratoryHarness({
    identity: {
      commitSha: COMMIT, patchSha256: PATCH,
      allowedWritePaths: ['src/core/computer-working-set.mjs'],
      acceptanceTests: ['test/unified-execution-identity.test.mjs'],
      candidateId: 'patch-' + PATCH.slice(0, 16),
      verificationScope: 'focused'
    }
  });
  const registry = new ToolRegistry()
    .register({
      name: 'mission_laboratory_checkout', description: 'checkout', risk: 'write',
      inputSchema: { type: 'object', properties: { commitSha: { type: 'string' } }, required: ['commitSha'], additionalProperties: false },
      execute: async args => dispatch({ toolName: 'mission_laboratory_checkout', args })
    })
    .register({
      name: 'product_source_save_patch', description: 'save', risk: 'write',
      inputSchema: { type: 'object', properties: {}, additionalProperties: false },
      execute: async () => ({ status: 'saved', sha256: PATCH, commitSha: COMMIT, path: 'self-repair/nyaninja-7e54a7aed2c4.patch' })
    })
    .register({
      name: 'mission_laboratory_verify', description: 'verify', risk: 'write',
      inputSchema: verifySchema,
      normalizeArguments: args => bindLaboratoryToolArguments('mission_laboratory_verify', args, {
        commitSha: COMMIT, patchSha256: PATCH,
        allowedWritePaths: ['src/core/computer-working-set.mjs'],
        acceptanceTests: ['test/unified-execution-identity.test.mjs'],
        candidateId: 'patch-' + PATCH.slice(0, 16),
        verificationScope: 'focused'
      }),
      execute: async args => dispatch({ toolName: 'mission_laboratory_verify', args })
    })
    .register({
      name: 'mission_laboratory_export', description: 'export', risk: 'write',
      inputSchema: { type: 'object', properties: { commitSha: { type: 'string' } }, required: ['commitSha'], additionalProperties: false },
      normalizeArguments: args => bindLaboratoryToolArguments('mission_laboratory_export', args, { commitSha: COMMIT }),
      execute: async args => dispatch({ toolName: 'mission_laboratory_export', args })
    });
  let modelCalls = 0;
  const started = Date.now();
  const result = await runAgent({
    runId: 'fixture-e4e83f11',
    goal: 'Fix product_source_checkout missing from LINUX_MUTATION_TOOLS',
    registry, authorizeTool: allow, answerPolicy,
    policy: runPolicy({ maxSteps: 16, maxToolCalls: 16 }),
    model: {
      complete: async () => {
        modelCalls++;
        if (modelCalls === 1) return { kind: 'tool_calls', calls: [{ id: 'c1', name: 'mission_laboratory_checkout', arguments: { commitSha: COMMIT } }] };
        if (modelCalls === 2) return { kind: 'tool_calls', calls: [{ id: 'c2', name: 'product_source_save_patch', arguments: {} }] };
        if (modelCalls === 3) return { kind: 'tool_calls', calls: [{ id: 'c3', name: 'mission_laboratory_verify', arguments: {} }] };
        if (modelCalls === 4) return { kind: 'tool_calls', calls: [{ id: 'c4', name: 'mission_laboratory_export', arguments: {} }] };
        return { kind: 'final', text: 'The saved patch was independently verified and exported.' };
      }
    }
  });
  const elapsed = Date.now() - started;
  assert.equal(result.receipts.some(row => row.name === 'mission_laboratory_verify' && row.output?.verification === 'passed'), true);
  assert.equal(result.receipts.some(row => row.name === 'mission_laboratory_export' && row.output?.verification === 'passed'), true);
  assert.ok(modelCalls <= 15, 'fixture replay used ' + modelCalls + ' model calls');
  assert.ok(elapsed <= 30_000, 'post-patch fixture overhead exceeded 30s: ' + elapsed);
});

test('recorded fixture identity binds checkout commit and saved patch', () => {
  const identity = laboratoryIdentityFromReceipts([
    { kind: 'tool', name: 'mission_laboratory_checkout', status: 'ok', output: { commitSha: COMMIT } },
    { kind: 'tool', name: 'terminal_exec', status: 'ok',
      input: { command: 'node --test test/unified-execution-identity.test.mjs' } },
    { kind: 'tool', name: 'product_source_save_patch', status: 'ok',
      output: { status: 'saved', sha256: PATCH, commitSha: COMMIT, path: 'self-repair/nyaninja-7e54a7aed2c4.patch' } },
    { kind: 'tool', name: 'workspace_read_file', status: 'ok',
      output: { path: 'self-repair/nyaninja-7e54a7aed2c4.patch', content: 'diff --git a/src/core/computer-working-set.mjs b/src/core/computer-working-set.mjs\n' } }
  ], 'fix product_source_checkout');
  const bound = bindLaboratoryToolArguments('mission_laboratory_verify', {}, identity);
  assert.equal(bound.commitSha, COMMIT);
  assert.equal(bound.candidateId, 'patch-' + PATCH.slice(0, 16));
  assert.deepEqual(bound.acceptanceTests, ['test/unified-execution-identity.test.mjs']);
});
