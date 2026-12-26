import test from 'node:test';
import assert from 'node:assert/strict';
import { handleRepairControlRequest } from '../src/runner/worker-api.mjs';
import './support/cloudflare-stubs.mjs';
import { projectStorage } from './support/project-storage.mjs';

const { RepairCoordinator } = await import('../src/runner/repair-coordinator.mjs');
const { NyaNinjaChatRunHost } = await import('../src/runner/chat-run-host.mjs');

const projectAccessKey = 'b'.repeat(64);
const projectId = 'c'.repeat(32);
const operatorToken = 'operator-secret-' + 'o'.repeat(40);
const signingKey = Buffer.alloc(32, 7).toString('base64');
let chatIpSeq = 80;

function sse(output) {
  return new Response('data: ' + JSON.stringify({
    type: 'response.completed',
    response: { model: 'grok-4.7', output }
  }) + '\n\n', { headers: { 'content-type': 'text/event-stream' } });
}

function answer(text) {
  return sse([{ type: 'message', content: [{ type: 'output_text', text }] }]);
}

function call(name, args, id = 'call-1') {
  return sse([{ type: 'function_call', name, arguments: JSON.stringify(args), call_id: id }]);
}

function parseStream(stream) {
  const events = [...stream.matchAll(/^event: (.+)\ndata: (.+)$/gm)].map(([, event, data]) => ({
    event, data: JSON.parse(data)
  }));
  let json = null;
  if (!events.length) {
    try { json = JSON.parse(stream); } catch { json = null; }
  }
  return {
    done: events.find(item => item.event === 'done')?.data ?? null,
    error: events.find(item => item.event === 'error')?.data ?? json,
    events
  };
}

function hostStorage() {
  const storage = projectStorage();
  const alarms = [];
  storage.setAlarm = async at => { alarms.push(at); };
  storage.getAlarm = async () => alarms.at(-1) ?? null;
  storage.deleteAlarm = async () => { alarms.length = 0; };
  storage.alarms = alarms;
  return storage;
}

function twoStepReadPlan(missionId) {
  return {
    schema: 'nyaninja/mission-plan/v1',
    projectId,
    missionId,
    maxParallelism: 1,
    tasks: [
      {
        id: 'inspect-a',
        goal: 'Read the first workspace file and bind the result.',
        capability: { id: 'workspace.read', version: '1.0.0' },
        risk: 'read',
        permissions: ['workspace.read'],
        dependsOn: [],
        requirementIds: ['read-pair'],
        context: { toolArguments: { path: 'src/a.mjs' } },
        resultSchema: 'nyaninja/mission-task-result/v1'
      },
      {
        id: 'inspect-b',
        goal: 'Read the second workspace file only after the first result is verified.',
        capability: { id: 'workspace.read', version: '1.0.0' },
        risk: 'read',
        permissions: ['workspace.read'],
        dependsOn: ['inspect-a'],
        requirementIds: ['read-pair'],
        context: { toolArguments: { path: 'src/b.mjs' } },
        resultSchema: 'nyaninja/mission-task-result/v1'
      }
    ]
  };
}

async function harness() {
  const storage = projectStorage();
  storage.setAlarm = async () => {};
  storage.getAlarm = async () => null;
  storage.deleteAlarm = async () => {};
  const coordinator = new RepairCoordinator({ storage }, {
    RUNNER_RECEIPT_SIGNING_KEY: signingKey
  });
  await coordinator.writeWorkspaceFile({
    path: 'src/a.mjs', content: 'export const a = 1;\n', mode: 'create', expectedSha256: null
  });
  await coordinator.writeWorkspaceFile({
    path: 'src/b.mjs', content: 'export const b = 2;\n', mode: 'create', expectedSha256: null
  });
  const env = {
    OPERATOR_API_TOKEN: operatorToken,
    XAI_API_KEY: 'xai-test-secret',
    RUNNER_RECEIPT_SIGNING_KEY: signingKey,
    RECEIPT_SIGNING_KEY_CONFIGURED: true,
    REPAIR_COORDINATOR: { getByName() { return coordinator; } }
  };
  return { coordinator, storage, env };
}

