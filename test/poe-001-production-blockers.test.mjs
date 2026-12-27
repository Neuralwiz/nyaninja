import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { compileMissionPlan } from '../src/core/mission-task-graph.mjs';
import {
  createMemoryMissionTaskStore,
  runMissionTaskGraph,
  sanitizeObservedTaskError
} from '../src/core/mission-task-scheduler.mjs';
import { createDurableObjectMissionStore } from '../src/core/durable-object-mission-store.mjs';
import { createNyaNinjaRuntime } from '../src/core/runtime.mjs';
import {
  commitCommanderMissionPlan,
  createRegistryMissionVerifier
} from '../src/core/mission-commander-bridge.mjs';
import { ToolRegistry } from '../src/core/tool-registry.mjs';
import {
  LABORATORY_MISSION_CAPABILITY_PROFILES,
  LABORATORY_MISSION_TOOL_BINDINGS,
  LABORATORY_MISSION_VERIFIER_BINDINGS,
  createLaboratoryMissionTools,
  createLaboratoryMissionVerifierTools
} from '../src/runner/mission-laboratory-bindings.mjs';
import {
  createChatLaboratoryDispatch,
  wrapLaboratoryToolForChat
} from '../src/runner/chat-laboratory-dispatch.mjs';
import { decideCommittedMissionAlarmWake } from '../src/runner/mission-continuation-adapter.mjs';
import { composeExecutionIdentity } from '../src/core/execution-identity.mjs';
import { createChatLiveRunHost, LIVE_RUN_RECORD_KEY } from '../src/core/chat-live-run.mjs';
import { canonicalJson } from '../src/core/journal.mjs';

const PROJECT = 'a'.repeat(32);
const MISSION = 'mission-poe-001';
const COMMIT = 'a'.repeat(40);
const sha256 = value => createHash('sha256').update(value).digest('hex');
const profiles = [{ id: 'code', version: '1', permissions: ['workspace.write'], maxRisk: 'write' }];
const planTask = (id, dependsOn = []) => ({
  id, goal: 'Complete ' + id, capability: { id: 'code', version: '1' },
  risk: 'write', permissions: ['workspace.write'], dependsOn, context: {},
  resultSchema: 'nyaninja/task-result/v1'
});
const compiled = tasks => compileMissionPlan({
  plan: { schema: 'nyaninja/mission-plan/v1', missionId: 'm1', projectId: 'p1', maxParallelism: 1, tasks },
  capabilityProfiles: profiles
});
const allow = async () => ({ allowed: true, approved: true });

function fakeStorage() {
  let rows = new Map();
  return {
    kv: {
      get(key) { const value = rows.get(key); return value === undefined ? undefined : structuredClone(value); },
      put(key, value) { rows.set(key, structuredClone(value)); },
      delete(key) { return rows.delete(key); },
      list({ prefix = '', startAfter = null, reverse = false, limit = null } = {}) {
        let entries = [...rows.entries()]
          .filter(([key]) => key.startsWith(prefix) && (startAfter === null || key > startAfter))
          .sort(([a], [b]) => a.localeCompare(b));
        if (reverse) entries.reverse();
        if (Number.isSafeInteger(limit)) entries = entries.slice(0, limit);
        return entries.map(([key, value]) => [key, structuredClone(value)])[Symbol.iterator]();
      }
    },
    transactionSync(callback) {
      const before = new Map([...rows.entries()].map(([key, value]) => [key, structuredClone(value)]));
      try { return callback(); } catch (error) { rows = before; throw error; }
    }
  };
}

