import test from 'node:test';
import assert from 'node:assert/strict';
import { createDurableObjectMissionStore } from '../src/core/durable-object-mission-store.mjs';

function fakeStorage() {
  let rows = new Map();
  const kv = {
    get(key) { const value = rows.get(key); return value === undefined ? undefined : structuredClone(value); },
    put(key, value) { rows.set(key, structuredClone(value)); },
    delete(key) { return rows.delete(key); },
    list({ prefix = '', startAfter = null, reverse = false, limit = null } = {}) {
      let entries = [...rows.entries()]
        .filter(([key]) => key.startsWith(prefix) && (startAfter === null || key > startAfter))
        .sort(([a], [b]) => a.localeCompare(b));
      if (reverse) entries.reverse();
      if (Number.isSafeInteger(limit)) entries = entries.slice(0, limit);
      return entries.map(([key, value]) => [key, structuredClone(value)])[Symbol.iterator]();
    }
  };
  return {
    kv,
    transactionSync(callback) {
      const before = new Map([...rows.entries()].map(([key, value]) => [key, structuredClone(value)]));
      try { return callback(); } catch (error) { rows = before; throw error; }
    }
  };
}
const capabilityProfiles = [
  { id: 'research', version: '1.0.0', permissions: ['web.read'], maxRisk: 'read' }
];
const missionPlan = () => ({
  schema: 'nyaninja/mission-plan/v1',
  missionId: 'mission-1',
  projectId: 'project-1',
  maxParallelism: 1,
  tasks: [{
    id: 'research',
    goal: 'Inspect the repository',
    capability: { id: 'research', version: '1.0.0' },
    risk: 'read',
    permissions: ['web.read'],
    dependsOn: [],
    context: { scope: 'read-only' },
    resultSchema: 'nyaninja/specialist-result/v1'
  }]
});
const command = (overrides = {}) => ({
  projectId: 'project-1', missionId: 'mission-1', type: 'mission.accepted',
  actor: { kind: 'operator', id: 'commander' }, correlationId: 'correlation-1',
  idempotencyKey: 'accept-1', payload: { goal: 'Research and build a product' }, ...overrides
});

test('mission creation atomically appends the accepted event and projection', async () => {
  const store = createDurableObjectMissionStore({ storage: fakeStorage() });
  const result = await store.append(command());
  assert.equal(result.created, true);
  assert.equal(result.event.seq, 1);
  assert.equal(result.event.expectedVersion, 0);
  assert.equal(result.mission.state, 'accepted');
  assert.equal(result.mission.version, 1);
  assert.equal((await store.listEvents({ projectId: 'project-1', missionId: 'mission-1' })).length, 1);
});

test('durable mission store commits a new plan digest as the next wave under the same mission identity', async () => {
  const store = createDurableObjectMissionStore({ storage: fakeStorage(), capabilityProfiles });
  await store.append(command());
  await store.append(command({
    type: 'mission.understanding_started', idempotencyKey: 'understand-1', payload: {}
  }));
  const firstPlan = missionPlan();
  const first = await store.append(command({
    type: 'mission.plan_committed', idempotencyKey: 'plan-1', payload: { plan: firstPlan }
  }));
  await store.append(command({
    type: 'mission.execution_started', idempotencyKey: 'execute-1',
    payload: { planDigest: first.mission.planDigest }
  }));
  await store.append(command({
    type: 'mission.verification_started', idempotencyKey: 'verify-1', payload: {}
  }));
  const completed = await store.append(command({
    type: 'mission.completed', idempotencyKey: 'complete-1', payload: {}
  }));
  assert.equal(completed.mission.waveIndex, 1);
  assert.equal(completed.mission.waveHistory[0].status, 'completed');

  const nextPlan = {
    ...missionPlan(),
    tasks: [{ ...missionPlan().tasks[0], id: 'implement', goal: 'Implement the verified next improvement' }]
  };
  const next = await store.append(command({
    actor: { kind: 'owner', id: 'owner-1' },
    type: 'mission.wave_started', idempotencyKey: 'wave_2_permit_1234567890123456',
    payload: {
      plan: nextPlan, previousWaveIndex: 1,
      previousPlanDigest: first.mission.planDigest,
      previousWaveEvidenceDigest: 'a'.repeat(64),
      authorizationId: 'permit_1234567890123456'
    }
  }));
  assert.equal(next.mission.state, 'planned');
  assert.equal(next.mission.missionId, 'mission-1');
  assert.equal(next.mission.projectId, 'project-1');
  assert.equal(next.mission.waveIndex, 2);
  assert.notEqual(next.mission.planDigest, first.mission.planDigest);
  assert.deepEqual(next.mission.waveHistory.map(wave => wave.status), ['completed', 'active']);
});

