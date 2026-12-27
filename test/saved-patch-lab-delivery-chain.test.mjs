import test from 'node:test';
import assert from 'node:assert/strict';
import { authorizeWrite, WRITE_POLICY_SCHEMA } from '../src/policy/write-scope.mjs';
import { composeMissionOutcomeVerification } from '../src/core/mission-outcome-verification.mjs';
import { classifyCausalOutcome } from '../src/core/causal-outcome.mjs';
import { createLaboratoryMissionTools } from '../src/runner/mission-laboratory-bindings.mjs';
import { createChatLaboratoryDispatch } from '../src/runner/chat-laboratory-dispatch.mjs';
import { LABORATORY_MISSION_TOOL_BINDINGS } from '../src/runner/mission-laboratory-bindings.mjs';
import { ToolRegistry } from '../src/core/tool-registry.mjs';
import { assertPatchWriteScope } from '../src/core/laboratory-revision-verification.mjs';

const COMMIT = '7e54a7ae' + 'a'.repeat(32);
const PATCH = 'b'.repeat(64);
const PROJECT = '0b7f3bf9002e6d1538de7d3bd9b13fe1';
const MISSION = '6f21651f-981c-4861-aa54-518a7455b9af';
const POLICY = { schema: WRITE_POLICY_SCHEMA, allowedWritePaths: ['src/core', 'test'] };

test('repository write policy still protects ordinary test files', () => {
  const decision = authorizeWrite('test/unified-execution-identity.test.mjs', POLICY);
  assert.equal(decision.allowed, false);
  assert.equal(decision.reason, 'PROTECTED_PATH');
});

test('Mission-bound Laboratory checkout may edit ordinary source and the task test file', async () => {
  const applied = [];
  const tools = createLaboratoryMissionTools({
    executionAgent: {
      async applyProductSourceEdits({ edits }) {
        applied.push(...edits.map(edit => edit.path));
        return {
          status: 'applied',
          files: edits.map(edit => ({ path: edit.path, oldSha256: edit.expectedSha256, newSha256: 'e'.repeat(64) }))
        };
      },
      async inspectProductSource() {
        return { status: 'ok', commitSha: COMMIT, untrackedPaths: [], changedPaths: applied, patchSha256: PATCH };
      },
      async readProductSourceFile({ path }) {
        return { status: 'ok', path, sha256: 'e'.repeat(64), content: 'patched' };
      },
      async observeComputer() { return { executionIdentity: null }; }
    },
    projectCoordinator: { async getWorkspaceExecutionSnapshot() { return { files: [] }; } }
  });
  const construct = tools.find(tool => tool.name === 'mission_laboratory_construct');
  const result = await construct.execute({
    commitSha: COMMIT,
    allowedWritePaths: ['src/core/computer-working-set.mjs', 'test/unified-execution-identity.test.mjs'],
    edits: [
      {
        path: 'src/core/computer-working-set.mjs',
        expectedSha256: 'd'.repeat(64),
        oldString: 'laboratory_verify',
        newString: 'product_source_checkout'
      },
      {
        path: 'test/unified-execution-identity.test.mjs',
        expectedSha256: 'd'.repeat(64),
        oldString: 'false',
        newString: 'true'
      }
    ]
  });
  assert.equal(result.status, 'applied');
  assert.deepEqual(applied, ['src/core/computer-working-set.mjs', 'test/unified-execution-identity.test.mjs']);
});

test('Mission-bound Laboratory checkout still denies deploy, secrets, workflows and running-core files', async () => {
  const tools = createLaboratoryMissionTools({
    executionAgent: {
      async applyProductSourceEdits() { throw new Error('MUST_NOT_MUTATE'); },
      async inspectProductSource() { return { status: 'ok', commitSha: COMMIT }; },
      async observeComputer() { return { executionIdentity: null }; }
    },
    projectCoordinator: { async getWorkspaceExecutionSnapshot() { return { files: [] }; } }
  });
  const construct = tools.find(tool => tool.name === 'mission_laboratory_construct');
  for (const path of [
    '.github/workflows/ci.yml',
    'wrangler.jsonc',
    '.env',
    'SECURITY.md',
    'src/core/agent-loop.mjs',
    'src/runner/worker-api.mjs',
    'src/policy/write-scope.mjs'
  ]) {
    await assert.rejects(() => construct.execute({
      commitSha: COMMIT,
      allowedWritePaths: [path],
      edits: [{ path, expectedSha256: 'd'.repeat(64), oldString: 'a', newString: 'b' }]
    }), /PROTECTED_PATH/, path);
  }
});