test('unknown task outcomes stay fail-closed and surface a sanitized observedError', async () => {
  assert.equal(sanitizeObservedTaskError(new Error('PRODUCT_SOURCE_CHECKOUT_DIRTY')), 'PRODUCT_SOURCE_CHECKOUT_DIRTY');
  const hashed = sanitizeObservedTaskError(new Error('secret path /opt/nyaninja-source exploded'));
  assert.match(hashed, /^NON_CODE_ERROR:[a-f0-9]{12}$/);
  assert.doesNotMatch(hashed, /secret|nyaninja-source|exploded/);

  const events = [];
  const store = createMemoryMissionTaskStore();
  const result = await runMissionTaskGraph({
    compiledPlan: compiled([planTask('inspect')]),
    store,
    authorizeTask: allow,
    onEvent: event => events.push(event),
    executeTask: async () => { throw new Error('secret path /opt/nyaninja-source exploded'); },
    verifyTask: async ({ resultDigest }) => ({ status: 'passed', resultDigest })
  });
  assert.equal(result.status, 'unknown');
  assert.equal(result.taskStates.inspect.status, 'unknown');
  assert.equal(result.taskStates.inspect.reason, 'TASK_EXECUTION_OUTCOME_UNKNOWN');
  assert.equal(result.taskStates.inspect.observedError, hashed);
  const unknown = events.find(event => event.type === 'mission.task_unknown');
  assert.equal(unknown.reason, 'TASK_EXECUTION_OUTCOME_UNKNOWN');
  assert.equal(unknown.observedError, hashed);

  let retries = 0;
  const second = await runMissionTaskGraph({
    compiledPlan: compiled([planTask('inspect')]),
    store,
    authorizeTask: allow,
    executeTask: async () => { retries += 1; return { ok: true }; },
    verifyTask: async ({ resultDigest }) => ({ status: 'passed', resultDigest })
  });
  assert.equal(retries, 0, 'unknown tasks are never auto-retried');
  assert.equal(second.taskStates.inspect.status, 'unknown');
});

test('deterministic dirty checkout is a pre-execution failure, not an unknown outcome', async () => {
  const events = [];
  const result = await runMissionTaskGraph({
    compiledPlan: compiled([planTask('checkout')]),
    store: createMemoryMissionTaskStore(),
    authorizeTask: allow,
    onEvent: event => events.push(event),
    executeTask: async () => { throw new Error('PRODUCT_SOURCE_CHECKOUT_DIRTY'); },
    verifyTask: async ({ resultDigest }) => ({ status: 'passed', resultDigest })
  });
  assert.equal(result.taskStates.checkout.status, 'failed');
  assert.equal(result.taskStates.checkout.reason, 'PRODUCT_SOURCE_CHECKOUT_DIRTY');
  assert.equal(events.some(event => event.type === 'mission.task_unknown'), false);
  assert.equal(events.some(event => event.type === 'mission.task_blocked' && event.reason === 'PRODUCT_SOURCE_CHECKOUT_DIRTY'), true);
});

function laboratoryFixture({ dirtyFiles = 0 } = {}) {
  const files = new Map([
    ['src/core/example.mjs', { content: 'export const value = 1;\n', sha256: sha256('export const value = 1;\n') }]
  ]);
  const state = {
    commitSha: COMMIT, dirtyFiles, changedPaths: dirtyFiles ? ['src/core/example.mjs'] : [],
    patchSha256: sha256(''), fileCount: 12, acceptanceTestDigest: 'b'.repeat(64),
    remote: 'https://github.com/Neuralwiz/nyaninja.git'
  };
  let checkoutCommands = 0;
  return {
    state,
    get checkoutCommands() { return checkoutCommands; },
    executionAgent: {
      async executeTerminal({ command }) {
        if (command.includes('git clone') || command.includes('ISOLATED_NEW_CHECKOUT') || command.includes('fetch --depth 50') || command.includes('status --porcelain')) {
          checkoutCommands += 1;
          return {
            success: true,
            stdout: `receipt=${JSON.stringify({ status: 'checked_out', preflight: state.dirtyFiles ? 'RESUMABLE' : 'READY', commit: COMMIT, commitSha: COMMIT, shallow: true, dirty: state.dirtyFiles, dirtyFiles: state.dirtyFiles, reused: true, root: '/opt/nyaninja-source' })}\nreused=true\ncommit=${COMMIT}\nshallow=true\ndirty=${state.dirtyFiles}\nroot=/opt/nyaninja-source\n`
          };
        }
        return { success: true, stdout: '' };
      },
      async observeComputer() {
        const identity = composeExecutionIdentity({
          workerRevision: 'b'.repeat(40),
          containerStartedWorkerRevision: 'b'.repeat(40),
          containerInstanceId: 'c'.repeat(64),
          toolchainIdentity: 'd'.repeat(64),
          previewScriptSha256: 'e'.repeat(64),
          blenderAvailable: true
        });
        return { digest: identity.digest, executionIdentity: identity };
      },
      async inspectProductSource() {
        return { status: 'ok', ...state, untrackedPaths: [], independent: true };
      },
      async readProductSourceFile({ path, offset = 0, maxChars = 12000 }) {
        const file = files.get(path);
        if (!file) return { status: 'failed', reason: 'PRODUCT_SOURCE_FILE_MISSING' };
        return { status: 'ok', path, sha256: file.sha256, content: file.content.slice(offset, offset + maxChars), offset, size: file.content.length };
      }
    },
    projectCoordinator: {
      async getWorkspaceExecutionSnapshot() { return { files: [] }; }
    }
  };
}

