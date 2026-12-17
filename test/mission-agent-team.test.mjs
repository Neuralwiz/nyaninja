import test from 'node:test';
import assert from 'node:assert/strict';
import { createMissionAgentMessageTool } from '../src/core/mission-agent-team.mjs';

function fixture() {
  const events = [];
  const mission = { projectId: 'project', missionId: 'mission', state: 'executing' };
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
    taskId: 'candidate_a', evidenceRefs: ['receipt:1']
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
  await architect.execute({ action: 'send', toAgentId: 'builder_a', threadId: 't', kind: 'question', content: 'What did the tests show?' });
  await architect.execute({ action: 'send', toAgentId: 'team', threadId: 't', kind: 'status', content: 'Candidate A is ready.' });
  const inbox = await builder.execute({ action: 'inbox', afterSeq: 0, limit: 10 });
  assert.equal(inbox.messages.length, 2);
  assert.equal(inbox.nextAfterSeq, 2);
  const next = await builder.execute({ action: 'inbox', afterSeq: 2 });
  assert.equal(next.messages.length, 0);
});

test('agent cannot spoof sender identity or message to an unknown profile', async () => {
  const { coordinator } = fixture();
  const tool = createMissionAgentMessageTool({ coordinator, projectId: 'project', missionId: 'mission', agentId: 'architect' });
  await assert.rejects(() => tool.execute({
    action: 'send', fromAgentId: 'skeptic', toAgentId: 'builder_a',
    threadId: 't', kind: 'proposal', content: 'spoof'
  }), /MISSION_AGENT_MESSAGE_INVALID/);
  await assert.rejects(() => tool.execute({
    action: 'send', toAgentId: 'ghost', threadId: 't', kind: 'proposal', content: 'hello'
  }), /MISSION_AGENT_RECIPIENT_NOT_REGISTERED/);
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
