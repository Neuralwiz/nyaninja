import assert from 'node:assert/strict';
import test from 'node:test';
import {
  missionHistoryFromEvents, projectChatMessagesFromEvents, buildProjectMemoryContext
} from '../src/runner/project-memory-projection.mjs';

test('mission history projection accepts only durable owner and assistant message events', () => {
  assert.deepEqual(missionHistoryFromEvents([
    { type: 'mission.accepted', payload: { goal: 'Build it' } },
    { type: 'mission.tool_result', payload: { output: 'secret' } },
    { type: 'mission.message_received', payload: { message: 'Continue' } },
    { type: 'mission.assistant_response', payload: { message: 'Verified' } }
  ]), [
    { role: 'user', content: 'Build it' },
    { role: 'user', content: 'Continue' },
    { role: 'assistant', content: 'Verified' }
  ]);
});

test('project chat projection preserves run anchoring and bounds output', () => {
  const messages = projectChatMessagesFromEvents([
    { eventId: 'u1', type: 'mission.accepted', payload: { goal: 'First' } },
    { eventId: 'r1', type: 'mission.agent_run_started', payload: { runId: 'run-1' } },
    { eventId: 'u2', type: 'mission.message_received', payload: { message: 'Second' } },
    { eventId: 'a1', type: 'mission.assistant_response', payload: { runId: 'run-1', message: 'Answer first', status: 'completed' } },
    { eventId: 'a1', type: 'mission.assistant_response', payload: { runId: 'run-1', message: 'Duplicate' } }
  ]);
  assert.deepEqual(messages.map(x => [x.id, x.role, x.content]), [
    ['u1', 'user', 'First'], ['a1', 'assistant', 'Answer first'], ['u2', 'user', 'Second']
  ]);
  assert.equal(projectChatMessagesFromEvents([
    { eventId: 'long', type: 'mission.accepted', payload: { goal: 'x'.repeat(13000) } }
  ])[0].content.length, 12000);
  assert.equal(projectChatMessagesFromEvents([
    { eventId: 'a', type: 'mission.accepted', payload: { goal: 'A' } },
    { eventId: 'b', type: 'mission.accepted', payload: { goal: 'B' } }
  ], 1)[0].id, 'b');
});

test('project memory projection excludes foreign and current mission data and bounds limits', () => {
  const projectId = 'a'.repeat(32);
  const memory = buildProjectMemoryContext({
    projectId, currentMissionId: 'current',
    missions: [
      { projectId, missionId: 'prior', goal: 'Earlier project goal', state: 'completed', updatedAt: '2026-12-01T00:00:00Z' },
      { projectId, missionId: 'current', goal: 'Current private request', updatedAt: '2026-12-02T00:00:00Z' },
      { projectId: 'foreign', missionId: 'foreign', goal: 'Foreign secret', updatedAt: '2026-12-03T00:00:00Z' }
    ],
    missionEvents: [{
      projectId, missionId: 'prior',
      events: [{ projectId, missionId: 'prior', seq: 1, type: 'mission.accepted', payload: { goal: 'Earlier project goal' } }]
    }],
    workspaceSnapshot: { revision: 3, fileCount: 0, files: [] }
  });
  assert.match(memory.content, /Earlier project goal/);
  assert.match(memory.content, /inventory/);
  assert.doesNotMatch(memory.content, /Current private request|Foreign secret/);
  assert.equal(memory.missionCount, 1);
  assert.equal(buildProjectMemoryContext({ projectId: '../invalid' }), null);
});
