import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { canonicalJson } from '../src/core/journal.mjs';
import { reduceMission, isMissionTerminal } from '../src/core/mission-state.mjs';

let clock = 0;
const time = () => new Date(Date.UTC(2026, 0, 1, 0, 0, clock++)).toISOString();
function event(current, type, payload = {}) {
  return {
    schema: 'nyaninja/mission-event/v1',
    eventId: 'event-' + (current?.missionId || 'mission-1') + '-' + ((current?.lastSeq || 0) + 1),
    actor: { kind: 'operator', id: 'operator-test' },
    correlationId: 'correlation-' + (current?.missionId || 'mission-1'),
    causationId: null,
    idempotencyKey: null,
    missionId: current?.missionId || 'mission-1',
    projectId: current?.projectId || 'project-1',
    type,
    seq: (current?.lastSeq || 0) + 1,
    expectedVersion: current?.version || 0,
    occurredAt: time(),
    payload
  };
}
function start() {
  return reduceMission(null, event(null, 'mission.accepted', { goal: 'Build a website' }));
}
function compiledPlanFor(missionId = 'mission-1', projectId = 'project-1', requirementIds = [], capabilityId = null) {
  const tasks = [{ id: 'research',
    ...(capabilityId ? { capability: { id: capabilityId, version: '1' } } : {}),
    ...(requirementIds.length ? { requirementIds } : {}) }];
  const canonicalPlan = {
    schema: 'nyaninja/mission-plan/v1',
    missionId,
    projectId,
    maxParallelism: 1,
    tasks
  };
  return {
    ...canonicalPlan,
    topologicalOrder: ['research'],
    planDigest: createHash('sha256').update(canonicalJson(canonicalPlan)).digest('hex')
  };
}
function apply(current, type, payload = {}) {
  if (type === 'mission.plan_committed' && !payload.compiledPlan) {
    const compiledPlan = compiledPlanFor(current.missionId, current.projectId);
    payload = {
      compiledPlan,
      planDigest: compiledPlan.planDigest,
      capabilityProfileDigest: 'a'.repeat(64)
    };
  }
  if (type === 'mission.execution_started' && !payload.planDigest) {
    payload = { planDigest: current.planDigest };
  }
  return reduceMission(current, event(current, type, payload));
}
function planned() {
  let m = start();
  m = apply(m, 'mission.understanding_started');
  return apply(m, 'mission.plan_committed');
}
function plannedRunner() {
  let m = start();
  m = apply(m, 'mission.understanding_started');
  const compiledPlan = compiledPlanFor(m.missionId, m.projectId, [], 'runner.code');
  m = apply(m, 'mission.plan_committed', {
    compiledPlan, planDigest: compiledPlan.planDigest, capabilityProfileDigest: 'a'.repeat(64)
  });
  return apply(m, 'mission.agent_run_started', { runId: 'runner-run', attemptId: 'runner-attempt' });
}

test('mission lifecycle advances only through valid states', () => {
  let m = planned();
  assert.equal(m.state, 'planned');
  m = apply(m, 'mission.execution_started');
  m = apply(m, 'mission.verification_started');
  m = apply(m, 'mission.completed');
  assert.equal(m.state, 'completed');
  assert.equal(isMissionTerminal(m.state), true);
  assert.throws(() => apply(m, 'mission.message_received', { message: 'hello' }), /MISSION_TERMINAL/);
  m = apply(m, 'mission.assistant_response', {
    message: 'The verified Mission answer is stored after completion.',
    runId: 'chat-run-complete',
    status: 'completed'
  });
  assert.equal(m.state, 'completed');
  assert.equal(m.responseCount, 1);
});

test('chat messages append without interrupting an executing mission', () => {
  let m = apply(planned(), 'mission.execution_started');
  const before = m.state;
  m = apply(m, 'mission.message_received', { message: 'What is happening?' });
  assert.equal(m.state, before);
  assert.equal(m.messageCount, 1);
  assert.equal(m.version, 5);
});

test('assistant responses are durable mission events without completing the mission', () => {
  let m = start();
  m = apply(m, 'mission.understanding_started');
  m = apply(m, 'mission.message_received', { message: 'Add a boss fight.' });
  m = apply(m, 'mission.assistant_response', {
    message: 'I will first define the boss encounter and its attack phases.',
    runId: 'chat-run-1',
    status: 'completed'
  });
  assert.equal(m.state, 'understanding');
  assert.equal(m.messageCount, 1);
  assert.equal(m.responseCount, 1);
  assert.equal(m.lastEventType, 'mission.assistant_response');
});

test('assistant response event rejects missing run identity or unsupported status', () => {
  const m = apply(start(), 'mission.understanding_started');
  assert.throws(() => apply(m, 'mission.assistant_response', {
    message: 'Response without run identity',
    status: 'completed'
  }), /MISSION_PAYLOAD_RUNID_INVALID/);
  assert.throws(() => apply(m, 'mission.assistant_response', {
    message: 'Response with unknown outcome',
    runId: 'chat-run-2',
    status: 'verified'
  }), /MISSION_RESPONSE_STATUS_INVALID/);
  const failed = apply(m, 'mission.assistant_response', {
    message: 'Agentkörningen stoppades säkert.',
    runId: 'chat-run-failed',
    status: 'failed'
  });
  assert.equal(failed.responseCount, 1);
  const cancelled = apply(failed, 'mission.assistant_response', {
    message: 'Körningen avbröts.',
    runId: 'chat-run-cancelled',
    status: 'cancelled'
  });
  assert.equal(cancelled.responseCount, 2);
});

test('pause and resume preserve the prior mission state', () => {
  let m = apply(planned(), 'mission.execution_started');
  m = apply(m, 'mission.pause_requested');
  assert.equal(m.state, 'paused');
  m = apply(m, 'mission.resume_requested');
  assert.equal(m.state, 'executing');
});

test('approval grant resumes only after a permit reference is supplied', () => {
  let m = apply(planned(), 'mission.approval_required', { reason: 'Production publish' });
  assert.equal(m.state, 'waiting_for_approval');
  assert.throws(() => apply(m, 'mission.approval_granted', {}), /PERMITID/);
  m = apply(m, 'mission.approval_granted', { permitId: 'permit-123' });
  assert.equal(m.state, 'planned');
});

test('mission projection retains exact pending approval identity and clears only its matching permit', () => {
  let m = planned();
  m = apply(m, 'mission.approval_required', {
    reason: 'Production publish',
    permitId: 'permit-123',
    taskId: 'publish',
    actionDigest: 'b'.repeat(64),
    planDigest: m.planDigest,
    expiresAt: '2026-01-02T00:00:00.000Z',
    toolName: 'publish_site'
  });
  assert.equal(m.state, 'waiting_for_approval');
  assert.deepEqual(m.pendingApproval, {
    permitId: 'permit-123',
    taskId: 'publish',
    actionDigest: 'b'.repeat(64),
    planDigest: m.planDigest,
    toolName: 'publish_site',
    expiresAt: '2026-01-02T00:00:00.000Z'
  });
  assert.throws(() => apply(m, 'mission.approval_granted', { permitId: 'another-permit' }), /PERMIT_MISMATCH/);
  m = apply(m, 'mission.approval_granted', { permitId: 'permit-123' });
  assert.equal(m.pendingApproval, null);
  assert.equal(m.state, 'planned');
});

test('approval denial pauses and does not resume the protected action', () => {
  let m = apply(planned(), 'mission.approval_required', { reason: 'Production publish' });
  m = apply(m, 'mission.approval_denied', { reason: 'Owner denied' });
  assert.equal(m.state, 'paused');
  m = apply(m, 'mission.resume_requested');
  assert.equal(m.state, 'planned');
});

test('optimistic version and sequence checks reject stale concurrent events', () => {
  const m = start();
  const stale = { ...event(m, 'mission.understanding_started'), expectedVersion: 0 };
  assert.throws(() => reduceMission(m, stale), /MISSION_VERSION_CONFLICT/);
  const gap = { ...event(m, 'mission.understanding_started'), seq: 4 };
  assert.throws(() => reduceMission(m, gap), /MISSION_SEQUENCE_CONFLICT/);
});

test('ambiguous execution enters reconciliation rather than blind replay', () => {
  let m = apply(planned(), 'mission.execution_started');
  m = apply(m, 'mission.reconciliation_required', { reason: 'Worker lost after tool start' });
  assert.equal(m.state, 'needs_reconciliation');
  m = apply(m, 'mission.reconciled', { resolvedState: 'paused' });
  assert.equal(m.state, 'paused');
});