test('same idempotency key and same command returns the original event without a second append', async () => {
  const store = createDurableObjectMissionStore({ storage: fakeStorage() });
  const first = await store.append(command());
  const duplicate = await store.append(command());
  assert.equal(duplicate.created, false);
  assert.equal(duplicate.event.eventId, first.event.eventId);
  assert.equal(duplicate.mission.version, 1);
  assert.equal((await store.listEvents({ projectId: 'project-1', missionId: 'mission-1' })).length, 1);
});

test('reusing an idempotency key for different intent is rejected', async () => {
  const store = createDurableObjectMissionStore({ storage: fakeStorage() });
  await store.append(command());
  await assert.rejects(() => store.append(command({ payload: { goal: 'Different goal' } })), /MISSION_IDEMPOTENCY_CONFLICT/);
});

test('mission event sequence and expected version are allocated atomically', async () => {
  const store = createDurableObjectMissionStore({ storage: fakeStorage() });
  await store.append(command());
  const message = await store.append(command({
    type: 'mission.message_received', idempotencyKey: 'message-1',
    payload: { message: 'Please include accessibility' }
  }));
  assert.equal(message.event.seq, 2);
  assert.equal(message.event.expectedVersion, 1);
  assert.equal(message.mission.version, 2);
  assert.equal(message.mission.messageCount, 1);
  assert.equal(message.mission.state, 'accepted');
});

test('unknown missions and cross-project reads never leak mission data', async () => {
  const store = createDurableObjectMissionStore({ storage: fakeStorage() });
  await store.append(command());
  assert.equal(await store.getMission({ projectId: 'project-2', missionId: 'mission-1' }), null);
  assert.deepEqual(await store.listEvents({ projectId: 'project-2', missionId: 'mission-1' }), []);
});

test('project mission index restores recent conversations in recency order and remains project-scoped', async () => {
  const store = createDurableObjectMissionStore({ storage: fakeStorage() });
  const create = (projectId, missionId, occurredAt) => store.append(command({
    projectId, missionId, occurredAt,
    idempotencyKey: 'accepted-' + missionId,
    payload: { goal: 'Initial goal for ' + missionId }
  }));
  await create('project-1', 'mission-old', '2026-12-01T10:00:00.000Z');
  await store.append(command({
    missionId: 'mission-old', type: 'mission.message_received',
    idempotencyKey: 'message-old-2', occurredAt: '2026-12-01T11:00:00.000Z',
    payload: { message: 'Continue the old project.' }
  }));
  await store.append(command({
    missionId: 'mission-old', type: 'mission.assistant_response',
    idempotencyKey: 'response-old-2', occurredAt: '2026-12-01T11:01:00.000Z',
    payload: { message: 'The old project is saved.', runId: 'old-chat-run', status: 'completed' }
  }));
  await create('project-1', 'mission-new', '2026-12-03T10:00:00.000Z');
  await create('project-2', 'foreign-mission', '2026-12-04T10:00:00.000Z');

  const recent = await store.listRecentMissions({ projectId: 'project-1', limit: 5 });
  assert.deepEqual(recent.missions.map(item => item.missionId), ['mission-new', 'mission-old']);
  assert.equal(recent.backfillComplete, true);
  assert.equal(recent.missions[1].goal, 'Initial goal for mission-old');
  assert.equal(recent.missions[1].messageCount, 1);
  assert.equal(recent.missions[1].responseCount, 1);
  assert.deepEqual((await store.listRecentMissions({
    projectId: 'project-1', limit: 5, excludeMissionId: 'mission-new'
  })).missions.map(item => item.missionId), ['mission-old']);
  await store.append(command({
    missionId: 'mission-old', type: 'mission.message_received',
    idempotencyKey: 'message-old-3', occurredAt: '2026-12-04T12:00:00.000Z',
    payload: { message: 'Return to the older project and continue.' }
  }));
  const reordered = await store.listRecentMissions({ projectId: 'project-1', limit: 5 });
  assert.deepEqual(reordered.missions.map(item => item.missionId), ['mission-old', 'mission-new']);
  assert.deepEqual((await store.listRecentMissions({ projectId: 'project-2' })).missions.map(item => item.missionId), ['foreign-mission']);
  await assert.rejects(() => store.listRecentMissions({ projectId: 'project-1', limit: 31 }), /MISSION_LIST_LIMIT_INVALID/);
});