async function seedMission(store, missionId = MISSION) {
  await store.append({
    projectId: PROJECT, missionId, type: 'mission.accepted',
    actor: { kind: 'operator', id: 'studio-chat' }, correlationId: missionId,
    idempotencyKey: 'accepted-' + missionId, payload: { goal: 'Inspect NyaNinja in Laboratory' }
  });
  await store.append({
    projectId: PROJECT, missionId, type: 'mission.understanding_started',
    actor: { kind: 'operator', id: 'studio-chat' }, correlationId: missionId,
    idempotencyKey: 'understanding-' + missionId, payload: { workUnderstanding: { goal: 'Inspect NyaNinja in Laboratory' } }
  });
}

test('laboratory checkout reuses a dirty same-commit tree without clobbering it', async () => {
  const fixture = laboratoryFixture({ dirtyFiles: 2 });
  const fence = { projectId: PROJECT, missionId: MISSION, runId: 'run-1', attemptId: 'attempt-1', generation: 1 };
  const tool = createLaboratoryMissionTools({
    executionAgent: fixture.executionAgent,
    projectCoordinator: fixture.projectCoordinator,
    getMissionFence: () => fence
  }).find(item => item.name === 'mission_laboratory_checkout');
  await assert.rejects(() => tool.execute({ commitSha: COMMIT }), /LABORATORY_COMMITTED_TASK_IDENTITY_REQUIRED/);
  const result = await tool.execute({ commitSha: COMMIT }, { missionId: MISSION, taskId: 'checkout-1', claimId: 'claim-1234567890123456' });
  assert.equal(result.status, 'checked_out');
  assert.equal(result.reused, true);
  assert.equal(result.dirtyFiles, 2);
  assert.equal(result.commitSha, COMMIT);
  assert.equal(fixture.checkoutCommands, 1);

  const verifier = createLaboratoryMissionVerifierTools({
    executionAgent: fixture.executionAgent,
    projectCoordinator: fixture.projectCoordinator
  }).find(item => item.name === 'mission_verify_laboratory_checkout');
  const verdict = await verifier.execute({
    task: { id: 'checkout-1', context: { toolArguments: { commitSha: COMMIT } } },
    result,
    resultDigest: sha256(canonicalJson(result)),
    missionId: MISSION,
    projectId: PROJECT,
    planDigest: 'd'.repeat(64)
  }, { taskId: 'checkout-1', claimId: 'claim-1234567890123456' });
  assert.equal(verdict.status, 'passed');
});