test('mission cannot be created without its accepted event', () => {
  assert.throws(() => reduceMission(null, event(null, 'mission.execution_started')), /MISSION_MUST_START_WITH_ACCEPTED/);
});

test('waiting for input resumes only after an explicit satisfaction event', () => {
  let m = apply(planned(), 'mission.input_required', { reason: 'Need API credentials configured by owner' });
  assert.equal(m.state, 'waiting_for_input');
  m = apply(m, 'mission.message_received', { message: 'Here is context, but not the requested secret.' });
  assert.equal(m.state, 'waiting_for_input');
  m = apply(m, 'mission.input_satisfied', { messageId: 'message-7' });
  assert.equal(m.state, 'planned');
});

test('pausing while awaiting approval cannot bypass the approval gate', () => {
  let m = apply(planned(), 'mission.approval_required', { reason: 'External publish' });
  m = apply(m, 'mission.pause_requested');
  assert.equal(m.state, 'paused');
  m = apply(m, 'mission.resume_requested');
  assert.equal(m.state, 'waiting_for_approval');
});

test('plan commit requires a digest-bound compiled plan for this exact mission and project', () => {
  let m = start();
  m = apply(m, 'mission.understanding_started');
  assert.throws(() => reduceMission(m, event(m, 'mission.plan_committed', {})), /MISSION_COMPILED_PLAN_INVALID/);
  const wrongIdentity = compiledPlanFor('another-mission', m.projectId);
  assert.throws(() => reduceMission(m, event(m, 'mission.plan_committed', {
    compiledPlan: wrongIdentity,
    planDigest: wrongIdentity.planDigest,
    capabilityProfileDigest: 'a'.repeat(64)
  })), /MISSION_COMPILED_PLAN_INVALID/);
  const compiledPlan = compiledPlanFor(m.missionId, m.projectId);
  assert.throws(() => apply(m, 'mission.plan_committed', {
    compiledPlan,
    planDigest: 'b'.repeat(64),
    capabilityProfileDigest: 'a'.repeat(64)
  }), /MISSION_PLAN_DIGEST_MISMATCH/);
  const committed = apply(m, 'mission.plan_committed', {
    compiledPlan,
    planDigest: compiledPlan.planDigest,
    capabilityProfileDigest: 'a'.repeat(64)
  });
  assert.equal(committed.planDigest, compiledPlan.planDigest);
  assert.equal(committed.botProfileDigest, null, 'legacy commits without bot profiles remain readable');
  const botBound = apply(m, 'mission.plan_committed', {
    compiledPlan,
    planDigest: compiledPlan.planDigest,
    capabilityProfileDigest: 'a'.repeat(64),
    botProfileDigest: 'b'.repeat(64)
  });
  assert.equal(botBound.botProfileDigest, 'b'.repeat(64));
  assert.equal(committed.state, 'planned');
});

test('execution cannot start without the exact committed plan digest', () => {
  let m = planned();
  assert.throws(() => apply(m, 'mission.execution_started', { planDigest: 'b'.repeat(64) }),
    /MISSION_EXECUTION_PLAN_DIGEST_MISMATCH/);
  m = apply(m, 'mission.execution_started', { planDigest: m.planDigest });
  assert.equal(m.state, 'executing');
});


test('chat agent run lifecycle is recorded without pretending the mission was executed or verified', () => {
  let m = start();
  m = apply(m, 'mission.understanding_started');
  m = apply(m, 'mission.agent_run_started', { runId: 'chat-run-42' });
  assert.equal(m.state, 'understanding');
  assert.equal(m.agentRunCount, 1);
  assert.deepEqual(m.lastAgentRun, {
    runId: 'chat-run-42', status: 'running', receiptCount: 0, receiptDigest: null
  });
  m = apply(m, 'mission.agent_run_completed', {
    runId: 'chat-run-42', status: 'completed_with_caveat',
    receiptCount: 3, receiptDigest: 'a'.repeat(64)
  });
  assert.equal(m.state, 'understanding');
  assert.equal(m.agentRunCount, 1);
  assert.deepEqual(m.lastAgentRun, {
    runId: 'chat-run-42', status: 'completed_with_caveat',
    receiptCount: 3, receiptDigest: 'a'.repeat(64)
  });
});

test('durable agent activity is ordered, attempt-bound and does not advance mission state', () => {
  let m = start();
  m = apply(m, 'mission.understanding_started');
  m = apply(m, 'mission.agent_run_started', { runId: 'chat-run-44', attemptId: 'attempt-44' });
  const stateBeforeActivity = m.state;
  m = apply(m, 'mission.agent_activity', {
    runId: 'chat-run-44',
    attemptId: 'attempt-44',
    firstActivityIndex: 1,
    lastActivityIndex: 3,
    items: [
      { index: 1, activityType: 'agent.model_started', label: 'Grok analyserar nästa steg', tone: 'working', details: { step: 1 } },
      { index: 2, activityType: 'agent.tool_started', label: 'Startar verktyg: search_web', tone: 'working', details: { toolName: 'search_web' } },
      { index: 3, activityType: 'project.memory_loaded', label: 'Projektminne laddat · 2 tidigare sessioner · historikindex fylls fortfarande på', tone: 'warning', details: { missionCount: 2, messageCount: 5, revision: 17, fileCount: 3, memoryBackfillComplete: false } }
    ]
  });
  assert.equal(m.state, stateBeforeActivity);
  assert.equal(m.lastAgentRun.activityCount, 3);
  assert.equal(m.version, 4);

  m = apply(m, 'mission.agent_run_completed', {
    runId: 'chat-run-44', attemptId: 'attempt-44', status: 'completed',
    receiptCount: 1, receiptDigest: 'a'.repeat(64)
  });
  assert.equal(m.lastAgentRun.activityCount, 3);
  assert.equal(m.lastAgentRun.attemptId, 'attempt-44');
});

test('mission activity durably accepts bounded gameplay mechanics and asset audit evidence', () => {
  let m = start();
  m = apply(m, 'mission.understanding_started');
  m = apply(m, 'mission.agent_run_started', { runId: 'game-run-1', attemptId: 'game-attempt-1' });
  const result = apply(m, 'mission.agent_activity', {
    runId: 'game-run-1',
    attemptId: 'game-attempt-1',
    firstActivityIndex: 1,
    lastActivityIndex: 2,
    items: [
      {
        index: 1,
        activityType: 'gameplay.probe_completed',
        label: 'Gameplay-kontrakt verifierad',
        tone: 'success',
        details: {
          artifactDigest: 'a'.repeat(64),
          verification: 'passed',
          visualFrameChanged: true,
          mechanicResults: [
            { mechanic: 'movement', status: 'passed', reason: null },
            { mechanic: 'restart', status: 'passed', reason: null }
          ]
        }
      },
      {
        index: 2,
        activityType: 'build.project_asset_audit_completed',
        label: 'Spelassets verifierade',
        tone: 'success',
        details: {
          artifactDigest: 'a'.repeat(64),
          assetAudit: {
            status: 'verified', checked: 8, verified: 8, failed: 0,
            omittedCount: 0, missingReferenceCount: 0, unboundCount: 0,
            gameObjectNotFoundCount: 0, unreferencedCount: 0,
            invalidAnimationBindingCount: 0, missingFromBuildCount: 0,
            browserLoadFailureCount: 0
          }
        }
      }
    ]
  });
  assert.equal(result.state, 'understanding');
  assert.equal(result.lastAgentRun.activityCount, 2);
  assert.throws(() => apply(m, 'mission.agent_activity', {
    runId: 'game-run-1', attemptId: 'game-attempt-1',
    firstActivityIndex: 1, lastActivityIndex: 1,
    items: [{
      index: 1, activityType: 'gameplay.probe_completed', label: 'Bad mechanic evidence',
      tone: 'success', details: { mechanicResults: [{ mechanic: 'teleport', status: 'passed' }] }
    }]
  }), /MISSION_ACTIVITY_DETAIL_INVALID/);
  assert.throws(() => apply(m, 'mission.agent_activity', {
    runId: 'game-run-1', attemptId: 'game-attempt-1',
    firstActivityIndex: 1, lastActivityIndex: 1,
    items: [{
      index: 1, activityType: 'build.project_asset_audit_completed', label: 'Bad asset evidence',
      tone: 'success', details: { assetAudit: { status: 'verified', checked: -1 } }
    }]
  }), /MISSION_ACTIVITY_DETAIL_INVALID/);
});