test('large project history backfill resumes by cursor instead of silently abandoning old missions', async () => {
  const storage = fakeStorage();
  const store = createDurableObjectMissionStore({ storage });
  const statePrefix = 'nyaninja:missions:state:';
  for (let index = 0; index < 2001; index += 1) {
    const missionId = 'backfill-' + String(index).padStart(4, '0');
    storage.kv.put(statePrefix + missionId, {
      projectId: 'project-1', missionId, goal: 'Mission ' + index,
      state: 'understanding', version: 2, lastSeq: 2,
      messageCount: 1, responseCount: 0, agentRunCount: 0,
      createdAt: '2026-12-01T00:00:00.000Z',
      updatedAt: new Date(Date.UTC(2026, 11, 1, 0, index)).toISOString()
    });
  }
  const first = await store.listRecentMissions({ projectId: 'project-1', limit: 5 });
  assert.equal(first.backfillComplete, false);
  assert.equal(first.missions.length, 5);
  const second = await store.listRecentMissions({ projectId: 'project-1', limit: 5 });
  assert.equal(second.backfillComplete, true);
  assert.equal(second.missions.length, 5);
  assert.equal(second.missions[0].missionId, 'backfill-2000');
});

test('mission event reads can request a bounded latest window in journal order', async () => {
  const store = createDurableObjectMissionStore({ storage: fakeStorage() });
  await store.append(command());
  for (let seq = 2; seq <= 6; seq += 1) {
    await store.append(command({
      type: 'mission.message_received',
      idempotencyKey: 'message-' + seq,
      payload: { message: 'Message ' + seq }
    }));
  }
  const events = await store.listEvents({ projectId: 'project-1', missionId: 'mission-1', limit: 3 });
  assert.deepEqual(events.map(event => event.seq), [4, 5, 6]);
  await assert.rejects(() => store.listEvents({ projectId: 'project-1', missionId: 'mission-1', limit: 501 }), /MISSION_EVENT_LIMIT_INVALID/);
});

test('mission store journals idempotent agent activity batches without advancing mission state', async () => {
  const store = createDurableObjectMissionStore({ storage: fakeStorage() });
  await store.append(command());
  await store.append(command({
    type: 'mission.understanding_started',
    idempotencyKey: 'understanding-1',
    payload: {}
  }));
  await store.append(command({
    type: 'mission.agent_run_started',
    idempotencyKey: 'run-start-1',
    payload: { runId: 'chat-run-1', attemptId: 'attempt-1' }
  }));
  const activityCommand = command({
    type: 'mission.agent_activity',
    idempotencyKey: 'activity:chat-run-1:attempt-1:1-2',
    payload: {
      runId: 'chat-run-1',
      attemptId: 'attempt-1',
      firstActivityIndex: 1,
      lastActivityIndex: 2,
      items: [
        { index: 1, activityType: 'agent.model_started', label: 'Grok analyserar', tone: 'working', details: { step: 1, revision: '42', planDigest: 'a'.repeat(64), artifactDigest: 'b'.repeat(64), artifactEvidenceDigest: 'c'.repeat(64), artifactStatus: 'captured', browserStatus: 'inspected', status: 'commands_passed' } },
        { index: 2, activityType: 'agent.tool_started', label: 'Startar search_web', tone: 'working', details: { toolName: 'search_web' } }
      ]
    }
  });
  const first = await store.append(activityCommand);
  assert.equal(first.created, true);
  assert.equal(first.event.seq, 4);
  assert.equal(first.mission.state, 'understanding');
  assert.equal(first.mission.lastAgentRun.activityCount, 2);

  const replay = await store.append(activityCommand);
  assert.equal(replay.created, false);
  assert.equal(replay.event.eventId, first.event.eventId);
  const events = await store.listEvents({ projectId: 'project-1', missionId: 'mission-1' });
  assert.equal(events.length, 4);
  assert.equal(events[3].type, 'mission.agent_activity');
  assert.equal(events[3].payload.items[0].details.planDigest, 'a'.repeat(64));
  assert.equal(events[3].payload.items[0].details.artifactEvidenceDigest, 'c'.repeat(64));
});

test('reducer failure rolls back the event, projection and idempotency write together', async () => {
  const store = createDurableObjectMissionStore({ storage: fakeStorage() });
  await store.append(command());
  await assert.rejects(() => store.append(command({
    type: 'mission.completed', idempotencyKey: 'illegal-complete', payload: {}
  })), /MISSION_TRANSITION_DENIED/);
  const events = await store.listEvents({ projectId: 'project-1', missionId: 'mission-1' });
  assert.equal(events.length, 1);
  assert.equal((await store.getMission({ projectId: 'project-1', missionId: 'mission-1' })).version, 1);
});