test('revision verification write scope accepts a product test file on the isolated checkout', () => {
  assert.equal(assertPatchWriteScope(
    ['src/core/computer-working-set.mjs', 'test/unified-execution-identity.test.mjs'],
    ['src/core/computer-working-set.mjs', 'test/unified-execution-identity.test.mjs']
  ), true);
});

test('PROTECTED_PATH is a pre-side-effect rejection, not an unknown write', () => {
  const causal = classifyCausalOutcome({
    code: 'PROTECTED_PATH',
    toolRisk: 'write',
    outcomeStatus: 'blocked',
    sideEffect: 'none'
  });
  assert.ok(['blocked_before_side_effect', 'rejected'].includes(causal.state), causal.state);
  assert.equal(causal.reconcileRequired, false);
  assert.equal(causal.locksWrites, false);
});

test('6f21651f replay shape does not treat an early plan task as independent verification', () => {
  const outcome = composeMissionOutcomeVerification({
    executionStatus: 'completed_with_caveat',
    receipts: [
      { id: 'r62', kind: 'mission', name: 'mission.task_completed', status: 'completed',
        input: { taskId: 'laboratory-checkout-1' },
        output: { verification: 'passed', resultDigest: 'c'.repeat(64) } },
      { id: 'r70', kind: 'mission', name: 'mission.task_completed', status: 'completed',
        input: { taskId: 'laboratory-inspect-1' },
        output: { verification: 'passed', resultDigest: 'd'.repeat(64) } },
      { id: 'r96', kind: 'tool', name: 'product_source_save_patch', status: 'ok',
        output: { status: 'saved', sha256: PATCH, commitSha: COMMIT } },
      { id: 'r92', kind: 'tool', name: 'mission_laboratory_construct', status: 'blocked',
        output: { status: 'blocked', reason: 'PROTECTED_PATH' } },
      { id: 'r121', kind: 'tool', name: 'mission_laboratory_construct', status: 'unknown',
        output: { status: 'unknown', reason: 'TASK_EXECUTION_OUTCOME_UNKNOWN' } }
    ]
  });
  assert.equal(outcome.independentVerification, 'not_run');
  assert.notEqual(outcome.independentReceiptId, 'r62');
  assert.equal(outcome.compositeDelivery, false);
  assert.equal(outcome.resultDigest, null);
  assert.equal(outcome.deliveredResultDigest, null);
  assert.equal(outcome.verifierResultDigest, null);
});

test('a checkout task receipt that happens to carry the saved patch digest is not independent verification', () => {
  const outcome = composeMissionOutcomeVerification({
    executionStatus: 'completed_with_caveat',
    receipts: [
      { id: 'r96', kind: 'tool', name: 'product_source_save_patch', status: 'ok',
        output: { status: 'saved', sha256: PATCH, commitSha: COMMIT } },
      { id: 'r62', kind: 'mission', name: 'mission.task_completed', status: 'completed',
        input: { taskId: 'laboratory-checkout-1' },
        output: { verification: 'passed', resultDigest: 'c'.repeat(64), sha256: PATCH } }
    ]
  });
  assert.equal(outcome.independentVerification, 'not_run');
  assert.notEqual(outcome.independentReceiptId, 'r62');
});

test('independentVerification passes only with a verifier receipt bound to the saved patch digest', () => {
  const outcome = composeMissionOutcomeVerification({
    executionStatus: 'completed',
    receipts: [
      { id: 'r96', kind: 'tool', name: 'product_source_save_patch', status: 'ok',
        output: { status: 'saved', sha256: PATCH, commitSha: COMMIT } },
      { id: 'r120', kind: 'tool', name: 'mission_laboratory_verify', status: 'ok',
        output: { verification: 'passed', patchSha256: PATCH, resultDigest: 'd'.repeat(64) } }
    ]
  });
  assert.equal(outcome.independentVerification, 'passed');
  assert.equal(outcome.independentReceiptId, 'r120');
  assert.equal(outcome.verifierResultDigest, PATCH);
});

