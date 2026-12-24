import assert from 'node:assert/strict';
import test from 'node:test';
import {
  missionHistoryFromEvents, projectChatMessagesFromEvents, buildProjectMemoryContext,
  selectChatHistoryActivityFilter
} from '../src/runner/project-memory-projection.mjs';

test('mission history projection accepts only durable owner and assistant message events', () => {
  assert.deepEqual(missionHistoryFromEvents([
    { type: 'mission.accepted', payload: { goal: 'Build it' } },
    { type: 'mission.tool_result', payload: { output: 'secret' } },
    { type: 'mission.message_received', payload: { message: 'Continue' } },
    { type: 'mission.assistant_response', payload: { message: 'Verified' } },
    { type: 'mission.message_received', actor: { kind: 'owner', id: 'studio-owner-decision' }, payload: { message: 'Staging', decisionId: 'd_' + 'e'.repeat(32), optionId: 'staging' } }
  ]), [
    { role: 'user', content: 'Build it' },
    { role: 'user', content: 'Continue' },
    { role: 'assistant', content: 'Verified' }
  ]);
});

test('project chat projection keeps owner decisions and hides control answers', () => {
  const decisionId = 'd_' + 'f'.repeat(32);
  const messages = projectChatMessagesFromEvents([
    { eventId: 'u1', type: 'mission.accepted', payload: { goal: 'Publicera' } },
    { eventId: 'a1', type: 'mission.assistant_response', payload: {
      runId: 'run-1', message: 'Välj miljö', status: 'awaiting_input',
      ownerDecisions: [{ decisionId, prompt: 'Vilken miljö?', allowOther: true, options: [
        { id: 'staging', label: 'Staging', recommended: true }, { id: 'prod', label: 'Produktion' }
      ] }]
    } },
    { eventId: 'd1', type: 'mission.message_received', actor: { kind: 'owner', id: 'studio-owner-decision' }, payload: { message: 'Staging', decisionId, optionId: 'staging' } }
  ]);
  assert.deepEqual(messages.map(item => [item.role, item.content]), [['user', 'Publicera'], ['assistant', 'Välj miljö']]);
  assert.equal(messages[1].ownerDecisions[0].decisionId, decisionId);
  assert.equal(messages[1].ownerDecisions[0].options[0].recommended, true);
  const resumed = projectChatMessagesFromEvents([
    { eventId: 'u1', type: 'mission.accepted', payload: { goal: 'Publicera' } },
    { eventId: 's1', type: 'mission.agent_run_started', payload: { runId: 'run-1' } },
    { eventId: 'a1', type: 'mission.assistant_response', payload: {
      runId: 'run-1', message: 'Välj miljö', status: 'awaiting_input',
      ownerDecisions: [{ decisionId, prompt: 'Vilken miljö?', options: [
        { id: 'staging', label: 'Staging', recommended: true }, { id: 'prod', label: 'Produktion' }
      ] }]
    } },
    { eventId: 's2', type: 'mission.agent_run_started', payload: { runId: 'run-1' } },
    { eventId: 'a2', type: 'mission.assistant_response', payload: { runId: 'run-1', message: 'Publicerat i Staging.', status: 'completed', outcomeVerification: 'not_run', deliveryStatus: 'completed_unverified', receiptCount: 2 } }
  ]);
  assert.deepEqual(resumed.map(item => [item.role, item.content, item.status ?? null]), [
    ['user', 'Publicera', null],
    ['assistant', 'Välj miljö', 'awaiting_input'],
    ['assistant', 'Publicerat i Staging.', 'completed']
  ]);
  assert.equal(resumed[2].outcomeVerification, 'not_run');
  assert.equal(resumed[2].deliveryStatus, 'completed_unverified');
  assert.equal(resumed[2].receiptCount, 2);
  assert.equal(resumed[2].runId, 'run-1');
});

test('chat projection restores a failed turn with the same owner-facing delivery text', () => {
  const messages = projectChatMessagesFromEvents([
    { eventId: 'u1', type: 'mission.accepted', payload: { goal: 'Inspect the source' } },
    { eventId: 'a1', type: 'mission.assistant_response', payload: {
      runId: 'run-failed', message: 'Agentkörningen stoppades säkert (XAI_REQUEST_REJECTED). Inga obekräftade åtgärder rapporteras som utförda.',
      status: 'failed', reason: 'XAI_REQUEST_REJECTED', outcomeVerification: 'not_run', receiptCount: 1
    } }
  ]);
  assert.equal(messages[1].status, 'failed');
  assert.equal(messages[1].reason, 'XAI_REQUEST_REJECTED');
  assert.match(messages[1].content, /stoppades säkert/);
  assert.equal(messages[1].outcomeVerification, 'not_run');
});

test('chat projection keeps compact project outcome and turn reason for restore', () => {
  const messages = projectChatMessagesFromEvents([
    { eventId: 'u1', type: 'mission.accepted', payload: { goal: 'Build the app' } },
    { eventId: 'a1', type: 'mission.assistant_response', payload: {
      runId: 'run-build', message: 'The build failed.', status: 'completed',
      reason: 'PROJECT_BUILD_FAILED', outcomeVerification: 'not_run', receiptCount: 3,
      projectOutcome: { status: 'failed', reason: 'PROJECT_BUILD_FAILED', gameRequired: false, artifactPreviewUrl: 'https://example.invalid/secret' }
    } }
  ]);
  assert.equal(messages[1].reason, 'PROJECT_BUILD_FAILED');
  assert.deepEqual(messages[1].projectOutcome, {
    status: 'failed', reason: 'PROJECT_BUILD_FAILED', gameRequired: false
  });
  assert.equal(messages[1].projectOutcome.artifactPreviewUrl, undefined);
});

test('chat history activity binds to the interrupted run instead of a later start', () => {
  const events = [
    { type: 'mission.accepted', payload: { goal: 'Fix the failing test' } },
    { type: 'mission.agent_run_started', payload: { runId: 'run-interrupted', attemptId: 'attempt-1' } },
    { type: 'mission.agent_run_started', payload: { runId: 'run-later', attemptId: 'attempt-2' } }
  ];
  assert.deepEqual(selectChatHistoryActivityFilter(events, {
    pendingRun: { status: 'resume', runId: 'run-interrupted' },
    messages: [{ role: 'user', content: 'Fix the failing test' }]
  }), { runId: 'run-interrupted', attemptId: 'attempt-1' });
  assert.deepEqual(selectChatHistoryActivityFilter(events, {
    pendingRun: null,
    messages: [
      { role: 'user', content: 'Fix the failing test' },
      { role: 'assistant', content: 'Done', runId: 'run-interrupted' }
    ]
  }), { runId: 'run-interrupted', attemptId: 'attempt-1' });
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