test('malformed commands and missing idempotency keys fail closed', async () => {
  const store = createDurableObjectMissionStore({ storage: fakeStorage() });
  assert.throws(() => createDurableObjectMissionStore({ storage: {} }), /MISSION_DURABLE_OBJECT_STORAGE_INVALID/);
  await assert.rejects(() => store.append(command({ idempotencyKey: '' })), /MISSION_IDEMPOTENCY_REQUIRED/);
  await assert.rejects(() => store.append(command({ type: 'mission.completed' })), /MISSION_MUST_START_WITH_ACCEPTED/);
});

test('plan commit is compiled against trusted profiles and execution is digest-bound', async () => {
  const store = createDurableObjectMissionStore({
    storage: fakeStorage(),
    capabilityProfiles
  });
  await store.append(command());
  await store.append(command({
    type: 'mission.understanding_started',
    idempotencyKey: 'understanding-1',
    payload: {}
  }));
  const committed = await store.append(command({
    type: 'mission.plan_committed',
    idempotencyKey: 'plan-1',
    payload: { plan: missionPlan() }
  }));
  assert.equal(committed.mission.state, 'planned');
  assert.match(committed.mission.planDigest, /^[a-f0-9]{64}$/);
  assert.equal(committed.event.payload.compiledPlan.planDigest, committed.mission.planDigest);
  assert.match(committed.mission.capabilityProfileDigest, /^[a-f0-9]{64}$/);
  assert.match(committed.mission.botProfileDigest, /^[a-f0-9]{64}$/);

  await assert.rejects(() => store.append(command({
    type: 'mission.execution_started',
    idempotencyKey: 'execution-wrong',
    payload: { planDigest: 'b'.repeat(64) }
  })), /MISSION_EXECUTION_PLAN_DIGEST_MISMATCH/);
  assert.equal((await store.listEvents({ projectId: 'project-1', missionId: 'mission-1' })).length, 3);

  const started = await store.append(command({
    type: 'mission.execution_started',
    idempotencyKey: 'execution-correct',
    payload: { planDigest: committed.mission.planDigest }
  }));
  assert.equal(started.mission.state, 'executing');
  assert.equal(started.event.seq, 4);
});

test('plan commit fails closed when trusted capability profiles are not configured', async () => {
  const store = createDurableObjectMissionStore({ storage: fakeStorage() });
  await store.append(command());
  await store.append(command({
    type: 'mission.understanding_started',
    idempotencyKey: 'understanding-1',
    payload: {}
  }));
  await assert.rejects(() => store.append(command({
    type: 'mission.plan_committed',
    idempotencyKey: 'plan-1',
    payload: { plan: missionPlan() }
  })), /MISSION_CAPABILITY_PROFILES_NOT_CONFIGURED/);
  assert.equal((await store.listEvents({ projectId: 'project-1', missionId: 'mission-1' })).length, 2);
});