test('mission activity rejects malformed build artifact provenance digests', () => {
  let m = start();
  m = apply(m, 'mission.understanding_started');
  m = apply(m, 'mission.agent_run_started', { runId: 'artifact-run-1', attemptId: 'artifact-attempt-1' });
  assert.throws(() => apply(m, 'mission.agent_activity', {
    runId: 'artifact-run-1', attemptId: 'artifact-attempt-1',
    firstActivityIndex: 1, lastActivityIndex: 1,
    items: [{
      index: 1, activityType: 'build.artifact_evidence_recorded',
      label: 'Build evidence', tone: 'success',
      details: {
        revision: '7',
        planDigest: 'a'.repeat(64),
        artifactDigest: 'b'.repeat(64),
        artifactEvidenceDigest: 'not-a-digest',
        artifactStatus: 'captured',
        browserStatus: 'inspected',
        status: 'commands_passed'
      }
    }]
  }), /MISSION_ACTIVITY_DETAIL_INVALID/);
});

test('agent activity rejects an old attempt, sequence gaps and writes after completion', () => {
  let m = start();
  m = apply(m, 'mission.understanding_started');
  m = apply(m, 'mission.agent_run_started', { runId: 'chat-run-45', attemptId: 'attempt-current' });
  const batch = {
    runId: 'chat-run-45', firstActivityIndex: 1, lastActivityIndex: 1,
    items: [{ index: 1, activityType: 'agent.step_started', label: 'Nästa steg', tone: 'working', details: {} }]
  };
  assert.throws(() => apply(m, 'mission.agent_activity', { ...batch, attemptId: 'attempt-old' }), /MISSION_ACTIVITY_RUN_MISMATCH/);
  assert.throws(() => apply(m, 'mission.agent_activity', { ...batch, attemptId: 'attempt-current', firstActivityIndex: 2, lastActivityIndex: 2 }), /MISSION_ACTIVITY_SEQUENCE_INVALID/);
  assert.throws(() => apply(m, 'mission.agent_activity', {
    ...batch, attemptId: 'attempt-current',
    items: [{ index: 1, activityType: 'execution.terminal_output', label: 'Command finished', tone: 'success', details: { stdout: 'x'.repeat(8001) } }]
  }), /MISSION_ACTIVITY_DETAIL_INVALID/);
  m = apply(m, 'mission.agent_activity', {
    ...batch, attemptId: 'attempt-current',
    items: [{ index: 1, activityType: 'execution.terminal_output', label: 'Command finished', tone: 'success', details: { command: 'node math.test.mjs', stdout: 'All tests passed!\n', exitCode: 0 } }]
  });
  m = apply(m, 'mission.agent_run_completed', {
    runId: 'chat-run-45', attemptId: 'attempt-current', status: 'completed',
    receiptCount: 0, receiptDigest: 'b'.repeat(64)
  });
  assert.throws(() => apply(m, 'mission.agent_activity', {
    ...batch, attemptId: 'attempt-current', firstActivityIndex: 2, lastActivityIndex: 2,
    items: [{ index: 2, activityType: 'agent.step_started', label: 'Late event', tone: 'working', details: {} }]
  }), /MISSION_ACTIVITY_RUN_MISMATCH/);
});

test('agent activity keeps bounded cost and diagnosis details instead of dropping the step log', () => {
  let m = start();
  m = apply(m, 'mission.understanding_started');
  m = apply(m, 'mission.agent_run_started', { runId: 'chat-run-cost', attemptId: 'attempt-cost' });
  m = apply(m, 'mission.agent_activity', {
    runId: 'chat-run-cost', attemptId: 'attempt-cost',
    firstActivityIndex: 1, lastActivityIndex: 1,
    items: [{
      index: 1, activityType: 'agent.model_completed', label: 'Modellsteget är klart', tone: 'success',
      details: {
        costUsd: 0.023, costSource: 'provider',
        hypothesisId: 'boundary_isolation', diagnosticKind: 'repeat_boundary_probe',
        outcome: 'refutes_hypothesis', evidenceSha256: 'a'.repeat(64),
        subject: 'Askvakt'
      }
    }]
  });
  assert.equal(m.lastAgentRun.activityCount, 1);
  assert.throws(() => apply(m, 'mission.agent_activity', {
    runId: 'chat-run-cost', attemptId: 'attempt-cost',
    firstActivityIndex: 2, lastActivityIndex: 2,
    items: [{ index: 2, activityType: 'agent.model_completed', label: 'Bad cost', tone: 'success', details: { costUsd: -1 } }]
  }), /MISSION_ACTIVITY_DETAIL_INVALID/);
});

test('agent run completion rejects invalid receipt evidence and unrecognized status', () => {
  const m = apply(apply(start(), 'mission.understanding_started'), 'mission.agent_run_started', { runId: 'chat-run-43' });
  assert.throws(() => apply(m, 'mission.agent_run_completed', {
    runId: 'chat-run-43', status: 'verified', receiptCount: 0, receiptDigest: 'a'.repeat(64)
  }), /MISSION_AGENT_RUN_STATUS_INVALID/);
  assert.throws(() => apply(m, 'mission.agent_run_completed', {
    runId: 'chat-run-43', status: 'failed', receiptCount: -1, receiptDigest: 'a'.repeat(64)
  }), /MISSION_AGENT_RUN_RECEIPT_COUNT_INVALID/);
  assert.throws(() => apply(m, 'mission.agent_run_completed', {
    runId: 'chat-run-43', status: 'failed', receiptCount: 0, receiptDigest: 'bad'
  }), /MISSION_AGENT_RUN_RECEIPT_DIGEST_INVALID/);
});


test('mission journal stores bounded adaptive game quality decisions with their evidence references', () => {
  let m = start();
  m = apply(m, 'mission.understanding_started');
  m = apply(m, 'mission.agent_run_started', { runId: 'game-quality-run', attemptId: 'game-quality-attempt' });
  const gameQualityDecision = {
    schema: 'nyaninja/game-quality-decision/v1',
    status: 'action_selected',
    selected: {
      id: 'repair.mobile-contrast', objectiveId: 'visual.mobile-readability',
      type: 'repair', tool: 'workspace_edit_file', relativePriority: 1.82,
      evidenceRefs: ['browser:artifact:phone:frame-04']
    },
    missingEvidence: ['gameplay.progression'],
    objectiveStates: [{
      id: 'visual.mobile-readability', status: 'failed', importance: 1,
      evidenceCount: 1, evidenceRefs: ['browser:artifact:phone:frame-04']
    }],
    rankedActions: [{
      id: 'repair.mobile-contrast', objectiveId: 'visual.mobile-readability',
      type: 'repair', tool: 'workspace_edit_file', relativePriority: 1.82, blocked: false
    }]
  };
  m = apply(m, 'mission.agent_activity', {
    runId: 'game-quality-run', attemptId: 'game-quality-attempt',
    firstActivityIndex: 1, lastActivityIndex: 1,
    items: [{
      index: 1, activityType: 'gameplay.quality_decision_recorded',
      label: 'Kvalitetsledaren valde nästa förbättring · repair.mobile-contrast',
      tone: 'success', details: { gameQualityDecision }
    }]
  });
  assert.equal(m.lastAgentRun.activityCount, 1);
  assert.throws(() => apply(m, 'mission.agent_activity', {
    runId: 'game-quality-run', attemptId: 'game-quality-attempt',
    firstActivityIndex: 2, lastActivityIndex: 2,
    items: [{
      index: 2, activityType: 'gameplay.quality_decision_recorded',
      label: 'Ogiltigt kvalitetsbeslut', tone: 'success',
      details: { gameQualityDecision: { ...gameQualityDecision, status: 'certified' } }
    }]
  }), /MISSION_ACTIVITY_DETAIL_INVALID/);
});


