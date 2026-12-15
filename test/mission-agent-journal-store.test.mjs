import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createMissionJournalAgentMessageStore } from '../src/core/mission-agent-journal-store.mjs';
import { reduceMission } from '../src/core/mission-state.mjs';
import { canonicalJson } from '../src/core/journal.mjs';

const sha256 = value => createHash('sha256').update(value).digest('hex');
const missionId = 'mission-123';
const projectId = 'b'.repeat(32);
const planDigest = 'a'.repeat(64);
const recordBody = {
  schema: 'nyaninja/mission-agent-message/v1',
  projectId, missionId, planDigest, taskId: 'inspect_core', claimId: 'claim-123',
  missionFence: { missionId, runId: 'run-123', attemptId: 'attempt-123', generation: 4 },
  messageId: 'message-001',
  fromAgentId: 'architect', toAgentId: 'developer',
  type: 'agent.finding', correlationId: 'message-001',
  causationId: null,
  createdAt: '2026-12-15T12:00:00.000Z',
  payload: { finding: 'Use the Mission journal as the source of truth.' }
};
const record = {
  ...recordBody,
  messageDigest: sha256(canonicalJson(recordBody))
};

function setup() {
  const events = [];
  const missionStore = {
    async getMission({ projectId: requestedProject, missionId: requestedMission }) {
      return requestedProject === projectId && requestedMission === missionId
        ? { projectId, missionId, planDigest } : null;
    },
    async append(command) {
      const prior = events.find(event => event.idempotencyKey === command.idempotencyKey);
      if (prior) return { created: false, event: structuredClone(prior) };
      const event = {
        type: command.type, idempotencyKey: command.idempotencyKey,
        actor: command.actor, correlationId: command.correlationId,
        causationId: command.causationId, payload: structuredClone(command.payload)
      };
      events.push(event);
      return { created: true, event: structuredClone(event) };
    },
    async listEvents() { return structuredClone(events); }
  };
  return {
    events,
    adapter: createMissionJournalAgentMessageStore({
      missionStore,
      resolveProjectId: async (id, context) => id === missionId && context?.projectId === projectId ? projectId : null,
    })
  };
}

test('journal adapter appends agent messages as ordinary Mission events', async () => {
  const { adapter, events } = setup();
  const key = `mission-agent-message:${sha256(missionId)}:${sha256(record.messageId)}`;
  const result = await adapter.appendIfAbsent(key, record, { projectId });
  assert.equal(result.inserted, true);
  assert.equal(events.length, 1);
  assert.equal(events[0].type, 'mission.agent_message');
  assert.equal(events[0].actor.kind, 'capability');
  assert.deepEqual(events[0].payload.message, record);
});

test('journal adapter inherits Mission idempotency and rejects key substitution', async () => {
  const { adapter, events } = setup();
  const key = `mission-agent-message:${sha256(missionId)}:${sha256(record.messageId)}`;
  assert.equal((await adapter.appendIfAbsent(key, record, { projectId })).inserted, true);
  assert.equal((await adapter.appendIfAbsent(key, record, { projectId })).inserted, false);
  assert.equal(events.length, 1);
  await assert.rejects(adapter.appendIfAbsent(key + 'x', record, { projectId }), /MISSION_AGENT_JOURNAL_KEY_MISMATCH/);
});

test('journal adapter refuses stale plan bindings and unknown mission lookups', async () => {
  const { adapter } = setup();
  const key = `mission-agent-message:${sha256(missionId)}:${sha256(record.messageId)}`;
  await assert.rejects(
    adapter.appendIfAbsent(key, { ...record, planDigest: 'c'.repeat(64) }, { projectId }),
    /MISSION_AGENT_JOURNAL_MISSION_BINDING_INVALID/
  );
  assert.deepEqual(await adapter.list(`mission-agent-message:${sha256('unknown-mission')}:`, { missionId: 'unknown-mission', projectId }), []);
});

test('Mission reducer accepts a correctly bound collaboration event without changing Mission state', () => {
  const message = { ...recordBody };
  message.messageDigest = sha256(canonicalJson(message));
  const current = {
    missionId, projectId, state: 'executing', version: 2, lastSeq: 2,
    planDigest, messageCount: 0, responseCount: 0, agentRunCount: 0,
    lastAgentRun: null, lastRepairApplication: null, repairVerification: null,
    checkpointId: null, pendingApproval: null, compiledPlan: null,
    capabilityProfileDigest: null, botProfileDigest: null,
    missionExecutionBindingDigest: null, requirementContract: null,
    resumeState: null, waitingReason: null
  };
  const event = {
    schema: 'nyaninja/mission-event/v1', eventId: 'event-003',
    actor: { kind: 'capability', id: 'architect' },
    correlationId: message.correlationId, causationId: null,
    idempotencyKey: 'agent-message-003', missionId, projectId,
    type: 'mission.agent_message', seq: 3, expectedVersion: 2,
    occurredAt: '2026-12-15T12:00:00.000Z', payload: { message }
  };
  const next = reduceMission(current, event);
  assert.equal(next.state, 'executing');
  assert.equal(next.version, 3);
  assert.equal(next.lastEventType, 'mission.agent_message');
  assert.equal(next.messageCount, 0);
  assert.throws(() => reduceMission(current, {
    ...event, payload: { message: { ...message, messageDigest: 'f'.repeat(64) } }
  }), /MISSION_AGENT_MESSAGE_EVENT_DIGEST_INVALID/);
  const unsupported = { ...message, type: 'agent.execute_arbitrary_code' };
  unsupported.messageDigest = sha256(canonicalJson(Object.fromEntries(
    Object.entries(unsupported).filter(([key]) => key !== 'messageDigest')
  )));
  assert.throws(() => reduceMission(current, {
    ...event, payload: { message: unsupported }
  }), /MISSION_AGENT_MESSAGE_EVENT_INVALID/);
});