test('durable Mission commits exact worker profile assignments and profile configuration digest', async () => {
  const botProfiles = [{
    id: 'researcher', version: '1.0.0', role: 'Research specialist',
    description: 'Collects source-bound facts.',
    mode: 'mission_worker', maxRisk: 'read',
    capabilities: [{ id: 'research', version: '1.0.0' }],
    permissions: ['web.read'], workspaceScope: 'none'
  }];
  const executionBindings = [{
    capabilityId: 'research', capabilityVersion: '1.0.0',
    toolName: 'read_probe', toolVersion: '1.0.0',
    permissions: ['web.read'], toolCapabilities: ['web.read']
  }];
  const verifierBindings = [{
    capabilityId: 'research', capabilityVersion: '1.0.0',
    toolName: 'verify_probe', toolVersion: '1.0.0',
    toolCapabilities: ['evidence.verify']
  }];
  const store = createDurableObjectMissionStore({
    storage: fakeStorage(), capabilityProfiles, botProfiles, executionBindings, verifierBindings
  });
  await store.append(command());
  await store.append(command({ type: 'mission.understanding_started', idempotencyKey: 'understanding-1', payload: {} }));
  const plan = missionPlan();
  plan.tasks[0].worker = { id: 'researcher', version: '1.0.0' };
  const committed = await store.append(command({
    type: 'mission.plan_committed', idempotencyKey: 'plan-worker',
    payload: { plan }
  }));
  assert.deepEqual(committed.mission.compiledPlan.tasks[0].worker, { id: 'researcher', version: '1.0.0' });
  assert.match(committed.mission.botProfileDigest, /^[a-f0-9]{64}$/);
  assert.equal(committed.event.payload.botProfileDigest, committed.mission.botProfileDigest);
  const currentDigests = store.getCurrentProfileDigests({ workerAssignments: committed.mission.compiledPlan.tasks.filter(task => task.worker).map(task => task.worker), compiledPlan: committed.mission.compiledPlan });
  assert.equal(currentDigests.botProfileDigest, committed.mission.botProfileDigest);
  assert.equal(currentDigests.capabilityProfileDigest, committed.mission.capabilityProfileDigest);
  assert.equal(currentDigests.missionExecutionBindingDigest, committed.mission.missionExecutionBindingDigest);
  const withUnrelatedBindings = createDurableObjectMissionStore({
    storage: fakeStorage(), capabilityProfiles, botProfiles, executionBindings: [
      ...executionBindings,
      { capabilityId: 'other', capabilityVersion: '1', toolName: 'other_probe', toolVersion: '1.0.0', permissions: ['other.read'], toolCapabilities: ['other.read'] }
    ], verifierBindings: [
      ...verifierBindings,
      { capabilityId: 'other', capabilityVersion: '1', toolName: 'verify_other', toolVersion: '1.0.0', toolCapabilities: ['other.verify'] }
    ]
  });
  assert.equal(
    withUnrelatedBindings.getCurrentProfileDigests({ workerAssignments: [{ id: 'researcher', version: '1.0.0' }], compiledPlan: committed.mission.compiledPlan }).missionExecutionBindingDigest,
    currentDigests.missionExecutionBindingDigest
  );
  const missingBindings = createDurableObjectMissionStore({
    storage: fakeStorage(), capabilityProfiles, botProfiles,
    executionBindings: [], verifierBindings: []
  });
  await missingBindings.append(command());
  await missingBindings.append(command({ type: 'mission.understanding_started', idempotencyKey: 'understanding-1', payload: {} }));
  await assert.rejects(() => missingBindings.append(command({
    type: 'mission.plan_committed', idempotencyKey: 'plan-without-bindings',
    payload: { plan }
  })), /MISSION_EXECUTION_BINDINGS_NOT_CONFIGURED/);
  assert.match(committed.mission.missionExecutionBindingDigest, /^[a-f0-9]{64}$/);
});

test('plan commit rejects caller-supplied identity and capability escalation', async () => {
  const store = createDurableObjectMissionStore({
    storage: fakeStorage(),
    capabilityProfiles
  });
  await store.append(command());
  await store.append(command({
    type: 'mission.understanding_started',
    idempotencyKey: 'understanding-1',
    payload: {}
  }));
  const escalated = missionPlan();
  escalated.tasks[0].permissions = ['workspace.write'];
  await assert.rejects(() => store.append(command({
    type: 'mission.plan_committed',
    idempotencyKey: 'plan-escalated',
    payload: { plan: escalated }
  })), /MISSION_TASK_PERMISSION_ESCALATION/);
  const wrongIdentity = { ...missionPlan(), projectId: 'attacker-project' };
  await assert.rejects(() => store.append(command({
    type: 'mission.plan_committed',
    idempotencyKey: 'plan-identity',
    payload: { plan: wrongIdentity }
  })), /MISSION_PLAN_IDENTITY_MISMATCH/);
  assert.equal((await store.listEvents({ projectId: 'project-1', missionId: 'mission-1' })).length, 2);
});


test('durable Mission store persists applied repair and verification-required events', async () => {
  const store = createDurableObjectMissionStore({ storage: fakeStorage() });
  await store.append(command({ payload: { goal: 'Repair this project safely' } }));
  const actionDigest = 'a'.repeat(64);
  const capsuleSha256 = 'b'.repeat(64);
  const applied = await store.append(command({
    type: 'mission.repair_candidate_applied',
    idempotencyKey: 'repair-applied:' + actionDigest,
    actor: { kind: 'system', id: 'repair-control-plane' },
    payload: {
      schema: 'nyaninja/repair-candidate-applied/v1',
      permitId: 'permit-1', actionDigest, candidateId: 'candidate-1',
      capsuleSha256, baselineSha256: 'c'.repeat(64),
      previousRevision: 7, revision: 8, appliedAt: '2026-12-08T00:00:00.000Z',
      files: [{ path: 'src/index.mjs', previousSha256: 'd'.repeat(64), sha256: 'e'.repeat(64), version: 2, revision: 8 }]
    }
  }));
  assert.equal(applied.created, true);
  assert.equal(applied.mission.lastRepairApplication.revision, 8);
  const required = await store.append(command({
    type: 'mission.repair_verification_required',
    idempotencyKey: 'repair-verification:' + actionDigest,
    actor: { kind: 'system', id: 'repair-control-plane' },
    payload: {
      actionDigest, capsuleSha256, sourceRevision: 8,
      requiredChecks: ['project_build', 'compiled_artifact_browser_run', 'independent_verifier'],
      status: 'awaiting_verification'
    }
  }));
  assert.equal(required.created, true);
  assert.equal(required.mission.repairVerification.status, 'awaiting_verification');
  const events = await store.listEvents({ projectId: 'project-1', missionId: 'mission-1' });
  assert.deepEqual(events.slice(-2).map(event => event.type), [
    'mission.repair_candidate_applied', 'mission.repair_verification_required'
  ]);
});