test('repair progress classifications are accepted as durable Mission activity', () => {
  let m = start();
  m = apply(m, 'mission.understanding_started');
  m = apply(m, 'mission.agent_run_started', { runId: 'repair-run-1', attemptId: 'repair-attempt-1' });
  m = apply(m, 'mission.agent_activity', {
    runId: 'repair-run-1', attemptId: 'repair-attempt-1',
    firstActivityIndex: 1, lastActivityIndex: 2,
    items: [
      {
        index: 1, activityType: 'repair.progress_classified',
        label: 'Repair bedömer framsteg: PROGRESSED', tone: 'working',
        details: { attempt: 1, transition: 'PROGRESSED', progressed: true, repeated: false }
      },
      {
        index: 2, activityType: 'repair.retry_scheduled',
        label: 'Nytt reparationsförsök planerat', tone: 'working',
        details: { attempt: 1, nextAttempt: 2 }
      }
    ]
  });
  assert.equal(m.lastAgentRun.activityCount, 2);
  assert.equal(m.state, 'understanding');
  assert.throws(() => apply(m, 'mission.agent_activity', {
    runId: 'repair-run-1', attemptId: 'repair-attempt-1',
    firstActivityIndex: 3, lastActivityIndex: 3,
    items: [{
      index: 3, activityType: 'repair.progress_classified',
      label: 'Bad transition', tone: 'working',
      details: { transition: 'GUESSED', progressed: true, repeated: false }
    }]
  }), /MISSION_ACTIVITY_DETAIL_INVALID/);
});


test('task activity is append-only Mission evidence and may arrive after terminal completion', () => {
  let m = planned();
  m = apply(m, 'mission.execution_started');
  m = apply(m, 'mission.verification_started');
  m = apply(m, 'mission.completed');
  const terminalVersion = m.version;
  m = apply(m, 'mission.task_activity', {
    taskId: 'research', activity: 'task_completed',
    planDigest: m.planDigest, claimId: 'claim-1',
    resultDigest: 'a'.repeat(64), verificationStatus: 'passed'
  });
  assert.equal(m.state, 'completed');
  assert.equal(m.version, terminalVersion + 1);
  assert.equal(m.lastEventType, 'mission.task_activity');
  assert.throws(() => apply(m, 'mission.task_activity', {
    taskId: 'research', activity: 'task_completed',
    planDigest: 'b'.repeat(64), claimId: 'claim-1',
    resultDigest: 'a'.repeat(64), verificationStatus: 'passed'
  }), /MISSION_TASK_ACTIVITY_IDENTITY_INVALID/);
  assert.throws(() => apply(m, 'mission.task_activity', {
    taskId: 'research', activity: 'task_completed',
    planDigest: m.planDigest, claimId: 'claim-1',
    resultDigest: 'a'.repeat(64), verificationStatus: 'passed',
    result: { private: 'must-not-be-persisted' }
  }), /MISSION_TASK_ACTIVITY_FIELD_UNSUPPORTED/);
});

 
test('Runner Mission evidence identity binds source, artifact, verifier, claim and exact fence', () => {
  const m = planned();
  const identity = {
    schema: 'nyaninja/runner-mission-evidence/v1',
    projectId: m.projectId,
    missionId: m.missionId,
    runId: 'run-1',
    taskId: 'research',
    planDigest: m.planDigest,
    claimId: 'claim-1234567890123456',
    runnerJobId: 'a'.repeat(32),
    sourceCommitSha: 'b'.repeat(40),
    payloadDigest: 'c'.repeat(64),
    resultDigest: 'd'.repeat(64),
    receiptDigest: 'e'.repeat(64),
    artifactDigest: 'f'.repeat(64),
    evaluatorId: 'frozen-evaluator',
    evaluatorSha256: '1'.repeat(64),
    verifierId: 'independent-verifier',
    evidenceDigest: '2'.repeat(64),
    verificationStatus: 'passed',
    missionRunFence: { missionId: m.missionId, runId: 'run-1', attemptId: 'attempt-1', generation: 4 },
    attestationRequired: false,
    verifierProfileDigest: null,
    implementationSha256: null,
    environmentSha256: null,
    challengeDigest: null,
    attestationDigest: null
  };
  const payload = {
    activity: 'task_completed',
    evidenceSchema: identity.schema,
    evidenceId: 'runner_ev_' + createHash('sha256').update(canonicalJson(identity)).digest('hex'),
    taskId: identity.taskId,
    planDigest: identity.planDigest,
    claimId: identity.claimId,
    runnerJobId: identity.runnerJobId,
    runId: identity.runId,
    sourceCommitSha: identity.sourceCommitSha,
    payloadDigest: identity.payloadDigest,
    resultDigest: identity.resultDigest,
    receiptDigest: identity.receiptDigest,
    artifactDigest: identity.artifactDigest,
    missionRunFence: identity.missionRunFence,
    verificationStatus: identity.verificationStatus,
    verifierId: identity.verifierId,
    evaluatorId: identity.evaluatorId,
    evaluatorSha256: identity.evaluatorSha256,
    evidenceDigest: identity.evidenceDigest,
    attestationRequired: false,
    verifierProfileDigest: null,
    implementationSha256: null,
    environmentSha256: null,
    challengeDigest: null,
    attestationDigest: null
  };
  const accepted = apply(m, 'mission.task_activity', payload);
  assert.equal(accepted.lastEventType, 'mission.task_activity');
  assert.throws(() => apply(m, 'mission.task_activity', {
    ...payload, receiptDigest: '9'.repeat(64)
  }), /MISSION_TASK_EVIDENCE_ID_MISMATCH/);
  assert.throws(() => apply(m, 'mission.task_activity', {
    ...payload, missionRunFence: { ...identity.missionRunFence, generation: 3 }
  }), /MISSION_TASK_EVIDENCE_ID_MISMATCH/);
  assert.throws(() => apply(m, 'mission.task_activity', {
    ...payload, missionRunFence: { ...identity.missionRunFence, runId: 'other-run' }
  }), /MISSION_TASK_EVIDENCE_FENCE_INVALID/);
  assert.throws(() => apply(m, 'mission.task_activity', {
    taskId: 'research', activity: 'task_completed', planDigest: m.planDigest,
    claimId: 'claim-1234567890123456', resultDigest: 'd'.repeat(64),
    verificationStatus: 'passed', sourceCommitSha: identity.sourceCommitSha
  }), /MISSION_TASK_EVIDENCE_BINDING_INVALID/);
});

test('applied repair and its verification requirement are accepted as correlated Mission evidence', () => {
  let m = start();
  const actionDigest = 'a'.repeat(64), capsuleSha256 = 'b'.repeat(64);
  m = apply(m, 'mission.repair_candidate_applied', {
    permitId: 'permit-repair-1', actionDigest, candidateId: 'candidate-1',
    capsuleSha256, baselineSha256: 'c'.repeat(64), previousRevision: 4, revision: 5,
    appliedAt: '2026-01-01T00:00:00.000Z',
    files: [{ path: 'src/app.mjs', previousSha256: 'd'.repeat(64), sha256: 'e'.repeat(64), version: 1, revision: 5 }]
  });
  assert.equal(m.state, 'accepted');
  assert.equal(m.lastRepairApplication.revision, 5);
  assert.equal(m.repairVerification, null);
  m = apply(m, 'mission.repair_verification_required', {
    actionDigest, capsuleSha256, sourceRevision: 5,
    requiredChecks: ['project_build', 'compiled_artifact_browser_run', 'independent_verifier'],
    status: 'awaiting_verification'
  });
  assert.equal(m.state, 'accepted');
  assert.equal(m.repairVerification.status, 'awaiting_verification');
  assert.equal(m.repairVerification.sourceRevision, 5);
});

test('repair verification requirement rejects mismatched application evidence and unsafe paths', () => {
  const actionDigest = 'a'.repeat(64), capsuleSha256 = 'b'.repeat(64);
  let m = apply(start(), 'mission.repair_candidate_applied', {
    permitId: 'permit-repair-2', actionDigest, candidateId: 'candidate-2',
    capsuleSha256, baselineSha256: 'c'.repeat(64), previousRevision: 2, revision: 3,
    files: [{ path: 'src/app.mjs', previousSha256: null, sha256: 'd'.repeat(64), version: 1, revision: 3 }]
  });
  assert.throws(() => apply(m, 'mission.repair_verification_required', {
    actionDigest: 'f'.repeat(64), capsuleSha256, sourceRevision: 3,
    requiredChecks: ['project_build', 'compiled_artifact_browser_run', 'independent_verifier'], status: 'awaiting_verification'
  }), /MISSION_REPAIR_VERIFICATION_BINDING_INVALID/);
  assert.throws(() => apply(m, 'mission.repair_verification_required', {
    actionDigest, capsuleSha256, sourceRevision: 4,
    requiredChecks: ['project_build', 'compiled_artifact_browser_run', 'independent_verifier'], status: 'awaiting_verification'
  }), /MISSION_REPAIR_VERIFICATION_BINDING_INVALID/);
  assert.throws(() => apply(m, 'mission.repair_candidate_applied', {
    permitId: 'permit-repair-3', actionDigest: '1'.repeat(64), candidateId: 'candidate-3',
    capsuleSha256, baselineSha256: 'c'.repeat(64), previousRevision: 2, revision: 3,
    files: [{ path: '../escape.mjs', previousSha256: null, sha256: 'd'.repeat(64), version: 1, revision: 3 }]
  }), /MISSION_REPAIR_APPLICATION_FILE_INVALID/);
  assert.throws(() => apply(m, 'mission.repair_candidate_applied', {
    permitId: 'permit-repair-4', actionDigest: '2'.repeat(64), candidateId: 'candidate-4',
    capsuleSha256, baselineSha256: 'c'.repeat(64), previousRevision: 2, revision: 3,
    files: [{ path: 'src\\\\app.mjs', previousSha256: null, sha256: 'd'.repeat(64), version: 1, revision: 3 }]
  }), /MISSION_REPAIR_APPLICATION_FILE_INVALID/);
});

