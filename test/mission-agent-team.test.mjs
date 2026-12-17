import test from 'node:test';
import assert from 'node:assert/strict';
import { createMissionAgentMessageTool } from '../src/core/mission-agent-team.mjs';
import { reduceMission } from '../src/core/mission-state.mjs';

function fixture() {
  const events = [];
  const mission = { projectId: 'project', missionId: 'mission', state: 'executing', compiledPlan: { tasks: [
    { id: 'architect_task', worker: { id: 'architect', version: '1' } },
    { id: 'builder_task', worker: { id: 'builder_a', version: '1' } },
    { id: 'skeptic_task', worker: { id: 'skeptic', version: '1' } }
  ] } };
  const profiles = new Map([
    ['architect', { id: 'architect', status: 'active' }],
    ['builder_a', { id: 'builder_a', status: 'active' }],
    ['skeptic', { id: 'skeptic', status: 'active' }]
  ]);
  const coordinator = {
    async getMission() { return mission; },
    async getBotProfile({ id }) { return profiles.get(id) ?? null; },
    async appendMissionEvent(command) {
      const event = { type: command.type, seq: events.length + 1, payload: structuredClone(command.payload) };
      events.push(event);
      return { created: true, event };
    },
    async listEvents() { return structuredClone(events); }
  };
  return { coordinator, events, mission };
}

test('Mission agent messages are durable, typed, and delivered through the existing event log', async () => {
  const { coordinator, events } = fixture();
  const sent = createMissionAgentMessageTool({
    coordinator, projectId: 'project', missionId: 'mission', agentId: 'architect',
    now: () => '2026-12-17T20:00:00.000Z'
  });
  const result = await sent.execute({
    action: 'send', toAgentId: 'builder_a', threadId: 'plan-1',
    kind: 'proposal', content: 'Use two isolated workspaces from the pinned base SHA.',
    taskId: 'architect_task', evidenceRefs: ['receipt:1']
  }, { idempotencyKey: 'send-1', taskId: 'architect_task' });
  assert.equal(result.status, 'sent');
  assert.equal(events.length, 1);
  assert.equal(events[0].type, 'mission.agent_message_posted');
  assert.equal(events[0].payload.message.fromAgentId, 'architect');
  assert.equal(events[0].payload.message.toAgentId, 'builder_a');
  assert.equal(events[0].payload.message.schema, 'nyaninja/mission-agent-message/v1');
});

test('inbox returns only messages addressed to the agent or team and supports cursors', async () => {
  const { coordinator } = fixture();
  const architect = createMissionAgentMessageTool({ coordinator, projectId: 'project', missionId: 'mission', agentId: 'architect' });
  const builder = createMissionAgentMessageTool({ coordinator, projectId: 'project', missionId: 'mission', agentId: 'builder_a' });
  await architect.execute({ action: 'send', toAgentId: 'builder_a', threadId: 't', kind: 'question', content: 'What did the tests show?', taskId: 'architect_task' });
  await architect.execute({ action: 'send', toAgentId: 'team', threadId: 't', kind: 'status', content: 'Candidate A is ready.', taskId: 'architect_task' });
  const inbox = await builder.execute({ action: 'inbox', afterSeq: 0, limit: 10 });
  assert.equal(inbox.messages.length, 2);
  assert.equal(inbox.nextAfterSeq, 2);
  const next = await builder.execute({ action: 'inbox', afterSeq: 2 });
  assert.equal(next.messages.length, 0);
});

test('multi-task agents can read inbox through the trusted task binding only', async () => {
  const { coordinator, mission } = fixture();
  mission.compiledPlan.tasks.push({
    id: 'architect_review_task',
    worker: { id: 'architect', version: '1' }
  });
  const tool = createMissionAgentMessageTool({
    coordinator, projectId: 'project', missionId: 'mission', agentId: 'architect'
  });

  const inbox = await tool.execute({ action: 'inbox', limit: 10 }, {
    taskId: 'architect_review_task'
  });
  assert.equal(inbox.status, 'ok');

  await assert.rejects(
    () => tool.execute({ action: 'inbox' }),
    /MISSION_AGENT_TASK_BINDING_REQUIRED/
  );
  await assert.rejects(
    () => tool.execute({ action: 'inbox' }, { taskId: 'builder_task' }),
    /MISSION_AGENT_TASK_NOT_ASSIGNED/
  );
});

test('agent cannot spoof sender identity or message to an unknown profile', async () => {
  const { coordinator } = fixture();
  const tool = createMissionAgentMessageTool({ coordinator, projectId: 'project', missionId: 'mission', agentId: 'architect' });
  await assert.rejects(() => tool.execute({
    action: 'send', fromAgentId: 'skeptic', toAgentId: 'builder_a',
    threadId: 't', kind: 'proposal', content: 'spoof'
  }), /MISSION_AGENT_MESSAGE_INVALID/);
  await assert.rejects(() => tool.execute({
    action: 'send', toAgentId: 'ghost', threadId: 't', kind: 'proposal', content: 'hello',
    taskId: 'architect_task'
  }), /MISSION_AGENT_RECIPIENT_NOT_ASSIGNED/);
});