test('durable Mission store recovers every repair verification stage and its exact evidence binding', async () => {
  const store = createDurableObjectMissionStore({ storage: fakeStorage() });
  await store.append(command({ payload: { goal: 'Repair and verify this project' } }));
  const actionDigest = 'a'.repeat(64), capsuleSha256 = 'b'.repeat(64);
  await store.append(command({
    type: 'mission.repair_candidate_applied',
    idempotencyKey: 'repair-applied:' + actionDigest,
    actor: { kind: 'system', id: 'repair-control-plane' },
    payload: {
      schema: 'nyaninja/repair-candidate-applied/v1',
      permitId: 'permit-verification', actionDigest, candidateId: 'candidate-verification',
      capsuleSha256, baselineSha256: 'c'.repeat(64), previousRevision: 11, revision: 12,
      appliedAt: '2026-12-08T00:00:00.000Z',
      files: [{ path: 'src/index.mjs', previousSha256: 'd'.repeat(64), sha256: 'e'.repeat(64), version: 3, revision: 12 }]
    }
  }));
  await store.append(command({
    type: 'mission.repair_verification_required',
    idempotencyKey: 'repair-required:' + actionDigest,
    actor: { kind: 'system', id: 'repair-control-plane' },
    payload: {
      actionDigest, capsuleSha256, sourceRevision: 12,
      requiredChecks: ['project_build', 'compiled_artifact_browser_run', 'independent_verifier'],
      status: 'awaiting_verification'
    }
  }));
  const started = await store.append(command({
    type: 'mission.repair_verification_started',
    idempotencyKey: 'repair-start:' + actionDigest + ':1',
    actor: { kind: 'system', id: 'repair-verification-orchestrator' },
    payload: { actionDigest, capsuleSha256, sourceRevision: 12, snapshotDigest: 'f'.repeat(64), attempt: 1 }
  }));
  assert.equal(started.mission.repairVerification.status, 'running');
  const checks = [
    { checkId: 'project_build', status: 'passed', evidenceDigest: '1'.repeat(64), artifactDigest: '3'.repeat(64) },
    { checkId: 'compiled_artifact_browser_run', status: 'passed', evidenceDigest: '2'.repeat(64), artifactDigest: '3'.repeat(64), screenshotDigest: '4'.repeat(64) },
    { checkId: 'independent_verifier', status: 'passed', evidenceDigest: '4'.repeat(64), artifactDigest: '3'.repeat(64),
      verifierId: 'isolated-readonly-verifier', verifierDigest: '6'.repeat(64), verifierResultDigest: '7'.repeat(64) }
  ];
  for (const check of checks) {
    await store.append(command({
      type: 'mission.repair_check_recorded',
      idempotencyKey: 'repair-check:' + actionDigest + ':' + check.checkId + ':1',
      actor: { kind: 'system', id: 'repair-verification-orchestrator' },
      payload: {
        actionDigest, capsuleSha256, attempt: 1, workspaceRevision: 12, ...check
      }
    }));
  }
  const completed = await store.append(command({
    type: 'mission.repair_verification_completed',
    idempotencyKey: 'repair-complete:' + actionDigest + ':1',
    actor: { kind: 'system', id: 'repair-verification-orchestrator' },
    payload: { actionDigest, capsuleSha256, evidenceDigest: '5'.repeat(64), status: 'passed' }
  }));
  assert.equal(completed.mission.repairVerification.status, 'passed');
  assert.equal(completed.mission.repairVerification.attempt, 1);
  assert.equal(completed.mission.repairVerification.snapshotDigest, 'f'.repeat(64));
  assert.deepEqual(completed.mission.repairVerification.checks.map(check => check.id), [
    'project_build', 'compiled_artifact_browser_run', 'independent_verifier'
  ]);
  assert.equal((await store.getMission({ projectId: 'project-1', missionId: 'mission-1' })).repairVerification.status, 'passed');
});

