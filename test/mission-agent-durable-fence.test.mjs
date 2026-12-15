import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createDurableObjectMissionStore } from '../src/core/durable-object-mission-store.mjs';
import { createDurableObjectMissionTaskStore } from '../src/core/mission-task-scheduler.mjs';
import { createDurableObjectMissionRunLeaseStore } from '../src/core/durable-object-mission-run-lease-store.mjs';
import { canonicalJson } from '../src/core/journal.mjs';

function fakeStorage() {
  let rows = new Map();
  const kv = {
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
  };
  return {
    kv,
    transactionSync(callback) {
      const before = new Map([...rows.entries()].map(([key, value]) => [key, structuredClone(value)]));
      try { return callback(); } catch (error) { rows = before; throw error; }
    }
  };
}

const capabilityProfiles = [
  { id: 'research', version: '1.0.0', permissions: ['web.read'], maxRisk: 'read' }
];
const botProfiles = [{
  id: 'researcher', version: '1.0.0', role: 'Research specialist',
  description: 'Collects source-bound facts.', mode: 'mission_worker', maxRisk: 'read',
  capabilities: [{ id: 'research', version: '1.0.0' }],
  permissions: ['web.read'], workspaceScope: 'none'
}];
const executionBindings = [{
  capabilityId: 'research', capabilityVersion: '1.0.0',
  toolName: 'read_probe', toolVersion: '1.0.0',
  permissions: ['web.read'], toolCapabilities: ['web.read']
}];
const verifierBindings = [{
  capabilityId: 'research', capabilityVersion: '1.0.0',
  toolName: 'verify_probe', toolVersion: '1.0.0',
  toolCapabilities: ['evidence.verify']
}];
const sha256 = value => createHash('sha256').update(value).digest('hex');

test('Mission journal atomically rejects stale agent task claims and old run generations', async () => {
  const storage = fakeStorage();
  const missionStore = createDurableObjectMissionStore({
    storage, capabilityProfiles, botProfiles, executionBindings, verifierBindings
  });
  const taskStore = createDurableObjectMissionTaskStore({ storage, requireMissionFence: true });
  const runLeaseStore = createDurableObjectMissionRunLeaseStore({ storage });
  const base = {
    projectId: 'project-1', missionId: 'mission-1',
    actor: { kind: 'operator', id: 'commander' }, correlationId: 'mission-1'
  };
  await missionStore.append({
    ...base, type: 'mission.accepted', idempotencyKey: 'accepted-1',
    payload: { goal: 'Research a repository change' }
  });
  await missionStore.append({
    ...base, type: 'mission.understanding_started', idempotencyKey: 'understanding-1', payload: {}
  });
  const plan = {
    schema: 'nyaninja/mission-plan/v1', missionId: 'mission-1', projectId: 'project-1',
    maxParallelism: 1,
    tasks: [{
      id: 'research_task', goal: 'Inspect the change',
      capability: { id: 'research', version: '1.0.0' }, worker: { id: 'researcher', version: '1.0.0' },
      risk: 'read', permissions: ['web.read'], dependsOn: [],
      context: { scope: 'read-only' }, resultSchema: 'nyaninja/specialist-result/v1'
    }]
  };
  const committed = await missionStore.append({
    ...base, type: 'mission.plan_committed', idempotencyKey: 'plan-1',
    payload: { plan }
  });
  const planDigest = committed.mission.planDigest;
  await missionStore.append({
    ...base, type: 'mission.execution_started', idempotencyKey: 'execution-1',
    payload: { planDigest }
  });

  const now = Date.now();
  const firstLease = await runLeaseStore.claim({
    missionId: 'mission-1', runId: 'run-one', attemptId: 'attempt-one', now
  });
  assert.equal(firstLease.claimed, true);
  const firstFence = {
    missionId: 'mission-1', runId: 'run-one', attemptId: 'attempt-one',
    generation: firstLease.generation
  };
  const claimId = 'claim-one';
  const claimed = await taskStore.claimTask({
    projectId: 'project-1', missionId: 'mission-1', planDigest,
    taskId: 'research_task', claimId, ownerId: 'commander', maxParallelism: 1,
    leaseExpiresAt: new Date(now + 60_000).toISOString(), now, missionFence: firstFence
  });
  assert.equal(claimed.claimed, true);

  const makeMessage = (messageId, missionFence = firstFence) => {
    const body = {
      schema: 'nyaninja/mission-agent-message/v1',
      projectId: 'project-1', missionId: 'mission-1', planDigest,
      taskId: 'research_task', claimId, missionFence,
      messageId, fromAgentId: 'researcher', toAgentId: '*',
      type: 'agent.finding', correlationId: messageId, causationId: null,
      createdAt: new Date(now).toISOString(), payload: { finding: 'A verified finding.' }
    };
    return { ...body, messageDigest: sha256(canonicalJson(body)) };
  };
  const appendMessage = message => missionStore.append({
    ...base, type: 'mission.agent_message', actor: { kind: 'capability', id: 'researcher' },
    idempotencyKey: 'agent-message:' + message.messageId,
    payload: { message }, causationId: message.causationId
  });

  const accepted = await appendMessage(makeMessage('message-one'));
  assert.equal(accepted.created, true);
  assert.equal(accepted.event.seq, 5);

  await runLeaseStore.settle({
    missionId: 'mission-1', runId: 'run-one', attemptId: 'attempt-one',
    generation: firstLease.generation, status: 'completed', now: Date.now()
  });
  const secondLease = await runLeaseStore.claim({
    missionId: 'mission-1', runId: 'run-two', attemptId: 'attempt-two', now: Date.now()
  });
  assert.equal(secondLease.claimed, true);
  assert.equal(secondLease.generation, firstLease.generation + 1);

  await assert.rejects(
    appendMessage(makeMessage('message-stale-generation')),
    /MISSION_AGENT_MESSAGE_RUN_FENCE_STALE/
  );
});