test('registered agents cannot message or read a Mission unless the committed plan assigns them', async () => {
  const { coordinator, mission } = fixture();
  mission.compiledPlan.tasks = mission.compiledPlan.tasks.filter(task => task.worker.id !== 'architect');
  const tool = createMissionAgentMessageTool({ coordinator, projectId: 'project', missionId: 'mission', agentId: 'architect' });
  await assert.rejects(() => tool.execute({
    action: 'send', toAgentId: 'team', threadId: 'unassigned', kind: 'status',
    content: 'I am registered but not assigned.', taskId: 'architect_task'
  }), /MISSION_AGENT_NOT_ASSIGNED/);
  await assert.rejects(() => tool.execute({ action: 'inbox' }), /MISSION_AGENT_NOT_ASSIGNED/);
});

test('agents cannot claim another worker task when sending a Mission message', async () => {
  const { coordinator } = fixture();
  const tool = createMissionAgentMessageTool({ coordinator, projectId: 'project', missionId: 'mission', agentId: 'architect' });
  await assert.rejects(() => tool.execute({
    action: 'send', toAgentId: 'team', threadId: 'wrong-task', kind: 'status',
    content: 'Wrong task identity.', taskId: 'builder_task'
  }), /MISSION_AGENT_TASK_NOT_ASSIGNED/);
});

test('terminal Missions reject new agent messages', async () => {
  const { coordinator, mission } = fixture();
  mission.state = 'completed';
  const tool = createMissionAgentMessageTool({ coordinator, projectId: 'project', missionId: 'mission', agentId: 'architect' });
  await assert.rejects(() => tool.execute({
    action: 'send', toAgentId: 'team', threadId: 't', kind: 'status', content: 'late message'
  }), /MISSION_AGENT_TEAM_TERMINAL/);
});

test('invalid message kinds, control characters, and oversized inbox cursors fail closed', async () => {
  const { coordinator } = fixture();
  const tool = createMissionAgentMessageTool({ coordinator, projectId: 'project', missionId: 'mission', agentId: 'architect' });
  await assert.rejects(() => tool.execute({
    action: 'send', toAgentId: 'team', threadId: 't', kind: 'freeform', content: 'x'
  }), /MISSION_AGENT_MESSAGE_INVALID/);
  await assert.rejects(() => tool.execute({ action: 'inbox', afterSeq: -1 }), /MISSION_AGENT_INBOX_QUERY_INVALID/);
});

test('Mission reducer persists agent message metadata without changing execution state', () => {
  const base = {
    schema: 'nyaninja/mission-event/v1', eventId: 'event-1',
    projectId: 'project', missionId: 'mission', seq: 1, expectedVersion: 0,
    actor: { kind: 'owner', id: 'owner' }, correlationId: 'mission',
    causationId: null, idempotencyKey: 'accepted', occurredAt: '2026-12-17T20:00:00.000Z',
    type: 'mission.accepted', payload: { goal: 'Build a coordinated agent team.' }
  };
  const accepted = reduceMission(null, base);
  const event = {
    ...base, eventId: 'event-2', seq: 2, expectedVersion: 1,
    actor: { kind: 'capability', id: 'architect' },
    type: 'mission.agent_message_posted', idempotencyKey: 'message-1',
    payload: { message: {
      schema: 'nyaninja/mission-agent-message/v1', messageId: 'am_0123456789abcdef0123456789abcdef',
      fromAgentId: 'architect', toAgentId: 'builder_a', threadId: 'thread-1',
      kind: 'challenge', content: 'Please prove both workspaces are isolated.',
      evidenceRefs: ['receipt:1'], createdAt: '2026-12-17T20:01:00.000Z'
    } }
  };
  const assignedMission = { ...accepted, compiledPlan: { tasks: [
    { id: 'architect_task', worker: { id: 'architect', version: '1' } },
    { id: 'builder_task', worker: { id: 'builder_a', version: '1' } }
  ] } };
  event.payload.message.taskId = 'architect_task';
  const next = reduceMission(assignedMission, event);
  assert.equal(next.state, 'accepted');
  assert.equal(next.agentMessageCount, 1);
  assert.equal(next.lastAgentMessage.fromAgentId, 'architect');
  assert.equal(next.lastAgentMessage.toAgentId, 'builder_a');
  assert.equal(Object.hasOwn(next.lastAgentMessage, 'content'), false);
});