test('laboratory dispatch reports the earlier unknown task instead of an opaque checkout failure', async () => {
  const fixture = laboratoryFixture();
  const missionStore = createDurableObjectMissionStore({
    storage: fakeStorage(),
    capabilityProfiles: LABORATORY_MISSION_CAPABILITY_PROFILES
  });
  await seedMission(missionStore);
  const taskStore = createMemoryMissionTaskStore();
  const registry = new ToolRegistry();
  let dispatch = null;
  const fence = { projectId: PROJECT, missionId: MISSION, runId: 'run-1', attemptId: 'attempt-1', generation: 1 };
  for (const tool of createLaboratoryMissionTools({
    executionAgent: fixture.executionAgent,
    projectCoordinator: fixture.projectCoordinator,
    getMissionFence: () => fence
  })) registry.register(wrapLaboratoryToolForChat(tool, () => dispatch));
  for (const tool of createLaboratoryMissionVerifierTools({
    executionAgent: fixture.executionAgent,
    projectCoordinator: fixture.projectCoordinator
  })) registry.register(tool);

  const coordinator = {
    getMission: input => missionStore.getMission(input),
    appendMissionEvent: command => missionStore.append(command),
    migrateMissionTaskPlanDigest: input => taskStore.migratePlanDigest(input)
  };
  const runtime = createNyaNinjaRuntime({
    runId: 'run-1', projectId: PROJECT, missionId: MISSION, missionTaskStore: taskStore
  });
  const verifier = createRegistryMissionVerifier({
    registry,
    executionBindings: LABORATORY_MISSION_TOOL_BINDINGS,
    verifierBindings: LABORATORY_MISSION_VERIFIER_BINDINGS
  });
  dispatch = createChatLaboratoryDispatch({
    coordinator, runtime, registry,
    bindings: LABORATORY_MISSION_TOOL_BINDINGS,
    authorizeTask: async () => ({ allowed: true, approved: true }),
    verifyTask: verifier,
    projectId: PROJECT, missionId: MISSION, runId: 'run-1', ownerId: PROJECT,
    getMissionFence: () => fence
  });

  const checkout = await registry.get('mission_laboratory_checkout').execute({ commitSha: COMMIT });
  assert.equal(checkout.status, 'checked_out');

  fixture.executionAgent.readProductSourceFile = async () => {
    throw new Error('inspect exploded with owner secret');
  };
  const failed = await registry.get('mission_laboratory_inspect').execute({
    path: 'src/core/example.mjs', commitSha: COMMIT
  });
  assert.equal(failed.status, 'unknown');
  assert.equal(failed.reason, 'TASK_EXECUTION_OUTCOME_UNKNOWN');
  assert.match(failed.taskId, /^laboratory-inspect-/);
  assert.match(failed.observedError, /^NON_CODE_ERROR:[a-f0-9]{12}$/);
  assert.equal(failed.tasks.some(item => item.taskId === failed.taskId && item.status === 'unknown'), true);
  assert.doesNotMatch(JSON.stringify(failed), /owner secret/);
});

test('mission_commit_plan returns already-committed guidance instead of looping on idempotency conflict', async () => {
  const store = createDurableObjectMissionStore({
    storage: fakeStorage(),
    capabilityProfiles: [{ id: 'workspace.read', version: '1.0.0', permissions: ['workspace.read'], maxRisk: 'read' }]
  });
  await seedMission(store);
  const plan = {
    schema: 'nyaninja/mission-plan/v1',
    projectId: PROJECT,
    missionId: MISSION,
    maxParallelism: 1,
    tasks: [{
      id: 'inspect-a',
      goal: 'Read a workspace file.',
      capability: { id: 'workspace.read', version: '1.0.0' },
      risk: 'read',
      permissions: ['workspace.read'],
      dependsOn: [],
      context: { toolArguments: { path: 'src/a.mjs' } },
      resultSchema: 'nyaninja/mission-task-result/v1'
    }]
  };
  const coordinator = {
    getMission: input => store.getMission(input),
    appendMissionEvent: command => store.append(command)
  };
  const first = await commitCommanderMissionPlan({
    coordinator, projectId: PROJECT, missionId: MISSION, plan, runId: 'run-commit-1'
  });
  assert.equal(first.created, true);
  const retry = await commitCommanderMissionPlan({
    coordinator, projectId: PROJECT, missionId: MISSION,
    plan: { ...plan, tasks: [{ ...plan.tasks[0], goal: 'A different retry goal.' }] },
    runId: 'run-commit-1'
  });
  assert.equal(retry.status, 'already_committed');
  assert.equal(retry.reason, 'MISSION_PLAN_ALREADY_COMMITTED');
  assert.equal(retry.planDigest, first.planDigest);
  assert.deepEqual(retry.next.includes('mission_execute_committed'), true);
  await assert.rejects(() => store.append({
    projectId: PROJECT, missionId: MISSION, type: 'mission.plan_committed',
    actor: { kind: 'operator', id: 'studio-chat' },
    correlationId: MISSION, causationId: 'run-commit-1',
    idempotencyKey: 'chat-plan:run-commit-1',
    payload: { plan: { ...plan, maxParallelism: 2 } }
  }), /MISSION_IDEMPOTENCY_CONFLICT/);
});

