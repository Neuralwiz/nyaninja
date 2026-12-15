import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createMissionAgentBus, memoryMissionAgentMessageStore
} from '../src/core/mission-agent-bus.mjs';

const planDigest = 'a'.repeat(64);
const projectId = 'b'.repeat(32);
const missionFence = { missionId: 'mission-123', runId: 'run-123', attemptId: 'attempt-123', generation: 4 };
const message = overrides => ({
  projectId, missionId: 'mission-123', planDigest, taskId: 'review_fence', claimId: 'claim-123', missionFence, messageId: 'msg-001',
  fromAgentId: 'architect', toAgentId: 'developer',
  type: 'agent.finding', payload: { finding: 'Lease ownership must be fenced.' },
  ...overrides
});

function createBus(options = {}) {
  return createMissionAgentBus({
    store: memoryMissionAgentMessageStore(),
    authorizeSend: async () => ({ allowed: true }),
    authorizeRead: async () => ({ allowed: true }),
    now: () => new Date('2026-12-15T12:00:00.000Z'),
    ...options
  });
}

test('agent bus stores a mission-scoped message with stable digest and lineage', async () => {
  const bus = createBus();
  const result = await bus.send(message({ taskId: 'review_fence' }));
  assert.equal(result.status, 'sent');
  assert.equal(result.message.schema, 'nyaninja/mission-agent-message/v1');
  assert.equal(result.message.correlationId, 'msg-001');
  assert.equal(result.message.taskId, 'review_fence');
  assert.match(result.message.messageDigest, /^[a-f0-9]{64}$/);
});

test('same message ID and same body is idempotent; changed body is rejected', async () => {
  const bus = createBus();
  assert.equal((await bus.send(message())).status, 'sent');
  assert.equal((await bus.send(message())).status, 'duplicate');
  await assert.rejects(
    bus.send(message({ payload: { finding: 'Different content' } })),
    /MISSION_AGENT_MESSAGE_IDEMPOTENCY_CONFLICT/
  );
});

test('sender authorization is enforced before durable append', async () => {
  const bus = createBus({ authorizeSend: async () => ({ allowed: false }) });
  await assert.rejects(bus.send(message()), /MISSION_AGENT_MESSAGE_SEND_DENIED/);
});

test('recipients only read messages addressed to them or broadcast to the team', async () => {
  const store = memoryMissionAgentMessageStore();
  const bus = createBus({ store });
  await bus.send(message());
  await bus.send(message({
    messageId: 'msg-002', toAgentId: '*', type: 'agent.consensus',
    payload: { decision: 'Use a fenced claim.' }
  }));
  const developer = await bus.list({ projectId, missionId: 'mission-123', planDigest, agentId: 'developer', taskId: 'review_fence', claimId: 'claim-123', missionFence });
  assert.deepEqual(developer.messages.map(item => item.messageId), ['msg-001', 'msg-002']);
  const reviewer = await bus.list({ projectId, missionId: 'mission-123', planDigest, agentId: 'reviewer', taskId: 'review_fence', claimId: 'claim-123', missionFence });
  assert.deepEqual(reviewer.messages.map(item => item.messageId), ['msg-002']);
});

test('read authorization and query bounds are enforced', async () => {
  const bus = createBus({ authorizeRead: async () => ({ allowed: false }) });
  await assert.rejects(
    bus.list({ projectId, missionId: 'mission-123', planDigest, agentId: 'reviewer', taskId: 'review_fence', claimId: 'claim-123', missionFence }),
    /MISSION_AGENT_MESSAGE_READ_DENIED/
  );
  const allowed = createBus();
  await assert.rejects(
    allowed.list({ missionId: 'mission-123', planDigest, agentId: 'reviewer', limit: 101 }),
    /MISSION_AGENT_MESSAGE_QUERY_INVALID/
  );
});

test('message schema rejects invalid routes, types and oversized payloads', async () => {
  const bus = createBus();
  await assert.rejects(bus.send(message({ toAgentId: 'bad agent' })), /MISSION_AGENT_MESSAGE_INVALID/);
  await assert.rejects(bus.send(message({ type: 'agent.execute-arbitrary-code' })), /MISSION_AGENT_MESSAGE_INVALID/);
  await assert.rejects(
    bus.send(message({ payload: { data: 'x'.repeat(17 * 1024) } })),
    /MISSION_AGENT_MESSAGE_TOO_LARGE/
  );
});