test('Mission reducer rejects agent-message sender spoofing', () => {
  const accepted = reduceMission(null, {
    schema: 'nyaninja/mission-event/v1', eventId: 'event-1',
    projectId: 'project', missionId: 'mission', seq: 1, expectedVersion: 0,
    actor: { kind: 'owner', id: 'owner' }, correlationId: 'mission',
    causationId: null, idempotencyKey: 'accepted', occurredAt: '2026-12-17T20:00:00.000Z',
    type: 'mission.accepted', payload: { goal: 'Build a coordinated agent team.' }
  });
  const assignedMission = { ...accepted, compiledPlan: { tasks: [
    { id: 'architect_task', worker: { id: 'architect', version: '1' } },
    { id: 'builder_task', worker: { id: 'builder_a', version: '1' } }
  ] } };
  assert.throws(() => reduceMission(assignedMission, {
    schema: 'nyaninja/mission-event/v1', eventId: 'event-2',
    projectId: 'project', missionId: 'mission', seq: 2, expectedVersion: 1,
    actor: { kind: 'capability', id: 'builder_a' }, correlationId: 'thread-1',
    causationId: null, idempotencyKey: 'message-1', occurredAt: '2026-12-17T20:01:00.000Z',
    type: 'mission.agent_message_posted', payload: { message: {
      schema: 'nyaninja/mission-agent-message/v1', messageId: 'am_0123456789abcdef0123456789abcdef',
      fromAgentId: 'architect', toAgentId: 'builder_a', threadId: 'thread-1',
      kind: 'proposal', content: 'spoof', taskId: 'architect_task', evidenceRefs: [], createdAt: '2026-12-17T20:01:00.000Z'
    } }
  }), /MISSION_AGENT_MESSAGE_ACTOR_MISMATCH/);
});

test('Mission reducer rejects a registered but unassigned sender even if its message is otherwise valid', () => {
  const accepted = reduceMission(null, {
    schema: 'nyaninja/mission-event/v1', eventId: 'event-1',
    projectId: 'project', missionId: 'mission', seq: 1, expectedVersion: 0,
    actor: { kind: 'owner', id: 'owner' }, correlationId: 'mission',
    causationId: null, idempotencyKey: 'accepted', occurredAt: '2026-12-17T20:00:00.000Z',
    type: 'mission.accepted', payload: { goal: 'Build a coordinated agent team.' }
  });
  const assignedMission = { ...accepted, compiledPlan: { tasks: [
    { id: 'builder_task', worker: { id: 'builder_a', version: '1' } }
  ] } };
  assert.throws(() => reduceMission(assignedMission, {
    schema: 'nyaninja/mission-event/v1', eventId: 'event-2',
    projectId: 'project', missionId: 'mission', seq: 2, expectedVersion: 1,
    actor: { kind: 'capability', id: 'architect' }, correlationId: 'thread-1',
    causationId: null, idempotencyKey: 'message-1', occurredAt: '2026-12-17T20:01:00.000Z',
    type: 'mission.agent_message_posted', payload: { message: {
      schema: 'nyaninja/mission-agent-message/v1', messageId: 'am_0123456789abcdef0123456789abcdef',
      fromAgentId: 'architect', toAgentId: 'builder_a', threadId: 'thread-1',
      kind: 'proposal', content: 'I am not assigned to this Mission.',
      taskId: 'architect_task', evidenceRefs: [], createdAt: '2026-12-17T20:01:00.000Z'
    } }
  }), /MISSION_AGENT_SENDER_NOT_ASSIGNED/);
});

test('agent message writes require the active Mission run fence', async () => {
  const { coordinator, events } = fixture();
  const tool = createMissionAgentMessageTool({
    coordinator, projectId: 'project', missionId: 'mission', agentId: 'architect',
    assertMissionRunFence: async () => { throw new Error('MISSION_RUN_FENCE_STALE'); }
  });
  await assert.rejects(() => tool.execute({
    action: 'send', toAgentId: 'team', threadId: 't', kind: 'status', content: 'stale run'
  }), /MISSION_RUN_FENCE_STALE/);
  assert.equal(events.length, 0);
});

test('inbox reports cursor expiry instead of silently skipping messages outside the bounded event window', async () => {
  const { coordinator } = fixture();
  coordinator.listEvents = async () => Array.from({ length: 500 }, (_, index) => ({
    type: 'mission.other_event', seq: index + 101, payload: {}
  }));
  const tool = createMissionAgentMessageTool({ coordinator, projectId: 'project', missionId: 'mission', agentId: 'architect' });
  const result = await tool.execute({ action: 'inbox', afterSeq: 0 });
  assert.equal(result.status, 'cursor_expired');
  assert.equal(result.oldestAvailableSeq, 101);
  assert.deepEqual(result.messages, []);
});

test('inbox preserves chronological order and returns only the next page', async () => {
  const { coordinator } = fixture();
  const architect = createMissionAgentMessageTool({ coordinator, projectId: 'project', missionId: 'mission', agentId: 'architect' });
  const builder = createMissionAgentMessageTool({ coordinator, projectId: 'project', missionId: 'mission', agentId: 'builder_a' });
  for (let index = 1; index <= 3; index += 1) {
    await architect.execute({ action: 'send', toAgentId: 'builder_a', threadId: 'paging', kind: 'status', content: 'message ' + index, taskId: 'architect_task' });
  }
  const first = await builder.execute({ action: 'inbox', limit: 2 });
  assert.deepEqual(first.messages.map(message => message.content), ['message 1', 'message 2']);
  const second = await builder.execute({ action: 'inbox', afterSeq: first.nextAfterSeq, limit: 2 });
  assert.deepEqual(second.messages.map(message => message.content), ['message 3']);
});
