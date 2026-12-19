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


test('replays durable Mission delivery checks and the final verified receipt into the owning chat run', () => {
  const events = [
    {
      eventId: 'delivery-start', type: 'mission.repair_verification_started',
      occurredAt: '2026-12-19T06:00:00.000Z',
      payload: { runId: 'run-current', attemptId: 'attempt-current', attempt: 1, sourceRevision: 42 }
    },
    {
      eventId: 'delivery-browser', type: 'mission.repair_check_recorded',
      occurredAt: '2026-12-19T06:00:03.000Z',
      payload: { runId: 'run-current', attemptId: 'attempt-current', attempt: 1,
        checkId: 'compiled_artifact_browser_run', status: 'passed' }
    },
    {
      eventId: 'delivery-complete', type: 'mission.repair_verification_completed',
      occurredAt: '2026-12-19T06:00:05.000Z',
      payload: {
        runId: 'run-current', attemptId: 'attempt-current', attempt: 1,
        deliveryStatus: 'passed', deliveryDigest: digest(),
        delivery: { artifactDigest: digest(), browserScreenshotDigest: digest() }
      }
    },
    {
      eventId: 'old-delivery', type: 'mission.repair_verification_completed',
      payload: { runId: 'run-old', attemptId: 'attempt-old', deliveryStatus: 'passed', deliveryDigest: digest() }
    }
  ];
  const activity = projectChatActivityFromEvents(events, 120, {
    runId: 'run-current', attemptId: 'attempt-current'
  });
  assert.deepEqual(activity.map(item => item.kind), [
    'repair.verification_started', 'repair.verification_check', 'repair.verification_completed'
  ]);
  assert.equal(activity[1].details.checkId, 'compiled_artifact_browser_run');
  assert.equal(activity[1].tone, 'success');
  assert.equal(activity[2].label, 'Leveransen verifierad · kvitto sparat');
  assert.equal(activity[2].tone, 'success');
  assert.equal(activity[2].details.deliveryDigest, digest());
  assert.equal(activity[2].details.artifactDigest, digest());
  assert.equal(activity[2].details.browserScreenshotDigest, digest());
});