test('committed-mission alarm wake stays fail-closed for unknown tasks, zero budget, and settled work', async () => {
  const mission = {
    state: 'executing',
    planDigest: 'e'.repeat(64),
    compiledPlan: {
      planDigest: 'e'.repeat(64),
      tasks: [{ id: 'inspect-a' }, { id: 'inspect-b' }]
    }
  };
  const coordinator = ({ states, remainingMicroUsd }) => ({
    async getMission() { return mission; },
    async getMissionTaskStates() { return states; },
    async getMissionModelCostBudget() { return { remainingMicroUsd }; }
  });

  const unknown = await decideCommittedMissionAlarmWake({
    coordinator: coordinator({
      states: { 'inspect-a': { status: 'completed', verification: { status: 'passed' } }, 'inspect-b': { status: 'unknown' } },
      remainingMicroUsd: 1000
    }),
    projectId: PROJECT, missionId: MISSION
  });
  assert.equal(unknown.armed, false);
  assert.equal(unknown.reason, 'MISSION_TASK_OUTCOME_UNKNOWN');

  const budget = await decideCommittedMissionAlarmWake({
    coordinator: coordinator({
      states: { 'inspect-a': { status: 'completed', verification: { status: 'passed' } } },
      remainingMicroUsd: 0
    }),
    projectId: PROJECT, missionId: MISSION
  });
  assert.equal(budget.armed, false);
  assert.equal(budget.reason, 'MISSION_CONTINUATION_BUDGET_EXHAUSTED');

  const settled = await decideCommittedMissionAlarmWake({
    coordinator: coordinator({
      states: {
        'inspect-a': { status: 'completed', verification: { status: 'passed' } },
        'inspect-b': { status: 'completed', verification: { status: 'passed' } }
      },
      remainingMicroUsd: 1000
    }),
    projectId: PROJECT, missionId: MISSION
  });
  assert.equal(settled.armed, false);
  assert.equal(settled.reason, 'MISSION_TASKS_ALREADY_SETTLED');

  const armed = await decideCommittedMissionAlarmWake({
    coordinator: coordinator({
      states: { 'inspect-a': { status: 'completed', verification: { status: 'passed' } } },
      remainingMicroUsd: 1000
    }),
    projectId: PROJECT, missionId: MISSION
  });
  assert.equal(armed.armed, true);
  assert.equal(armed.reason, 'COMMITTED_MISSION_ALARM_WAKE_ARMED');
});

test('a live-run alarm attempts at most one continuation wake per interruption', async () => {
  const wakes = [];
  const storage = {
    map: new Map(),
    async get(key) { return this.map.has(key) ? structuredClone(this.map.get(key)) : undefined; },
    async put(key, value) { this.map.set(key, structuredClone(value)); },
    async delete(key) { return this.map.delete(key); }
  };
  let controller;
  const host = createChatLiveRunHost({
    storage,
    runChat: async () => new Response(new ReadableStream({ start(c) { controller = c; } }), {
      status: 200, headers: { 'content-type': 'text/event-stream; charset=utf-8' }
    }),
    setAlarm: () => {},
    waitUntil: () => {},
    continueAuthorized: async input => { wakes.push(input); },
    now: () => 1_000,
    randomId: (() => { let i = 0; return () => 'epoch-' + (++i); })()
  });
  await (await host.start({
    url: 'https://nyaninja.test/api/chat',
    headers: { 'cf-connecting-ip': '1.2.3.4', 'x-nyaninja-project-key': 'k'.repeat(64) },
    body: { message: 'Continue committed work', projectId: PROJECT, missionId: MISSION, clientMessageId: 'client-message-0001', images: [] }
  })).body.cancel();
  controller.close();
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal((await storage.get(LIVE_RUN_RECORD_KEY)).status, 'paused');
  await host.alarm();
  await host.alarm();
  assert.equal(wakes.length, 1);
});