test('repair verification lifecycle records snapshot-bound checks and only accepts a complete independent pass', () => {
  const actionDigest = 'a'.repeat(64), capsuleSha256 = 'b'.repeat(64);
  let m = apply(start(), 'mission.repair_candidate_applied', {
    permitId: 'permit-verification-1', actionDigest, candidateId: 'candidate-verification-1',
    capsuleSha256, baselineSha256: 'c'.repeat(64), previousRevision: 4, revision: 5,
    files: [{ path: 'src/app.mjs', previousSha256: 'd'.repeat(64), sha256: 'e'.repeat(64), version: 1, revision: 5 }]
  });
  m = apply(m, 'mission.repair_verification_required', {
    actionDigest, capsuleSha256, sourceRevision: 5,
    requiredChecks: ['project_build', 'compiled_artifact_browser_run', 'independent_verifier'],
    status: 'awaiting_verification'
  });
  assert.equal(m.repairVerification.status, 'awaiting_verification');
  assert.deepEqual(m.repairVerification.checks.map(check => check.status), ['not_run', 'not_run', 'not_run']);

  const snapshotDigest = 'f'.repeat(64);
  m = apply(m, 'mission.repair_verification_started', {
    actionDigest, capsuleSha256, sourceRevision: 5, snapshotDigest, attempt: 1
  });
  assert.equal(m.repairVerification.status, 'running');
  assert.equal(m.repairVerification.snapshotDigest, snapshotDigest);
  assert.throws(() => apply(m, 'mission.repair_verification_completed', {
    actionDigest, capsuleSha256, evidenceDigest: '9'.repeat(64), status: 'passed'
  }), /MISSION_REPAIR_VERIFICATION_COMPLETION_INVALID/);
  assert.throws(() => apply(m, 'mission.repair_check_recorded', {
    actionDigest, capsuleSha256, checkId: 'project_build', attempt: 1,
    workspaceRevision: 6, status: 'passed', evidenceDigest: '1'.repeat(64)
  }), /MISSION_REPAIR_CHECK_EVIDENCE_INVALID/);
  assert.throws(() => apply(m, 'mission.repair_check_recorded', {
    actionDigest, capsuleSha256, checkId: 'project_build', attempt: 1,
    workspaceRevision: 5, status: 'passed', evidenceDigest: '1'.repeat(64)
  }), /MISSION_REPAIR_CHECK_EVIDENCE_INVALID/);

  m = apply(m, 'mission.repair_check_recorded', {
    actionDigest, capsuleSha256, checkId: 'project_build', attempt: 1,
    workspaceRevision: 5, status: 'passed', evidenceDigest: '1'.repeat(64), artifactDigest: '3'.repeat(64)
  });
  assert.throws(() => apply(m, 'mission.repair_check_recorded', {
    actionDigest, capsuleSha256, checkId: 'compiled_artifact_browser_run', attempt: 1,
    workspaceRevision: 5, status: 'passed', evidenceDigest: '2'.repeat(64), artifactDigest: '8'.repeat(64)
  }), /MISSION_REPAIR_CHECK_EVIDENCE_INVALID/);
  m = apply(m, 'mission.repair_check_recorded', {
    actionDigest, capsuleSha256, checkId: 'compiled_artifact_browser_run', attempt: 1,
    workspaceRevision: 5, status: 'passed', evidenceDigest: '2'.repeat(64), artifactDigest: '3'.repeat(64), screenshotDigest: '4'.repeat(64)
  });
  assert.throws(() => apply(m, 'mission.repair_check_recorded', {
    actionDigest, capsuleSha256, checkId: 'independent_verifier', attempt: 1,
    workspaceRevision: 5, status: 'passed', evidenceDigest: '4'.repeat(64)
  }), /MISSION_REPAIR_CHECK_EVIDENCE_INVALID/);
  assert.throws(() => apply(m, 'mission.repair_check_recorded', {
    actionDigest, capsuleSha256, checkId: 'independent_verifier', attempt: 1,
    workspaceRevision: 5, status: 'passed', evidenceDigest: '4'.repeat(64), artifactDigest: '8'.repeat(64),
    verifierId: 'independent-test-verifier', verifierDigest: '6'.repeat(64), verifierResultDigest: '7'.repeat(64)
  }), /MISSION_REPAIR_CHECK_EVIDENCE_INVALID/);
  m = apply(m, 'mission.repair_check_recorded', {
    actionDigest, capsuleSha256, checkId: 'independent_verifier', attempt: 1,
    workspaceRevision: 5, status: 'passed', evidenceDigest: '4'.repeat(64), artifactDigest: '3'.repeat(64),
    verifierId: 'independent-test-verifier', verifierDigest: '6'.repeat(64), verifierResultDigest: '7'.repeat(64)
  });
  m = apply(m, 'mission.repair_verification_completed', {
    actionDigest, capsuleSha256, evidenceDigest: '5'.repeat(64), status: 'passed'
  });
  assert.equal(m.repairVerification.status, 'passed');
  assert.equal(m.repairVerification.completedAt != null, true);
  assert.equal(m.repairVerification.checks.every(check => check.status === 'passed'), true);
  assert.equal(m.repairVerification.checks[0].artifactDigest, '3'.repeat(64));
  assert.equal(m.repairVerification.checks[1].artifactDigest, '3'.repeat(64));
  assert.equal(m.repairVerification.checks[2].artifactDigest, '3'.repeat(64));
  assert.equal(m.repairVerification.checks[2].verifierDigest, '6'.repeat(64));
  assert.equal(m.repairVerification.checks[2].verifierResultDigest, '7'.repeat(64));
});