test('a bot-assigned Mission cannot commit without trusted executor and verifier bindings', async () => {
  const botProfiles = [{
    id: 'researcher', version: '1.0.0', role: 'Research specialist',
    description: 'Collects source-bound facts.',
    mode: 'mission_worker', maxRisk: 'read',
    capabilities: [{ id: 'research', version: '1.0.0' }],
    permissions: ['web.read'], workspaceScope: 'none'
  }];
  const store = createDurableObjectMissionStore({
    storage: fakeStorage(), capabilityProfiles, botProfiles
  });
  await store.append(command());
  await store.append(command({ type: 'mission.understanding_started', idempotencyKey: 'understanding-1', payload: {} }));
  const plan = missionPlan();
  plan.tasks[0].worker = { id: 'researcher', version: '1.0.0' };
  await assert.rejects(() => store.append(command({
    type: 'mission.plan_committed', idempotencyKey: 'plan-worker-no-bindings',
    payload: { plan }
  })), /MISSION_EXECUTION_BINDINGS_NOT_CONFIGURED/);
  assert.equal((await store.listEvents({ projectId: 'project-1', missionId: 'mission-1' })).length, 2);
});

test('durable Bot Registry seeds trusted profiles, versions changes with CAS and retires without deleting history', async () => {
  const profile = {
    id: 'researcher', version: '1.0.0', role: 'Research specialist',
    description: 'Collects source-bound facts.', mode: 'mission_worker',
    maxRisk: 'read', capabilities: [{ id: 'research', version: '1.0.0' }],
    permissions: ['web.read'], workspaceScope: 'none', independentReviewRequired: true
  };
  const storage = fakeStorage();
  const createStore = () => createDurableObjectMissionStore({ storage, capabilityProfiles, botProfiles: [profile] });
  const store = createStore();
  assert.equal((await store.listBotProfiles())[0].status, 'active');
  assert.equal((await store.getBotProfile({ id: 'researcher' })).version, '1.0.0');
  await assert.rejects(() => store.registerBotProfile({
    profile: { ...profile, version: '2.0.0', description: 'Updated research specialist.' },
    expectedCurrentVersion: 'wrong', actor: { kind: 'owner', id: 'owner-1' }
  }), /MISSION_BOT_REGISTRY_VERSION_CONFLICT/);
  const updated = await store.registerBotProfile({
    profile: { ...profile, version: '2.0.0', description: 'Updated research specialist.' },
    expectedCurrentVersion: '1.0.0', actor: { kind: 'owner', id: 'owner-1' }
  });
  assert.equal(updated.status, 'active');
  assert.equal((await store.getBotProfile({ id: 'researcher' })).version, '2.0.0');
  assert.equal((await store.getBotProfile({ id: 'researcher', version: '1.0.0' })).status, 'superseded');
  await assert.rejects(() => store.registerBotProfile({
    profile: { ...profile, version: '3.0.0' },
    expectedCurrentVersion: '2.0.0', actor: { kind: 'system', id: 'worker' }
  }), /MISSION_BOT_REGISTRY_OWNER_REQUIRED/);
  await assert.rejects(() => store.registerBotProfile({
    profile: { ...profile, version: '1.0.0', description: 'Mutated immutable version.' },
    expectedCurrentVersion: '2.0.0', actor: { kind: 'owner', id: 'owner-1' }
  }), /MISSION_BOT_PROFILE_VERSION_CONFLICT/);
  const retired = await store.retireBotProfile({
    id: 'researcher', expectedCurrentVersion: '2.0.0', actor: { kind: 'owner', id: 'owner-1' }
  });
  assert.equal(retired.status, 'retired');
  assert.deepEqual(await store.listBotProfiles(), []);
  const history = await store.listBotProfiles({ includeRetired: true });
  assert.deepEqual(history.map(item => [item.version, item.status]), [['1.0.0', 'superseded'], ['2.0.0', 'retired']]);
  assert.equal((await store.getBotProfile({ id: 'researcher', version: '2.0.0' })).status, 'retired');
});

