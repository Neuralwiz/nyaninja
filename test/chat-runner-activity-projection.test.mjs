import test from 'node:test';
import assert from 'node:assert/strict';
import { projectChatActivityFromEvents } from '../src/runner/chat-activity-projection.mjs';

const digest = () => 'a'.repeat(64);

function settlementEvent({
  eventId = 'event-runner-1',
  runId = 'run-current',
  attemptId = 'attempt-current',
  verificationStatus = 'passed',
  taskId = 'task-build'
} = {}) {
  return {
    eventId,
    type: 'mission.task_activity',
    occurredAt: '2026-12-18T12:00:00.000Z',
    payload: {
      activity: 'task_completed',
      taskId,
      planDigest: digest(),
      claimId: 'claim-1234567890123456',
      runnerJobId: 'runner-job-123',
      resultDigest: digest(),
      receiptDigest: digest(),
      artifactDigest: digest(),
      verificationStatus,
      verifierId: 'playwright-verifier',
      evaluatorSha256: digest(),
      evidenceDigest: digest(),
      missionRunFence: { missionId: 'mission-1', runId, attemptId, generation: 4 }
    }
  };
}

test('projects durable Runner task settlements into the matching chat run activity', () => {
  const events = [
    settlementEvent(),
    settlementEvent({ eventId: 'event-runner-failed', verificationStatus: 'failed', taskId: 'task-browser' }),
    { eventId: 'agent-event', type: 'mission.agent_activity', payload: { runId: 'run-current', attemptId: 'attempt-current', items: [] } }
  ];

  const activity = projectChatActivityFromEvents(events, 120, {
    runId: 'run-current',
    attemptId: 'attempt-current'
  });

  assert.equal(activity.length, 2);
  assert.deepEqual(activity.map(item => item.kind), ['mission.task_completed', 'mission.task_completed']);
  assert.equal(activity[0].label, 'Runner-uppgift verifierad');
  assert.equal(activity[0].tone, 'success');
  assert.equal(activity[0].details.taskId, 'task-build');
  assert.equal(activity[0].details.runnerJobId, 'runner-job-123');
  assert.equal(activity[0].details.artifactDigest, digest());
  assert.equal(activity[0].details.verificationStatus, 'passed');
  assert.equal(activity[1].label, 'Runner-uppgift klar · verifieringen misslyckades');
  assert.equal(activity[1].tone, 'error');
});

test('does not mix other run attempts or malformed/non-terminal task activity into the chat view', () => {
  const wrongRun = settlementEvent({ eventId: 'wrong-run', runId: 'run-old' });
  const wrongAttempt = settlementEvent({ eventId: 'wrong-attempt', attemptId: 'attempt-old' });
  const unverified = settlementEvent({ eventId: 'unverified', verificationStatus: 'unknown' });
  const malformed = settlementEvent({ eventId: 'malformed' });
  malformed.payload.resultDigest = 'not-a-digest';
  const unrelated = {
    eventId: 'other-activity',
    type: 'mission.task_activity',
    payload: { activity: 'task_started', missionRunFence: { runId: 'run-current', attemptId: 'attempt-current' } }
  };

  const activity = projectChatActivityFromEvents(
    [wrongRun, wrongAttempt, unverified, malformed, unrelated],
    120,
    { runId: 'run-current', attemptId: 'attempt-current' }
  );

  assert.deepEqual(activity, []);
});