test('Mission state persists only the exact digest-bound Mission delivery projection', () => {
  const actionDigest = 'a'.repeat(64), capsuleSha256 = 'b'.repeat(64);
  let m = apply(start(), 'mission.repair_candidate_applied', {
    permitId: 'permit-delivery-projection', actionDigest, candidateId: 'candidate-delivery',
    capsuleSha256, baselineSha256: 'c'.repeat(64), previousRevision: 4, revision: 5,
    files: [{ path: 'src/app.mjs', previousSha256: 'd'.repeat(64), sha256: 'e'.repeat(64), version: 1, revision: 5 }]
  });
  m = apply(m, 'mission.repair_verification_required', {
    actionDigest, capsuleSha256, sourceRevision: 5,
    requiredChecks: ['project_build', 'compiled_artifact_browser_run', 'independent_verifier'],
    status: 'awaiting_verification'
  });
  const snapshotDigest = 'f'.repeat(64);
  m = apply(m, 'mission.repair_verification_started', {
    actionDigest, capsuleSha256, sourceRevision: 5, snapshotDigest, attempt: 1
  });
  const checks = [
    { checkId: 'project_build', evidenceDigest: '1'.repeat(64), artifactDigest: '3'.repeat(64) },
    { checkId: 'compiled_artifact_browser_run', evidenceDigest: '2'.repeat(64), artifactDigest: '3'.repeat(64), screenshotDigest: '4'.repeat(64) },
    { checkId: 'independent_verifier', evidenceDigest: '5'.repeat(64), artifactDigest: '3'.repeat(64),
      verifierId: 'independent-test-verifier', verifierDigest: '6'.repeat(64), verifierResultDigest: '7'.repeat(64) }
  ];
  for (const check of checks) {
    m = apply(m, 'mission.repair_check_recorded', {
      actionDigest, capsuleSha256, ...check, attempt: 1, workspaceRevision: 5, status: 'passed'
    });
  }
  const deliveryChecks = m.repairVerification.checks.map(check => ({
    id: check.id, status: check.status,
    ...(check.evidenceDigest ? { evidenceDigest: check.evidenceDigest } : {}),
    ...(check.artifactDigest ? { artifactDigest: check.artifactDigest } : {}),
    ...(check.screenshotDigest ? { screenshotDigest: check.screenshotDigest } : {}),
    ...(check.verifierDigest ? { verifierDigest: check.verifierDigest } : {}),
    ...(check.verifierResultDigest ? { verifierResultDigest: check.verifierResultDigest } : {}),
    ...(check.reason ? { reason: check.reason } : {}),
    ...(check.verifierId ? { verifierId: check.verifierId } : {})
  }));
  const delivery = {
    schema: 'nyaninja/mission-delivery-evidence/v1',
    projectId: m.projectId, missionId: m.missionId, planDigest: m.planDigest,
    actionDigest, capsuleSha256, sourceRevision: 5, snapshotDigest, attempt: 1,
    artifactDigest: '3'.repeat(64), buildEvidenceDigest: '1'.repeat(64),
    browserEvidenceDigest: '2'.repeat(64), browserScreenshotDigest: '4'.repeat(64),
    verifierEvidenceDigest: '5'.repeat(64),
    runnerEvidenceStatus: 'not_run', runnerEvidence: [], runnerEvidenceReason: null,
    status: 'passed', checks: deliveryChecks
  };
  const deliveryDigest = createHash('sha256').update(canonicalJson(delivery)).digest('hex');
  m = apply(m, 'mission.repair_verification_completed', {
    actionDigest, capsuleSha256, evidenceDigest: deliveryDigest,
    deliverySchema: delivery.schema, deliveryDigest, delivery, deliveryStatus: 'passed', status: 'passed'
  });
  assert.equal(m.repairVerification.deliveryStatus, 'passed');
  assert.equal(m.repairVerification.deliveryDigest, deliveryDigest);
  assert.deepEqual(m.repairVerification.delivery, delivery);
  assert.throws(() => apply(m, 'mission.repair_verification_completed', {
    actionDigest, capsuleSha256, evidenceDigest: '8'.repeat(64),
    deliverySchema: delivery.schema, deliveryDigest: '8'.repeat(64),
    delivery: { ...delivery, browserScreenshotDigest: '9'.repeat(64) },
    deliveryStatus: 'passed', status: 'passed'
  }), /MISSION_REPAIR_VERIFICATION_COMPLETION_INVALID/);
});

test('Mission reducer rejects a green delivery when the current plan requires Runner proof', () => {
  const actionDigest = 'a'.repeat(64), capsuleSha256 = 'b'.repeat(64);
  let m = apply(plannedRunner(), 'mission.repair_candidate_applied', {
    permitId: 'permit-runner-plan-delivery', actionDigest, candidateId: 'candidate-runner-plan',
    capsuleSha256, baselineSha256: 'c'.repeat(64), previousRevision: 4, revision: 5,
    files: [{ path: 'src/app.mjs', previousSha256: 'd'.repeat(64), sha256: 'e'.repeat(64), version: 1, revision: 5 }]
  });
  m = apply(m, 'mission.repair_verification_required', {
    actionDigest, capsuleSha256, sourceRevision: 5,
    requiredChecks: ['project_build', 'compiled_artifact_browser_run', 'independent_verifier'],
    status: 'awaiting_verification'
  });
  const snapshotDigest = 'f'.repeat(64);
  m = apply(m, 'mission.repair_verification_started', {
    actionDigest, capsuleSha256, sourceRevision: 5, snapshotDigest, attempt: 1
  });
  const checks = [
    { checkId: 'project_build', evidenceDigest: '1'.repeat(64), artifactDigest: '3'.repeat(64) },
    { checkId: 'compiled_artifact_browser_run', evidenceDigest: '2'.repeat(64), artifactDigest: '3'.repeat(64), screenshotDigest: '4'.repeat(64) },
    { checkId: 'independent_verifier', evidenceDigest: '5'.repeat(64), artifactDigest: '3'.repeat(64),
      verifierId: 'independent-test-verifier', verifierDigest: '6'.repeat(64), verifierResultDigest: '7'.repeat(64) }
  ];
  for (const check of checks) {
    m = apply(m, 'mission.repair_check_recorded', {
      actionDigest, capsuleSha256, ...check, attempt: 1, workspaceRevision: 5, status: 'passed'
    });
  }
  const deliveryChecks = m.repairVerification.checks.map(check => ({
    id: check.id, status: check.status,
    ...(check.evidenceDigest ? { evidenceDigest: check.evidenceDigest } : {}),
    ...(check.artifactDigest ? { artifactDigest: check.artifactDigest } : {}),
    ...(check.screenshotDigest ? { screenshotDigest: check.screenshotDigest } : {}),
    ...(check.verifierDigest ? { verifierDigest: check.verifierDigest } : {}),
    ...(check.verifierResultDigest ? { verifierResultDigest: check.verifierResultDigest } : {}),
    ...(check.reason ? { reason: check.reason } : {}),
    ...(check.verifierId ? { verifierId: check.verifierId } : {})
  }));
  const delivery = {
    schema: 'nyaninja/mission-delivery-evidence/v1',
    projectId: m.projectId, missionId: m.missionId, planDigest: m.planDigest,
    plannedRunnerTaskIds: ['research'], runId: 'runner-run', attemptId: 'runner-attempt',
    actionDigest, capsuleSha256, sourceRevision: 5, snapshotDigest, attempt: 1,
    artifactDigest: '3'.repeat(64), buildEvidenceDigest: '1'.repeat(64),
    browserEvidenceDigest: '2'.repeat(64), browserScreenshotDigest: '4'.repeat(64),
    verifierEvidenceDigest: '5'.repeat(64),
    runnerEvidenceStatus: 'not_run', runnerEvidence: [], runnerEvidenceReason: null,
    status: 'passed', checks: deliveryChecks
  };
  const deliveryDigest = createHash('sha256').update(canonicalJson(delivery)).digest('hex');
  assert.throws(() => apply(m, 'mission.repair_verification_completed', {
    actionDigest, capsuleSha256, evidenceDigest: deliveryDigest,
    deliverySchema: delivery.schema, deliveryDigest, delivery, deliveryStatus: 'passed', status: 'passed'
  }), /MISSION_REPAIR_DELIVERY_PROJECTION_INVALID/);
});

test('repair verification can finish not_run when upstream checks pass but the independent verifier is unavailable', () => {
  const actionDigest = 'a'.repeat(64), capsuleSha256 = 'b'.repeat(64);
  let m = apply(start(), 'mission.repair_candidate_applied', {
    permitId: 'permit-verification-not-run', actionDigest, candidateId: 'candidate-verification-not-run',
    capsuleSha256, baselineSha256: 'c'.repeat(64), previousRevision: 0, revision: 1,
    files: [{ path: 'src/app.mjs', previousSha256: null, sha256: 'd'.repeat(64), version: 1, revision: 1 }]
  });
  m = apply(m, 'mission.repair_verification_required', {
    actionDigest, capsuleSha256, sourceRevision: 1,
    requiredChecks: ['project_build', 'compiled_artifact_browser_run', 'independent_verifier'],
    status: 'awaiting_verification'
  });
  m = apply(m, 'mission.repair_verification_started', {
    actionDigest, capsuleSha256, sourceRevision: 1, snapshotDigest: 'e'.repeat(64), attempt: 1
  });
  m = apply(m, 'mission.repair_check_recorded', {
    actionDigest, capsuleSha256, checkId: 'project_build', attempt: 1,
    workspaceRevision: 1, status: 'passed', evidenceDigest: '1'.repeat(64), artifactDigest: '3'.repeat(64)
  });
  m = apply(m, 'mission.repair_check_recorded', {
    actionDigest, capsuleSha256, checkId: 'compiled_artifact_browser_run', attempt: 1,
    workspaceRevision: 1, status: 'passed', evidenceDigest: '2'.repeat(64), artifactDigest: '3'.repeat(64), screenshotDigest: '4'.repeat(64)
  });
  m = apply(m, 'mission.repair_check_recorded', {
    actionDigest, capsuleSha256, checkId: 'independent_verifier', attempt: 1,
    workspaceRevision: 1, status: 'not_run', reason: 'INDEPENDENT_VERIFIER_NOT_CONFIGURED'
  });
  m = apply(m, 'mission.repair_verification_completed', {
    actionDigest, capsuleSha256, evidenceDigest: '4'.repeat(64), status: 'not_run'
  });
  assert.equal(m.repairVerification.status, 'not_run');
  assert.deepEqual(m.repairVerification.checks.map(check => check.status), ['passed', 'passed', 'not_run']);
});