test('Laboratory construct reconcile inspects checkout state without a model turn', async () => {
  const files = new Map([['src/core/computer-working-set.mjs', { content: 'patched product_source_checkout\n', sha256: 'e'.repeat(64) }]]);
  const tools = createLaboratoryMissionTools({
    executionAgent: {
      async inspectProductSource() {
        return { status: 'ok', commitSha: COMMIT, patchSha256: PATCH, changedPaths: ['src/core/computer-working-set.mjs'] };
      },
      async readProductSourceFile({ path }) {
        const file = files.get(path);
        return file ? { status: 'ok', path, ...file } : { status: 'failed' };
      },
      async observeComputer() { return { executionIdentity: null }; }
    },
    projectCoordinator: { async getWorkspaceExecutionSnapshot() { return { files: [] }; } }
  });
  const construct = tools.find(tool => tool.name === 'mission_laboratory_construct');
  const applied = await construct.reconcile({
    commitSha: COMMIT,
    edits: [{ path: 'src/core/computer-working-set.mjs', oldString: 'missing', newString: 'product_source_checkout' }]
  });
  assert.equal(applied.status, 'completed');
  files.set('src/core/computer-working-set.mjs', { content: 'still missing\n', sha256: 'f'.repeat(64) });
  const absent = await construct.reconcile({
    commitSha: COMMIT,
    edits: [{ path: 'src/core/computer-working-set.mjs', oldString: 'missing', newString: 'product_source_checkout' }]
  });
  assert.equal(absent.status, 'not_applied');
});

test('Laboratory construct of a protected path is blocked before any checkout mutation', async () => {
  let applied = 0;
  const tools = createLaboratoryMissionTools({
    executionAgent: {
      async applyProductSourceEdits() { applied += 1; return { status: 'applied', files: [] }; },
      async inspectProductSource() { return { status: 'ok', commitSha: COMMIT, untrackedPaths: [] }; },
      async observeComputer() { return { executionIdentity: null }; }
    },
    projectCoordinator: { async getWorkspaceExecutionSnapshot() { return { files: [] }; } }
  });
  const construct = tools.find(tool => tool.name === 'mission_laboratory_construct');
  await assert.rejects(() => construct.execute({
    commitSha: COMMIT,
    allowedWritePaths: ['wrangler.jsonc'],
    edits: [{
      path: 'wrangler.jsonc',
      expectedSha256: 'd'.repeat(64),
      oldString: 'name',
      newString: 'other'
    }]
  }), /PROTECTED_PATH/);
  assert.equal(applied, 0);
});

test('Laboratory dispatch records a construct policy rejection as blocked, not unknown', async () => {
  const registry = new ToolRegistry().register({
    name: 'mission_laboratory_construct', description: 'construct', risk: 'write', version: '1.0.0',
    capabilities: ['process.execute', 'workspace.read'], effects: ['process'],
    inputSchema: {
      type: 'object',
      properties: {
        commitSha: { type: 'string' },
        allowedWritePaths: { type: 'array' },
        edits: { type: 'array' }
      },
      required: ['commitSha', 'allowedWritePaths', 'edits'],
      additionalProperties: false
    },
    execute: async () => ({ status: 'applied' })
  });
  let mission = { state: 'understanding', compiledPlan: null, planDigest: null };
  const dispatch = createChatLaboratoryDispatch({
    coordinator: {
      async getMission() { return mission; },
      async getMissionTaskStates() { return {}; },
      async appendMissionEvent({ type, payload }) {
        if (payload?.plan) {
          mission = {
            ...mission,
            state: type === 'mission.plan_committed' ? 'planned' : mission.state,
            compiledPlan: { ...payload.plan, planDigest: 'e'.repeat(64), tasks: payload.plan.tasks },
            planDigest: 'e'.repeat(64)
          };
        }
        if (type === 'mission.execution_started') mission = { ...mission, state: 'executing' };
        return { mission };
      }
    },
    runtime: {
      async runMissionTaskGraph() {
        return {
          status: 'blocked',
          taskStates: {
            'laboratory-construct-1': {
              status: 'blocked',
              reason: 'PROTECTED_PATH',
              observedError: 'PROTECTED_PATH'
            }
          }
        };
      }
    },
    registry,
    bindings: LABORATORY_MISSION_TOOL_BINDINGS,
    authorizeTask: async () => ({ allowed: true }),
    verifyTask: async ({ resultDigest }) => ({ status: 'passed', resultDigest }),
    projectId: PROJECT,
    missionId: MISSION,
    runId: 'run-6f21651f',
    ownerId: PROJECT
  });
  const result = await dispatch({
    toolName: 'mission_laboratory_construct',
    args: {
      commitSha: COMMIT,
      allowedWritePaths: ['test/unified-execution-identity.test.mjs'],
      edits: [{
        path: 'test/unified-execution-identity.test.mjs',
        expectedSha256: 'd'.repeat(64),
        oldString: 'false',
        newString: 'true'
      }]
    }
  });
  assert.equal(result.status, 'blocked');
  assert.equal(result.reason, 'PROTECTED_PATH');
  assert.notEqual(result.status, 'unknown');
});