function writeThenReadPlan(missionId) {
  return {
    schema: 'nyaninja/mission-plan/v1',
    projectId,
    missionId,
    maxParallelism: 1,
    tasks: [
      {
        id: 'write-a',
        goal: 'Create the confirmed workspace file.',
        capability: { id: 'workspace.write', version: '1.0.0' },
        risk: 'write',
        permissions: ['workspace.write'],
        dependsOn: [],
        requirementIds: ['read-pair'],
        context: { toolArguments: { path: 'src/out.mjs', content: 'export const value = 3;\n', mode: 'create', expectedSha256: null } },
        resultSchema: 'nyaninja/mission-task-result/v1'
      },
      {
        id: 'read-b',
        goal: 'Read the confirmed file after the write is verified.',
        capability: { id: 'workspace.read', version: '1.0.0' },
        risk: 'read',
        permissions: ['workspace.read'],
        dependsOn: ['write-a'],
        requirementIds: ['read-pair'],
        context: { toolArguments: { path: 'src/out.mjs' } },
        resultSchema: 'nyaninja/mission-task-result/v1'
      }
    ]
  };
}

async function chat(env, { missionId, message, clientMessageId, signal } = {}) {
  chatIpSeq += 1;
  const response = await handleRepairControlRequest(new Request('https://repair.example/api/chat', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'cf-connecting-ip': '198.51.100.' + chatIpSeq,
      'x-nyaninja-project-key': projectAccessKey
    },
    body: JSON.stringify({
      clientMessageId, message, projectId, missionId, webSearch: false
    }),
    signal
  }), env);
  const stream = await response.text();
  return { status: response.status, stream, ...parseStream(stream) };
}

function createHost({ coordinator, env, missionId }) {
  const pending = [];
  const storage = hostStorage();
  const host = new NyaNinjaChatRunHost({
    id: { name: projectId + ':' + missionId },
    storage,
    waitUntil(promise) { pending.push(promise); }
  }, {
    ...env,
    REPAIR_COORDINATOR: { getByName() { return coordinator; } }
  });
  return {
    host,
    storage,
    async drain() {
      while (pending.length) await pending.shift();
    }
  };
}

