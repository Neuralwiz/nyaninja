import test from 'node:test';
import assert from 'node:assert/strict';
import { projectChatAgentActivityFromEvent, projectChatActivityFromEvents } from '../src/runner/chat-activity-projection.mjs';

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
  assert.equal(activity[0].label, 'Bakgrundsuppgift verifierad');
  assert.equal(activity[0].tone, 'success');
  assert.equal(activity[0].details.taskId, 'task-build');
  assert.equal(activity[0].details.runnerJobId, 'runner-job-123');
  assert.equal(activity[0].details.artifactDigest, digest());
  assert.equal(activity[0].details.verificationStatus, 'passed');
  assert.equal(activity[1].label, 'Bakgrundsuppgift klar · verifieringen misslyckades');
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


test('repair diagnosis activity explains whether the tested hypothesis was supported or refuted', () => {
  const evidenceSha256 = digest();
  const projected = projectChatAgentActivityFromEvent({
    type: 'repair.diagnostic_completed',
    status: 'completed',
    kind: 'repeat_boundary_probe',
    hypothesisId: 'boundary_isolation',
    outcome: 'refutes_hypothesis',
    evidenceSha256
  });

  assert.equal(projected.label, 'Testet motsäger den misstänkta felorsaken');
  assert.equal(projected.tone, 'warning');
  assert.equal(projected.details.outcome, 'refutes_hypothesis');
  assert.equal(projected.details.diagnosticKind, 'repeat_boundary_probe');
  assert.equal(projected.details.hypothesisId, 'boundary_isolation');
  assert.equal(projected.details.evidenceSha256, evidenceSha256);
});

test('repair diagnosis semantics survive the durable chat activity projection', () => {
  const evidenceSha256 = digest();
  const activity = projectChatActivityFromEvents([{
    eventId: 'repair-diagnosis',
    type: 'mission.agent_activity',
    occurredAt: '2026-12-19T07:00:00.000Z',
    payload: {
      runId: 'run-current',
      attemptId: 'attempt-current',
      items: [{
        index: 4,
        activityType: 'repair.diagnostic_completed',
        label: 'Testet stöder den misstänkta felorsaken',
        tone: 'warning',
        details: {
          outcome: 'supports_hypothesis',
          hypothesisId: 'runtime_race',
          diagnosticKind: 'bounded_reproduction',
          evidenceSha256
        }
      }]
    }
  }], 120, { runId: 'run-current', attemptId: 'attempt-current' });

  assert.equal(activity.length, 1);
  assert.equal(activity[0].details.outcome, 'supports_hypothesis');
  assert.equal(activity[0].details.hypothesisId, 'runtime_race');
  assert.equal(activity[0].details.diagnosticKind, 'bounded_reproduction');
  assert.equal(activity[0].details.evidenceSha256, evidenceSha256);
});


test('durable repair diagnosis activity preserves immutable experiment and evaluator bindings', () => {
  const evidenceSha256 = digest();
  const experimentSha256 = 'b'.repeat(64);
  const targetDigest = 'c'.repeat(64);
  const evaluatorSha256 = 'd'.repeat(64);
  const activity = projectChatActivityFromEvents([{
    eventId: 'repair-diagnosis-bound',
    type: 'mission.agent_activity',
    occurredAt: '2026-12-19T07:40:00.000Z',
    payload: {
      runId: 'run-current',
      attemptId: 'attempt-current',
      items: [{
        index: 5,
        activityType: 'repair.diagnostic_completed',
        label: 'Testet stöder den misstänkta felorsaken',
        tone: 'warning',
        details: {
          outcome: 'supports_hypothesis',
          hypothesisId: 'runtime_race',
          diagnosticKind: 'bounded_reproduction',
          evidenceSha256,
          experimentSha256,
          targetDigest,
          evaluatorSha256
        }
      }]
    }
  }], 120, { runId: 'run-current', attemptId: 'attempt-current' });

  assert.equal(activity.length, 1);
  assert.equal(activity[0].details.evidenceSha256, evidenceSha256);
  assert.equal(activity[0].details.experimentSha256, experimentSha256);
  assert.equal(activity[0].details.targetDigest, targetDigest);
  assert.equal(activity[0].details.evaluatorSha256, evaluatorSha256);
});

test('owner chat activity keeps redacted terminal output for reload without putting it in the label', () => {
  const projected = projectChatAgentActivityFromEvent({
    type: 'execution.terminal_output',
    command: 'node math.test.mjs',
    stdout: 'All tests passed!\nAuthorization: Bearer super-secret-token\n',
    stderr: '',
    exitCode: 0
  });
  assert.equal(projected.activityType, 'execution.terminal_output');
  assert.equal(projected.label, 'Linux-steget avslutat · exit 0');
  assert.equal(projected.details.command, 'node math.test.mjs');
  assert.match(projected.details.stdout, /All tests passed!/);
  assert.match(projected.details.stdout, /\[redacted\]/);
  assert.doesNotMatch(projected.label, /All tests passed|super-secret-token/);
  assert.doesNotMatch(JSON.stringify(projected), /super-secret-token/);
});