test('repair verification lifecycle rejects duplicate checks, wrong attempts, and false green outcomes', () => {
  const actionDigest = 'a'.repeat(64), capsuleSha256 = 'b'.repeat(64);
  let m = apply(start(), 'mission.repair_candidate_applied', {
    permitId: 'permit-verification-2', actionDigest, candidateId: 'candidate-verification-2',
    capsuleSha256, baselineSha256: 'c'.repeat(64), previousRevision: 0, revision: 1,
    files: [{ path: 'src/app.mjs', previousSha256: null, sha256: 'd'.repeat(64), version: 1, revision: 1 }]
  });
  m = apply(m, 'mission.repair_verification_required', {
    actionDigest, capsuleSha256, sourceRevision: 1,
    requiredChecks: ['project_build', 'compiled_artifact_browser_run', 'independent_verifier'],
    status: 'awaiting_verification'
  });
  m = apply(m, 'mission.repair_verification_started', {
    actionDigest, capsuleSha256, sourceRevision: 1, snapshotDigest: 'e'.repeat(64), attempt: 1
  });
  const buildCheck = {
    actionDigest, capsuleSha256, checkId: 'project_build', attempt: 1,
    workspaceRevision: 1, status: 'passed', evidenceDigest: 'f'.repeat(64), artifactDigest: '3'.repeat(64)
  };
  m = apply(m, 'mission.repair_check_recorded', buildCheck);
  assert.throws(() => apply(m, 'mission.repair_check_recorded', buildCheck), /MISSION_REPAIR_CHECK_ALREADY_RECORDED/);
  assert.throws(() => apply(m, 'mission.repair_verification_started', {
    actionDigest, capsuleSha256, sourceRevision: 1, snapshotDigest: 'e'.repeat(64), attempt: 3
  }), /MISSION_REPAIR_VERIFICATION_START_INVALID/);
  assert.throws(() => apply(m, 'mission.repair_verification_completed', {
    actionDigest, capsuleSha256, evidenceDigest: '1'.repeat(64), status: 'passed'
  }), /MISSION_REPAIR_VERIFICATION_COMPLETION_INVALID/);
});

test('repair application evidence remains appendable after a Mission is terminal', () => {
  let m = planned();
  m = apply(m, 'mission.execution_started');
  m = apply(m, 'mission.verification_started');
  m = apply(m, 'mission.completed');
  m = apply(m, 'mission.repair_candidate_applied', {
    permitId: 'permit-late-repair', actionDigest: 'a'.repeat(64),
    candidateId: 'candidate-late', capsuleSha256: 'b'.repeat(64), baselineSha256: 'c'.repeat(64),
    previousRevision: 0, revision: 1,
    files: [{ path: 'src/app.mjs', previousSha256: null, sha256: 'd'.repeat(64), version: 1, revision: 1 }]
  });
  assert.equal(m.state, 'completed');
  assert.equal(m.lastRepairApplication.revision, 1);
});

test('durable Mission activity accepts only complete digest-bound owner requirement contracts', () => {
  let m = start();
  m = apply(m, 'mission.understanding_started');
  m = apply(m, 'mission.agent_run_started', { runId: 'requirements-run', attemptId: 'requirements-attempt' });
  const body = {
    schema: 'nyaninja/game-requirement-contract/v1',
    intent: 'Build a game with a working door and a collectible relic.',
    objectives: [
      { id: 'working-door', sourceText: 'working door', outcome: 'The door opens when activated', importance: 0.9 },
      { id: 'collectible-relic', sourceText: 'collectible relic', outcome: 'The relic is added to inventory', importance: 0.8 }
    ],
    sourceDigest: createHash('sha256').update('Build a game with a working door and a collectible relic.').digest('hex')
  };
  const requirementContract = { ...body, digest: createHash('sha256').update(JSON.stringify(body)).digest('hex') };
  const batch = contract => ({
    runId: 'requirements-run', attemptId: 'requirements-attempt',
    firstActivityIndex: 1, lastActivityIndex: 1,
    items: [{
      index: 1, activityType: 'gameplay.requirements_contract_registered',
      label: 'Spelkraven är registrerade', tone: 'success',
      details: { requirementContract: contract }
    }]
  });
  const accepted = apply(m, 'mission.agent_activity', batch(requirementContract));
  assert.equal(accepted.lastAgentRun.activityCount, 1);
  assert.equal(accepted.requirementContract.digest, requirementContract.digest);
  const mappedPlan = compiledPlanFor(accepted.missionId, accepted.projectId, ['working-door', 'collectible-relic']);
  const mappedMission = reduceMission(accepted, event(accepted, 'mission.plan_committed', {
    compiledPlan: mappedPlan, planDigest: mappedPlan.planDigest, capabilityProfileDigest: 'a'.repeat(64)
  }));
  assert.equal(mappedMission.state, 'planned');
  const incompletePlan = compiledPlanFor(accepted.missionId, accepted.projectId, ['working-door']);
  assert.throws(() => reduceMission(accepted, event(accepted, 'mission.plan_committed', {
    compiledPlan: incompletePlan, planDigest: incompletePlan.planDigest, capabilityProfileDigest: 'a'.repeat(64)
  })), /MISSION_PLAN_REQUIREMENT_MAPPING_INCOMPLETE/);
  const unknownPlan = compiledPlanFor(accepted.missionId, accepted.projectId, ['unknown-requirement']);
  assert.throws(() => reduceMission(accepted, event(accepted, 'mission.plan_committed', {
    compiledPlan: unknownPlan, planDigest: unknownPlan.planDigest, capabilityProfileDigest: 'a'.repeat(64)
  })), /MISSION_PLAN_REQUIREMENT_MAPPING_INVALID/);
  assert.throws(() => apply(m, 'mission.agent_activity', batch({
    ...requirementContract,
    objectives: requirementContract.objectives.map(row => ({ ...row, outcome: 'Tampered outcome' }))
  })), /MISSION_ACTIVITY_DETAIL_INVALID/);
  assert.throws(() => apply(m, 'mission.agent_activity', batch({
    ...requirementContract,
    intent: 'A different owner request'
  })), /MISSION_ACTIVITY_DETAIL_INVALID/);
});


test('durable Mission accepts project-agnostic requirement contracts and mapped work', () => {
  let m = start();
  m = apply(m, 'mission.understanding_started');
  m = apply(m, 'mission.agent_run_started', { runId: 'project-requirements-run', attemptId: 'project-requirements-attempt' });
  const intent = 'Build a web app with a searchable project list.';
  const body = {
    schema: 'nyaninja/requirement-contract/v1',
    intent,
    objectives: [{ id: 'search-projects', sourceText: 'searchable project list', outcome: 'Search filters the list', importance: 0.9 }],
    sourceDigest: createHash('sha256').update(intent).digest('hex')
  };
  const contract = { ...body, digest: createHash('sha256').update(JSON.stringify(body)).digest('hex') };
  const accepted = apply(m, 'mission.agent_activity', {
    runId: 'project-requirements-run', attemptId: 'project-requirements-attempt',
    firstActivityIndex: 1, lastActivityIndex: 1,
    items: [{ index: 1, activityType: 'project.requirements_contract_registered',
      label: 'Projektkraven är registrerade', tone: 'success',
      details: { requirementContract: contract } }]
  });
  assert.equal(accepted.requirementContract.schema, 'nyaninja/requirement-contract/v1');
  const mappedPlan = compiledPlanFor(accepted.missionId, accepted.projectId, ['search-projects']);
  const planned = reduceMission(accepted, event(accepted, 'mission.plan_committed', {
    compiledPlan: mappedPlan, planDigest: mappedPlan.planDigest, capabilityProfileDigest: 'a'.repeat(64)
  }));
  assert.equal(planned.state, 'planned');
});


