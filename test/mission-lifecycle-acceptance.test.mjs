import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { handleRepairControlRequest } from '../src/runner/worker-api.mjs';
import { projectAccessCookieHeader } from '../src/runner/project-access.mjs';
import './support/cloudflare-stubs.mjs';
import { projectStorage } from './support/project-storage.mjs';

const { RepairCoordinator } = await import('../src/runner/repair-coordinator.mjs');

const projectAccessKey = 'b'.repeat(64);
const projectId = 'c'.repeat(32);
const operatorToken = 'operator-secret-' + 'o'.repeat(40);
let chatIpSeq = 20;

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

async function harness({ files = [] } = {}) {
  const storage = projectStorage();
  storage.setAlarm = async () => {};
  storage.getAlarm = async () => null;
  storage.deleteAlarm = async () => {};
  const coordinator = new RepairCoordinator({ storage }, {
    RUNNER_RECEIPT_SIGNING_KEY: Buffer.alloc(32, 7).toString('base64')
  });
  for (const file of files) {
    await coordinator.writeWorkspaceFile({
      path: file.path, content: file.content, mode: 'create', expectedSha256: null
    });
  }
  const env = {
    OPERATOR_API_TOKEN: operatorToken,
    XAI_API_KEY: 'xai-test-secret',
    RECEIPT_SIGNING_KEY_CONFIGURED: true,
    REPAIR_COORDINATOR: { getByName() { return coordinator; } }
  };
  return { coordinator, storage, env };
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

async function history(env, missionId) {
  const response = await handleRepairControlRequest(new Request(
    'https://repair.example/v1/projects/' + projectId + '/missions/' + missionId + '/chat',
    { method: 'GET', headers: { cookie: projectAccessCookieHeader(projectId, projectAccessKey).split(';')[0] } }
  ), env);
  return { status: response.status, body: await response.json() };
}

function readPlan(missionId, path, requirementIds = []) {
  return {
    schema: 'nyaninja/mission-plan/v1',
    projectId,
    missionId,
    maxParallelism: 1,
    tasks: [{
      id: 'inspect',
      goal: 'Read the current workspace file and bind the result.',
      capability: { id: 'workspace.read', version: '1.0.0' },
      risk: 'read',
      permissions: ['workspace.read'],
      dependsOn: [],
      ...(requirementIds.length ? { requirementIds } : {}),
      context: { toolArguments: { path } },
      resultSchema: 'nyaninja/mission-task-result/v1'
    }]
  };
}

function staleWrite() {
  return {
    path: 'src/value.mjs',
    content: 'export const value = 9;\n',
    mode: 'replace',
    expectedSha256: '0'.repeat(64)
  };
}

async function driveVerifiedRead(env, missionId, message) {
  let turns = 0;
  globalThis.fetch = async () => {
    turns += 1;
    if (turns === 1) {
      return call('project_register_requirements', {
        objectives: [{
          id: 'read-value',
          sourceText: 'src/value.mjs',
          outcome: 'The current file digest is independently verified.',
          importance: 1
        }]
      }, 'register-1');
    }
    if (turns === 2) return call('mission_commit_plan', { plan: readPlan(missionId, 'src/value.mjs', ['read-value']) }, 'commit-1');
    if (turns === 3) return call('mission_execute_committed', {}, 'execute-1');
    return answer('The workspace read finished and the bound verifier recorded its verdict.');
  };
  return chat(env, {
    missionId,
    message,
    clientMessageId: ('accept-' + missionId.replace(/[^A-Za-z0-9_-]/g, '') + '-0001').slice(0, 80)
  });
}

test('A/N/O: a successful mission restores the same conversation and delivers the persisted answer', async () => {
  const originalFetch = globalThis.fetch;
  const { env, coordinator } = await harness({ files: [{ path: 'src/value.mjs', content: 'export const value = 1;\n' }] });
  globalThis.fetch = async () => answer('The workspace file is present.');
  try {
    const missionId = 'mission-accept-success';
    const message = 'Inspect the current project workspace and report what is already there.';
    const first = await chat(env, { missionId, message, clientMessageId: 'accept-success-0001' });
    assert.equal(first.status, 200);
    assert.equal(first.done.status, 'completed');
    assert.equal(first.done.missionId, missionId);
    assert.match(first.done.answer, /workspace file is present/);
    assert.equal(first.done.outcomeVerification, 'not_run');
    const restored = await history(env, missionId);
    assert.equal(restored.status, 200);
    assert.equal(restored.body.mission.missionId, missionId);
    assert.equal(restored.body.messages[0].content, message);
    assert.equal(restored.body.messages.at(-1).content, first.done.answer);
    assert.equal(restored.body.pendingRun, null);
    const events = await coordinator.listMissionEvents({ projectId, missionId });
    const saved = events.find(event => event.type === 'mission.assistant_response');
    assert.equal(saved.payload.message, first.done.answer);
    assert.equal(saved.payload.runId, first.done.runId);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('O: a failed turn persists the owner-facing delivery and restores it after reload', async () => {
  const originalFetch = globalThis.fetch;
  const { env, coordinator } = await harness();
  globalThis.fetch = async () => new Response(JSON.stringify({ error: { message: 'rejected' } }), {
    status: 400, headers: { 'content-type': 'application/json' }
  });
  try {
    const missionId = 'mission-accept-failed-delivery';
    const message = 'Inspect the current project workspace and report the exact failure.';
    const first = await chat(env, { missionId, message, clientMessageId: 'accept-failed-0001' });
    assert.equal(first.status, 200);
    assert.equal(first.done.status, 'failed');
    assert.equal(first.done.missionResponsePersisted, true);
    const restored = await history(env, missionId);
    assert.equal(restored.body.messages.at(-1).content, first.done.answer);
    assert.equal(restored.body.messages.at(-1).status, 'failed');
    assert.equal(restored.body.pendingRun.status, 'resume');
    assert.equal(restored.body.pendingRun.runId, first.done.runId);
    const events = await coordinator.listMissionEvents({ projectId, missionId });
    assert.equal(events.some(event => event.type === 'mission.assistant_response' && event.payload.status === 'failed'), true);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('B: a tool failure stays failed evidence and does not become independent verification', async () => {
  const originalFetch = globalThis.fetch;
  const { env } = await harness({ files: [{ path: 'src/value.mjs', content: 'export const value = 1;\n' }] });
  let turns = 0;
  globalThis.fetch = async () => ++turns === 1
    ? call('workspace_write_file', staleWrite(), 'stale-write-1')
    : answer('The stale workspace write was rejected.');
  try {
    const result = await chat(env, {
      missionId: 'mission-accept-tool-failure',
      message: 'Replace src/value.mjs using the recorded digest and report the exact failure.',
      clientMessageId: 'accept-tool-fail-0001'
    });
    assert.equal(result.status, 200);
    assert.equal(result.done.status === 'completed' || result.done.status === 'completed_with_caveat', true);
    assert.equal(result.done.outcomeVerification, 'not_run');
    assert.equal(result.done.receipts.some(item => item.name === 'workspace_write_file' && item.status !== 'ok'), true);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('C/D: repeated identical tool failure is recorded and the next turn is told to change strategy', async () => {
  const originalFetch = globalThis.fetch;
  const { env, coordinator } = await harness({ files: [{ path: 'src/value.mjs', content: 'export const value = 1;\n' }] });
  const observations = [];
  let turns = 0;
  globalThis.fetch = async (_url, init) => {
    observations.push(JSON.parse(init.body));
    turns += 1;
    if (turns <= 2) return call('workspace_write_file', staleWrite(), 'repeat-' + turns);
    if (turns === 3) return answer('The same stale write failed twice.');
    return answer('I will inspect the current file digest before writing.');
  };
  try {
    const missionId = 'mission-accept-strategy';
    const first = await chat(env, {
      missionId,
      message: 'Replace src/value.mjs twice if needed and report the failure.',
      clientMessageId: 'accept-strategy-0001'
    });
    assert.equal(first.status, 200);
    const events = await coordinator.listMissionEvents({ projectId, missionId });
    const saved = [...events].reverse().find(event => event.type === 'mission.assistant_response');
    assert.equal(saved.payload.failureClass, 'strategy_stagnation');
    const second = await chat(env, {
      missionId,
      message: 'Continue investigating the failed workspace write with a different approach.',
      clientMessageId: 'accept-strategy-0002'
    });
    assert.equal(second.status, 200);
    assert.equal(second.done.status === 'completed' || second.done.status === 'completed_with_caveat', true);
    const followUp = JSON.stringify(observations.at(-1));
    assert.match(followUp, /identical failed actions were repeated/);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('E/H: a persisted cost-ceiling pause restores and resumes the original run', async () => {
  const originalFetch = globalThis.fetch;
  const { env, coordinator } = await harness();
  const originalReserve = coordinator.reserveMissionModelCost.bind(coordinator);
  let deny = true;
  coordinator.reserveMissionModelCost = async input => deny
    ? { reserved: false, duplicate: false, reason: 'MISSION_COST_CEILING_EXCEEDED', budget: { remainingMicroUsd: 0, requestedMicroUsd: 250_000 } }
    : originalReserve(input);
  globalThis.fetch = async () => {
    if (deny) throw new Error('MODEL_MUST_NOT_RUN');
    return answer('The paused work continued on the same run.');
  };
  try {
    const missionId = 'mission-accept-cost';
    const message = 'Inspect the current project workspace and continue until the inventory is complete.';
    const paused = await chat(env, { missionId, message, clientMessageId: 'accept-cost-0001' });
    assert.equal(paused.done.status, 'blocked');
    assert.equal(paused.done.reason, 'COST_CEILING_EXCEEDED');
    const restored = await history(env, missionId);
    assert.equal(restored.body.pendingRun.status, 'resume');
    assert.equal(restored.body.pendingRun.runId, paused.done.runId);
    assert.equal(restored.body.messages.at(-1).content, paused.done.answer);
    deny = false;
    const resumed = await chat(env, { missionId, message: 'fortsätt', clientMessageId: 'accept-cost-0002' });
    assert.equal(resumed.done.runId, paused.done.runId);
    assert.equal(resumed.done.missionId, missionId);
    assert.match(resumed.done.answer, /same run/);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('F: a persisted timeout pause restores and continues the original run', async () => {
  const originalFetch = globalThis.fetch;
  const { env, coordinator } = await harness();
  globalThis.fetch = async () => answer('The inventory continued on the same run.');
  try {
    const missionId = 'mission-accept-timeout';
    const message = 'Inspect the current project workspace and report the inventory.';
    // Production idle timeout is 75s, so this recreates the durable timeout
    // contract that the live path persists: blocked + MODEL_TIMEOUT + answer.
    await coordinator.appendMissionEvent({
      projectId, missionId, type: 'mission.accepted',
      actor: { kind: 'operator', id: 'studio-chat' },
      correlationId: missionId, causationId: missionId,
      idempotencyKey: 'timeout-accepted',
      payload: { goal: message }
    });
    await coordinator.appendMissionEvent({
      projectId, missionId, type: 'mission.agent_run_started',
      actor: { kind: 'operator', id: 'studio-chat' },
      correlationId: missionId, causationId: 'chat-timeout-run',
      idempotencyKey: 'timeout-start',
      payload: { runId: 'chat-timeout-run', attemptId: 'attempt-timeout' }
    });
    await coordinator.appendMissionEvent({
      projectId, missionId, type: 'mission.agent_run_completed',
      actor: { kind: 'operator', id: 'studio-chat' },
      correlationId: missionId, causationId: 'chat-timeout-run',
      idempotencyKey: 'timeout-complete',
      payload: {
        runId: 'chat-timeout-run', attemptId: 'attempt-timeout', status: 'blocked',
        reason: 'MODEL_TIMEOUT', receiptCount: 0, receiptDigest: 'a'.repeat(64)
      }
    });
    await coordinator.appendMissionEvent({
      projectId, missionId, type: 'mission.assistant_response',
      actor: { kind: 'operator', id: 'studio-chat' },
      correlationId: missionId, causationId: 'chat-timeout-run',
      idempotencyKey: 'timeout-response',
      payload: {
        message: 'Modellanropet tog för lång tid.',
        runId: 'chat-timeout-run',
        status: 'blocked',
        reason: 'MODEL_TIMEOUT'
      }
    });
    const restored = await history(env, missionId);
    assert.equal(restored.body.pendingRun.status, 'resume');
    assert.equal(restored.body.pendingRun.runId, 'chat-timeout-run');
    const resumed = await chat(env, { missionId, message: 'fortsätt', clientMessageId: 'accept-timeout-0002' });
    assert.equal(resumed.status, 200);
    assert.equal(resumed.done.runId, 'chat-timeout-run');
    assert.equal(resumed.done.missionId, missionId);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('G: an interrupted running turn resumes the original run identity', async () => {
  const originalFetch = globalThis.fetch;
  const { env, coordinator } = await harness();
  globalThis.fetch = async () => answer('Recovered after the interrupted turn.');
  try {
    const missionId = 'mission-accept-interrupt';
    const message = 'Inspect the current project workspace after the interrupted turn.';
    await coordinator.appendMissionEvent({
      projectId, missionId, type: 'mission.accepted',
      actor: { kind: 'operator', id: 'studio-chat' },
      correlationId: missionId, causationId: missionId,
      idempotencyKey: 'interrupt-accepted',
      payload: { goal: message }
    });
    await coordinator.appendMissionEvent({
      projectId, missionId, type: 'mission.agent_run_started',
      actor: { kind: 'operator', id: 'studio-chat' },
      correlationId: missionId, causationId: 'chat-interrupt-run',
      idempotencyKey: 'interrupt-start',
      payload: { runId: 'chat-interrupt-run', attemptId: 'attempt-interrupt' }
    });
    const restored = await history(env, missionId);
    assert.equal(restored.body.pendingRun.status, 'resume');
    assert.equal(restored.body.pendingRun.runId, 'chat-interrupt-run');
    const resumed = await chat(env, { missionId, message, clientMessageId: 'accept-interrupt-0001' });
    assert.equal(resumed.status, 200);
    assert.equal(resumed.done.runId, 'chat-interrupt-run');
    assert.match(resumed.done.answer, /interrupted turn/);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('I: an expired running lease stays fail-closed without takeover proof', async () => {
  const originalFetch = globalThis.fetch;
  const { env, coordinator, storage } = await harness();
  let release;
  const held = new Promise(resolve => { release = resolve; });
  globalThis.fetch = async () => {
    await held;
    return answer('Should not finish before the lease check.');
  };
  try {
    const missionId = 'mission-accept-lease';
    const message = 'Inspect the current project workspace while the lease is held.';
    const first = chat(env, { missionId, message, clientMessageId: 'accept-lease-0001' });
    const started = Date.now();
    let lease = null;
    while (Date.now() - started < 2000) {
      lease = await coordinator.getMissionRunLease({ missionId });
      if (lease?.status === 'running') break;
      await new Promise(resolve => setTimeout(resolve, 20));
    }
    assert.equal(lease?.status, 'running');
    const key = 'nyaninja:mission-run-lease:' + createHash('sha256').update(missionId).digest('hex');
    const stored = storage.kv.get(key);
    storage.kv.put(key, { ...stored, leaseExpiresAt: new Date(Date.now() - 1_000).toISOString() });
    const second = await chat(env, { missionId, message, clientMessageId: 'accept-lease-0002' });
    assert.equal(second.error?.error, 'MISSION_RUN_TERMINATION_UNPROVEN');
    release();
    await first;
  } finally {
    release?.();
    globalThis.fetch = originalFetch;
  }
});

test('J: a concurrent continue cannot start a second active execution', async () => {
  const originalFetch = globalThis.fetch;
  const { env, coordinator } = await harness();
  let release;
  const held = new Promise(resolve => { release = resolve; });
  globalThis.fetch = async () => {
    await held;
    return answer('The first execution finished.');
  };
  try {
    const missionId = 'mission-accept-concurrent';
    const message = 'Inspect the current project workspace without starting a second run.';
    const first = chat(env, { missionId, message, clientMessageId: 'accept-concurrent-0001' });
    const started = Date.now();
    let lease = null;
    while (Date.now() - started < 2000) {
      lease = await coordinator.getMissionRunLease({ missionId });
      if (lease?.status === 'running') break;
      await new Promise(resolve => setTimeout(resolve, 20));
    }
    assert.equal(lease?.status, 'running');
    const second = await chat(env, { missionId, message: 'fortsätt', clientMessageId: 'accept-concurrent-0002' });
    assert.equal(second.done, null);
    assert.equal(['MISSION_RUN_ALREADY_ACTIVE', 'MISSION_RUN_TERMINATION_UNPROVEN'].includes(second.error?.error), true);
    release();
    const done = await first;
    assert.equal(done.done.status, 'completed');
    assert.equal(done.done.runId, lease.runId);
    assert.equal(done.done.missionId, missionId);
  } finally {
    release?.();
    globalThis.fetch = originalFetch;
  }
});

test('K: a bound Mission DAG verifier can pass independent verification into delivery', async () => {
  const originalFetch = globalThis.fetch;
  const { env, coordinator } = await harness({ files: [{ path: 'src/value.mjs', content: 'export const value = 1;\n' }] });
  const missionId = 'mission-accept-verify-pass';
  const message = 'Read src/value.mjs and confirm the current file digest with independent verification.';
  try {
    const result = await driveVerifiedRead(env, missionId, message);
    assert.equal(result.status, 200, result.stream.slice(0, 400));
    assert.equal(['completed', 'completed_with_caveat'].includes(result.done.status), true);
    assert.equal(result.done.outcomeVerification, 'passed');
    const journal = await coordinator.listJournalEntries({ prefix: 'run:' + result.done.runId + ':' });
    assert.equal(journal.some(row => row.name === 'mission.task_completed' && row.output?.verification === 'passed'), true);
    const restored = await history(env, missionId);
    assert.equal(restored.body.messages.at(-1).outcomeVerification, 'passed');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('L: a bound Mission DAG verifier failure reaches delivery as failed verification', async () => {
  const originalFetch = globalThis.fetch;
  const { env, coordinator } = await harness({ files: [{ path: 'src/value.mjs', content: 'export const value = 1;\n' }] });
  const originalRead = coordinator.readWorkspaceFile.bind(coordinator);
  let valueReads = 0;
  coordinator.readWorkspaceFile = async input => {
    const file = await originalRead(input);
    if (input?.path === 'src/value.mjs' && file?.sha256) {
      valueReads += 1;
      // The first content read is the task result. Mutate before the verifier re-read.
      if (valueReads === 1) {
        await coordinator.writeWorkspaceFile({
          path: 'src/value.mjs', content: 'export const value = 2;\n', mode: 'replace', expectedSha256: file.sha256
        });
      }
    }
    return file;
  };
  const missionId = 'mission-accept-verify-fail';
  const message = 'Read src/value.mjs and confirm the current file digest with independent verification.';
  try {
    const result = await driveVerifiedRead(env, missionId, message);
    assert.equal(result.status, 200, result.stream.slice(0, 400));
    assert.equal(result.done.outcomeVerification, 'failed');
    const journal = await coordinator.listJournalEntries({ prefix: 'run:' + result.done.runId + ':' });
    assert.equal(journal.some(row => row.name === 'mission.task_completed' && row.output?.verification === 'failed'), true);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('M: missing verifier evidence remains not_run', async () => {
  const originalFetch = globalThis.fetch;
  const { env, coordinator } = await harness({ files: [{ path: 'src/value.mjs', content: 'export const value = 1;\n' }] });
  const originalRead = coordinator.readWorkspaceFile.bind(coordinator);
  let valueReads = 0;
  coordinator.readWorkspaceFile = async input => {
    const file = await originalRead(input);
    if (input?.path === 'src/value.mjs' && file?.sha256) {
      valueReads += 1;
      if (valueReads === 1) {
        await coordinator.deleteWorkspaceFile({ path: 'src/value.mjs', expectedSha256: file.sha256 });
      }
    }
    return file;
  };
  const missionId = 'mission-accept-verify-missing';
  const message = 'Read src/value.mjs and confirm the current file digest with independent verification.';
  try {
    const result = await driveVerifiedRead(env, missionId, message);
    assert.equal(result.status, 200, result.stream.slice(0, 400));
    assert.equal(result.done.outcomeVerification, 'not_run');
    const journal = await coordinator.listJournalEntries({ prefix: 'run:' + result.done.runId + ':' });
    assert.equal(journal.some(row => row.name === 'mission.task_completed' && row.output?.verification === 'passed'), false);
  } finally {
    globalThis.fetch = originalFetch;
  }
});