test('newly registered durable Bot Profiles can be assigned to subsequent Mission plans', async () => {
  const executionBindings = [{
    capabilityId: 'research', capabilityVersion: '1.0.0',
    toolName: 'read_probe', toolVersion: '1.0.0',
    permissions: ['web.read'], toolCapabilities: ['web.read']
  }];
  const verifierBindings = [{
    capabilityId: 'research', capabilityVersion: '1.0.0',
    toolName: 'verify_probe', toolVersion: '1.0.0',
    toolCapabilities: ['evidence.verify']
  }];
  const store = createDurableObjectMissionStore({
    storage: fakeStorage(), capabilityProfiles, executionBindings, verifierBindings
  });
  const profile = {
    id: 'researcher', version: '2.0.0', role: 'Research specialist',
    description: 'Created after deployment from the durable Bot Registry.',
    mode: 'mission_worker', maxRisk: 'read',
    capabilities: [{ id: 'research', version: '1.0.0' }],
    permissions: ['web.read'], workspaceScope: 'none', independentReviewRequired: true
  };
  await store.registerBotProfile({
    profile, expectedCurrentVersion: null, actor: { kind: 'owner', id: 'project-owner' }
  });
  await store.append(command());
  await store.append(command({
    type: 'mission.understanding_started', idempotencyKey: 'understanding-durable-bot', payload: {}
  }));
  const plan = missionPlan();
  plan.tasks[0].worker = { id: 'researcher', version: '2.0.0' };
  const committed = await store.append(command({
    type: 'mission.plan_committed', idempotencyKey: 'plan-durable-bot', payload: { plan }
  }));
  assert.deepEqual(committed.mission.compiledPlan.tasks[0].worker, { id: 'researcher', version: '2.0.0' });
  assert.match(committed.mission.botProfileDigest, /^[a-f0-9]{64}$/);
  assert.match(committed.mission.missionExecutionBindingDigest, /^[a-f0-9]{64}$/);
  const digests = store.getCurrentProfileDigests({
    workerAssignments: [{ id: 'researcher', version: '2.0.0' }],
    compiledPlan: committed.mission.compiledPlan
  });
  assert.equal(digests.botProfileDigest, committed.mission.botProfileDigest);
});

test('a deployment-staged Bot Profile version is activated only by an owner CAS transition', async () => {
  const v1 = {
    id: 'researcher', version: '1.0.0', role: 'Research specialist',
    description: 'Original profile.', mode: 'mission_worker', maxRisk: 'read',
    capabilities: [{ id: 'research', version: '1.0.0' }],
    permissions: ['web.read'], workspaceScope: 'none', independentReviewRequired: true
  };
  const v2 = { ...v1, version: '2.0.0', description: 'Staged immutable profile.' };
  const storage = fakeStorage();
  const first = createDurableObjectMissionStore({ storage, capabilityProfiles, botProfiles: [v1] });
  createDurableObjectMissionStore({ storage, capabilityProfiles, botProfiles: [v1, v2] });
  assert.equal((await first.getBotProfile({ id: 'researcher' })).version, '1.0.0');
  await first.registerBotProfile({
    profile: v2, expectedCurrentVersion: '1.0.0', actor: { kind: 'owner', id: 'project-owner' }
  });
  assert.equal((await first.getBotProfile({ id: 'researcher' })).version, '2.0.0');
  assert.equal((await first.getBotProfile({ id: 'researcher', version: '1.0.0' })).status, 'superseded');
});



test('durable Mission store persists adaptive experiment proposal evidence idempotently without changing lifecycle state', async () => {
  const store = createDurableObjectMissionStore({ storage: fakeStorage(), capabilityProfiles });
  await store.append(command());
  await store.append(command({
    type: 'mission.understanding_started',
    idempotencyKey: 'understanding-adaptive-proposal',
    payload: {}
  }));
  const committed = await store.append(command({
    type: 'mission.plan_committed',
    idempotencyKey: 'plan-adaptive-proposal',
    payload: { plan: missionPlan() }
  }));
  const proposal = command({
    type: 'mission.experiment_proposed',
    idempotencyKey: 'adaptive-experiment:' + 'a'.repeat(64),
    causationId: 'b'.repeat(64),
    payload: {
      proposalReceiptHash: 'b'.repeat(64),
      contractDigest: 'c'.repeat(64),
      productGenomeDigest: 'd'.repeat(64),
      planDigest: committed.mission.planDigest,
      runId: 'run-adaptive-proposal',
      attemptId: 'attempt-adaptive-proposal',
      generation: 1,
      stepCount: 2,
      executionStatus: 'not_run'
    }
  });
  const first = await store.append(proposal);
  assert.equal(first.created, true);
  assert.equal(first.mission.state, 'planned');
  assert.equal(first.mission.planDigest, committed.mission.planDigest);
  const duplicate = await store.append(proposal);
  assert.equal(duplicate.created, false);
  assert.equal(duplicate.mission.version, first.mission.version);
  assert.equal((await store.listEvents({ projectId: 'project-1', missionId: 'mission-1' })).length, 4);
});