test('host continuation executes remaining committed work on the same Mission without a new owner message', async () => {
  const originalFetch = globalThis.fetch;
  const { env, coordinator } = await harness();
  const missionId = 'mission-host-continue-dag';
  const message = 'Read src/a.mjs, then read src/b.mjs after the first result is independently verified.';
  try {
    let turns = 0;
    globalThis.fetch = async () => {
      turns += 1;
      if (turns === 1) {
        return call('project_register_requirements', {
          objectives: [{
            id: 'read-pair',
            sourceText: message.slice(0, 80),
            outcome: 'Both dependent workspace results are independently verified.',
            importance: 1
          }]
        }, 'register-host');
      }
      if (turns === 2) return call('mission_commit_plan', { plan: twoStepReadPlan(missionId) }, 'commit-host');
      return answer('The plan is committed and waiting for authorized continuation.');
    };
    const first = await chat(env, {
      missionId, message, clientMessageId: 'host-continue-dag-0001'
    });
    assert.equal(first.status, 200, first.stream.slice(0, 500));
    assert.equal(first.done.missionId, missionId);
    const mission = await coordinator.getMission({ projectId, missionId });
    assert.equal(typeof mission.planDigest, 'string');
    assert.equal(['planned', 'executing'].includes(mission.state), true);
    const previous = await coordinator.getMissionRunLease({ missionId });
    assert.equal(previous.status, 'completed');
    const budgetBefore = await coordinator.getMissionModelCostBudget({ missionId });
    const authorized = await coordinator.authorizeMissionContinuation({
      missionId, projectId, ownerId: projectId,
      authorizationId: 'authorization-host-0001',
      planDigest: mission.planDigest, enabled: true,
      expiresAt: Date.now() + 10 * 60_000,
      maxWakeups: 3, maxRunMs: 120_000, maxToolCalls: 20,
      maxModelCostMicroUsd: 2_000_000, now: Date.now()
    });
    assert.equal(authorized.authorized, true);

    const live = createHost({ coordinator, env, missionId });
    globalThis.fetch = async () => {
      throw new Error('CHAT_MUST_NOT_REPLAY');
    };
    const continued = await live.host.continueAuthorized({});
    assert.equal(continued.continued, true, JSON.stringify(continued));
    assert.equal(continued.reason, 'MISSION_CONTINUATION_STARTED');
    assert.equal(continued.chatReplayed, false);
    assert.equal(typeof continued.runId, 'string');
    assert.notEqual(continued.runId, previous.runId);
    await live.drain();

    const afterLease = await coordinator.getMissionRunLease({ missionId });
    assert.equal(afterLease.missionId ?? missionId, missionId);
    assert.equal(afterLease.runId, continued.runId);
    assert.equal(afterLease.generation, previous.generation + 1);
    const states = await coordinator.getMissionTaskStates({
      projectId, missionId, planDigest: mission.planDigest
    });
    assert.equal(states['inspect-a'].verification.status, 'passed');
    assert.equal(states['inspect-b'].verification.status, 'passed');
    const completed = await coordinator.getMission({ projectId, missionId });
    assert.equal(completed.missionId, missionId);
    assert.equal(completed.planDigest, mission.planDigest);
    const budgetAfter = await coordinator.getMissionModelCostBudget({ missionId });
    assert.equal(budgetAfter.remainingMicroUsd <= budgetBefore.remainingMicroUsd, true);
    const journal = await coordinator.listJournalEntries({ prefix: 'run:' + continued.runId + ':' });
    assert.equal(journal.some(row => row.name === 'mission.task_completed' && row.output?.verification === 'passed'), true);

    const replay = await live.host.continueAuthorized({});
    assert.equal(replay.continued, false);
    const replayStates = await coordinator.getMissionTaskStates({
      projectId, missionId, planDigest: mission.planDigest
    });
    assert.equal(replayStates['inspect-a'].claimId, states['inspect-a'].claimId);
    assert.equal(replayStates['inspect-b'].claimId, states['inspect-b'].claimId);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('a host wake without a continuation grant recovers a committed unfinished plan without replaying chat', async () => {
  const originalFetch = globalThis.fetch;
  const { env, coordinator } = await harness();
  const missionId = 'mission-host-continue-denied';
  const message = 'Read src/a.mjs, then read src/b.mjs after the first result is independently verified.';
  try {
    let turns = 0;
    globalThis.fetch = async () => {
      turns += 1;
      if (turns === 1) {
        return call('project_register_requirements', {
          objectives: [{
            id: 'read-pair',
            sourceText: message.slice(0, 80),
            outcome: 'Both dependent workspace results are independently verified.',
            importance: 1
          }]
        }, 'register-denied');
      }
      if (turns === 2) return call('mission_commit_plan', { plan: twoStepReadPlan(missionId) }, 'commit-denied');
      return answer('The plan is committed without autonomous continuation.');
    };
    const first = await chat(env, {
      missionId, message, clientMessageId: 'host-continue-denied-0001'
    });
    assert.equal(first.status, 200, first.stream.slice(0, 500));
    const live = createHost({ coordinator, env, missionId });
    globalThis.fetch = async () => {
      throw new Error('MODEL_MUST_NOT_RUN');
    };
    const continued = await live.host.continueAuthorized({});
    assert.equal(continued.continued, true, JSON.stringify(continued));
    assert.equal(continued.chatReplayed, false);
    const mission = await coordinator.getMission({ projectId, missionId });
    const states = await coordinator.getMissionTaskStates({
      projectId, missionId, planDigest: mission.planDigest
    });
    assert.equal(states['inspect-a'].verification.status, 'passed');
    assert.equal(states['inspect-b'].verification.status, 'passed');
    const journal = await coordinator.listJournalEntries({ prefix: 'mission-alarm-wake:' + missionId });
    assert.equal(journal.some(row => row?.armed === true), true);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('a cancelled chat lease does not authorize host continuation or rewrite a confirmed file', async () => {
  const originalFetch = globalThis.fetch;
  const { env, coordinator } = await harness();
  const missionId = 'mission-host-continue-cancelled';
  const message = 'Create src/out.mjs, then read it back and confirm the digest with independent verification.';
  const originalRead = coordinator.readWorkspaceFile.bind(coordinator);
  const controller = new AbortController();
  let holdB = true;
  coordinator.readWorkspaceFile = async input => {
    const file = await originalRead(input);
    if (holdB && input?.path === 'src/out.mjs') {
      const mission = await coordinator.getMission({ projectId, missionId }).catch(() => null);
      if (mission?.planDigest) {
        const states = await coordinator.getMissionTaskStates({
          projectId, missionId, planDigest: mission.planDigest
        });
        if (states?.['write-a']?.verification?.status === 'passed' && states?.['read-b']?.status !== 'completed') {
          controller.abort();
          await new Promise(resolve => setTimeout(resolve, 30));
        }
      }
    }
    return file;
  };
  try {
    let turns = 0;
    globalThis.fetch = async () => {
      turns += 1;
      if (turns === 1) {
        return call('project_register_requirements', {
          objectives: [{
            id: 'read-pair',
            sourceText: message.slice(0, 80),
            outcome: 'Both dependent workspace results are independently verified.',
            importance: 1
          }]
        }, 'register-cancelled');
      }
      if (turns === 2) return call('mission_commit_plan', { plan: writeThenReadPlan(missionId) }, 'commit-cancelled');
      if (turns === 3) return call('mission_execute_committed', {}, 'execute-cancelled');
      return answer('The cancelled write stayed confirmed.');
    };
    await chat(env, {
      missionId, message, clientMessageId: 'host-continue-cancel-0001', signal: controller.signal
    });
    const written = await coordinator.readWorkspaceFile({ path: 'src/out.mjs' });
    assert.equal(written.version, 1);
    const mission = await coordinator.getMission({ projectId, missionId });
    const firstStates = await coordinator.getMissionTaskStates({
      projectId, missionId, planDigest: mission.planDigest
    });
    assert.equal(firstStates['write-a'].verification.status, 'passed');
    const previous = await coordinator.getMissionRunLease({ missionId });
    assert.equal(previous.status, 'cancelled');
    await coordinator.authorizeMissionContinuation({
      missionId, projectId, ownerId: projectId,
      authorizationId: 'authorization-host-cancel-0001',
      planDigest: mission.planDigest, enabled: true,
      expiresAt: Date.now() + 10 * 60_000,
      maxWakeups: 3, maxRunMs: 120_000, maxToolCalls: 20,
      maxModelCostMicroUsd: 2_000_000, now: Date.now()
    });
    holdB = false;
    coordinator.readWorkspaceFile = originalRead;
    const live = createHost({ coordinator, env, missionId });
    globalThis.fetch = async () => {
      throw new Error('MODEL_MUST_NOT_RUN');
    };
    const continued = await live.host.continueAuthorized({});
    assert.equal(continued.continued, false);
    assert.equal(continued.reason, 'MISSION_CONTINUATION_PREVIOUS_RUN_FENCE_MISMATCH');
    const after = await coordinator.readWorkspaceFile({ path: 'src/out.mjs' });
    assert.equal(after.version, 1);
    assert.equal(after.sha256, written.sha256);
  } finally {
    holdB = false;
    coordinator.readWorkspaceFile = originalRead;
    globalThis.fetch = originalFetch;
  }
});

test('the dead chat-replay /continue route is gone', async () => {
  const { env, coordinator } = await harness();
  const live = createHost({ coordinator, env, missionId: 'mission-host-continue-removed' });
  const response = await live.host.fetch(new Request('https://live-run/continue', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      url: 'https://repair.example/api/chat',
      headers: {},
      body: { projectId, missionId: 'mission-host-continue-removed', message: 'replay chat' },
      handoff: { token: 'unused' }
    })
  }));
  assert.equal(response.status, 404);
  assert.equal((await response.json()).error, 'NOT_FOUND');
});

test('public chat still requires the project key when no continuation grant is present', async () => {
  const { env } = await harness();
  const response = await handleRepairControlRequest(new Request('https://repair.example/api/chat', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'cf-connecting-ip': '198.51.100.201'
    },
    body: JSON.stringify({
      clientMessageId: 'host-continue-public-0001',
      message: 'Read src/a.mjs and report the digest.',
      projectId,
      missionId: 'mission-host-continue-public',
      webSearch: false
    })
  }), env);
  assert.equal(response.status, 401);
  assert.equal((await response.json()).error, 'PROJECT_ACCESS_KEY_REQUIRED');
});