test('durable Mission preserves owner game design and binds it into the requirement digest', () => {
  let m = start();
  m = apply(m, 'mission.understanding_started');
  m = apply(m, 'mission.agent_run_started', { runId: 'game-design-run', attemptId: 'game-design-attempt' });
  const intent = 'Build a platformer where the player wall-jumps between moving towers, with no casino imagery.';
  const gameDesign = {
    genre: 'precision movement platformer',
    genreEvidence: 'platformer',
    certainty: 'explicit',
    coreLoop: 'Chain wall-jumps between moving towers while avoiding hazards.',
    coreLoopEvidence: 'wall-jumps between moving towers',
    visualDirection: 'Ancient vertical city, hand-painted stone and warm dusk light.',
    constraints: ['No casino imagery'],
    forbiddenPatterns: ['Slot symbols or payout overlays'],
    readiness: 'ready',
    blockingQuestion: null
  };
  const objectives = [{
    id: 'wall-jump', sourceText: 'wall-jumps between moving towers',
    outcome: 'The player can chain wall jumps between moving towers.', importance: 1
  }];
  const body = {
    schema: 'nyaninja/game-requirement-contract/v1',
    gameDesign, intent, objectives,
    sourceDigest: createHash('sha256').update(intent).digest('hex')
  };
  const requirementContract = { ...body, digest: createHash('sha256').update(JSON.stringify(body)).digest('hex') };
  const accepted = apply(m, 'mission.agent_activity', {
    runId: 'game-design-run', attemptId: 'game-design-attempt',
    firstActivityIndex: 1, lastActivityIndex: 1,
    items: [{
      index: 1, activityType: 'gameplay.requirements_contract_registered',
      label: 'Spelriktningen är registrerad', tone: 'success',
      details: { requirementContract }
    }]
  });
  assert.equal(accepted.requirementContract.gameDesign.genre, 'precision movement platformer');
  assert.equal(accepted.requirementContract.gameDesign.forbiddenPatterns[0], 'Slot symbols or payout overlays');
  const plan = compiledPlanFor(accepted.missionId, accepted.projectId, ['wall-jump']);
  const committed = reduceMission(accepted, event(accepted, 'mission.plan_committed', {
    compiledPlan: plan, planDigest: plan.planDigest, capabilityProfileDigest: 'a'.repeat(64)
  }));
  assert.equal(committed.state, 'planned');
  assert.throws(() => apply(m, 'mission.agent_activity', {
    runId: 'game-design-run', attemptId: 'game-design-attempt',
    firstActivityIndex: 1, lastActivityIndex: 1,
    items: [{
      index: 1, activityType: 'gameplay.requirements_contract_registered',
      label: 'Tampered design', tone: 'success',
      details: { requirementContract: {
        ...requirementContract,
        gameDesign: { ...gameDesign, visualDirection: 'Casino neon and slot reels' }
      } }
    }]
  }), /MISSION_ACTIVITY_DETAIL_INVALID/);
});


test('adaptive experiment proposals append evidence without changing Mission lifecycle state', () => {
  let m = planned();
  const priorState = m.state;
  const priorPlanDigest = m.planDigest;
  const priorVersion = m.version;
  m = apply(m, 'mission.experiment_proposed', {
    proposalReceiptHash: 'a'.repeat(64),
    contractDigest: 'b'.repeat(64),
    productGenomeDigest: 'c'.repeat(64),
    planDigest: priorPlanDigest,
    runId: 'run-1', attemptId: 'attempt-1', generation: 1,
    stepCount: 2, executionStatus: 'not_run'
  });
  assert.equal(m.state, priorState);
  assert.equal(m.planDigest, priorPlanDigest);
  assert.equal(m.version, priorVersion + 1);
  assert.equal(m.lastEventType, 'mission.experiment_proposed');
  assert.throws(() => apply(m, 'mission.experiment_proposed', {
    proposalReceiptHash: 'a'.repeat(64), contractDigest: 'b'.repeat(64),
    productGenomeDigest: 'c'.repeat(64), planDigest: 'd'.repeat(64),
    runId: 'run-1', attemptId: 'attempt-1', generation: 1,
    stepCount: 2, executionStatus: 'passed'
  }), /MISSION_EXPERIMENT_PROPOSAL_INVALID/);
});

test('dedicated requirement registration and unmapped-plan repair stay append-only', () => {
  let m = start();
  m = apply(m, 'mission.understanding_started');
  const intent = 'Build a web app with a searchable project list.';
  const body = {
    schema: 'nyaninja/requirement-contract/v1',
    intent,
    objectives: [{
      id: 'search-projects',
      sourceText: 'searchable project list',
      outcome: 'Search filters the project list',
      importance: 0.9
    }],
    sourceDigest: createHash('sha256').update(intent).digest('hex')
  };
  const contract = { ...body, digest: createHash('sha256').update(JSON.stringify(body)).digest('hex') };
  const unmapped = compiledPlanFor(m.missionId, m.projectId);
  m = apply(m, 'mission.plan_committed', {
    compiledPlan: unmapped, planDigest: unmapped.planDigest, capabilityProfileDigest: 'a'.repeat(64)
  });
  m = apply(m, 'mission.requirement_contract_registered', { requirementContract: contract });
  assert.equal(m.requirementContract.digest, contract.digest);
  const mapped = compiledPlanFor(m.missionId, m.projectId, ['search-projects']);
  const repaired = apply(m, 'mission.plan_requirement_mapping_attached', {
    previousPlanDigest: m.planDigest,
    compiledPlan: mapped,
    planDigest: mapped.planDigest,
    capabilityProfileDigest: 'a'.repeat(64)
  });
  assert.deepEqual(repaired.compiledPlan.tasks[0].requirementIds, ['search-projects']);
  assert.equal(repaired.compiledPlan.tasks[0].id, 'research');
  assert.throws(() => apply(repaired, 'mission.plan_requirement_mapping_attached', {
    previousPlanDigest: repaired.planDigest,
    compiledPlan: mapped,
    planDigest: mapped.planDigest
  }), /MISSION_PLAN_REQUIREMENT_MAPPING_REPAIR_DENIED/);
});

test('fallback owner-request mapping can be repaired after the contract is replaced', () => {
  let m = start();
  m = apply(m, 'mission.understanding_started');
  const fallbackIntent = 'Build a web app with a searchable project list.';
  const fallbackBody = {
    schema: 'nyaninja/requirement-contract/v1',
    intent: fallbackIntent,
    objectives: [{
      id: 'owner-request',
      sourceText: fallbackIntent,
      outcome: fallbackIntent,
      importance: 1
    }],
    sourceDigest: createHash('sha256').update(fallbackIntent).digest('hex')
  };
  const fallback = { ...fallbackBody, digest: createHash('sha256').update(JSON.stringify(fallbackBody)).digest('hex') };
  m = apply(m, 'mission.requirement_contract_registered', { requirementContract: fallback });
  const fallbackPlan = compiledPlanFor(m.missionId, m.projectId, ['owner-request']);
  m = apply(m, 'mission.plan_committed', {
    compiledPlan: fallbackPlan, planDigest: fallbackPlan.planDigest, capabilityProfileDigest: 'a'.repeat(64)
  });
  const replacementBody = {
    schema: 'nyaninja/requirement-contract/v1',
    intent: fallbackIntent,
    objectives: [{
      id: 'search-projects',
      sourceText: 'searchable project list',
      outcome: 'Search filters the project list',
      importance: 0.9
    }],
    sourceDigest: createHash('sha256').update(fallbackIntent).digest('hex')
  };
  const replacement = { ...replacementBody, digest: createHash('sha256').update(JSON.stringify(replacementBody)).digest('hex') };
  m = apply(m, 'mission.requirement_contract_registered', { requirementContract: replacement });
  const remapped = compiledPlanFor(m.missionId, m.projectId, ['search-projects']);
  const repaired = apply(m, 'mission.plan_requirement_mapping_attached', {
    previousPlanDigest: m.planDigest,
    compiledPlan: remapped,
    planDigest: remapped.planDigest,
    capabilityProfileDigest: 'a'.repeat(64)
  });
  assert.deepEqual(repaired.compiledPlan.tasks[0].requirementIds, ['search-projects']);
  const customPlan = compiledPlanFor(repaired.missionId, repaired.projectId, ['search-projects']);
  assert.throws(() => apply(repaired, 'mission.plan_requirement_mapping_attached', {
    previousPlanDigest: repaired.planDigest,
    compiledPlan: customPlan,
    planDigest: customPlan.planDigest
  }), /MISSION_PLAN_REQUIREMENT_MAPPING_REPAIR_DENIED/);
});
