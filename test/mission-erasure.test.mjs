import test from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';
import { createHash } from 'node:crypto';

// RepairCoordinator extends the Workers DurableObject base class; give Node a minimal stand-in.
register('data:text/javascript,' + encodeURIComponent(`
export async function resolve(specifier, context, next) {
  if (specifier === 'cloudflare:workers') return { url: 'data:text/javascript,export class DurableObject { constructor(ctx, env) { this.ctx = ctx; this.env = env; } }', shortCircuit: true };
  return next(specifier, context);
}`));
const { RepairCoordinator } = await import('../src/runner/repair-coordinator.mjs');
const { handleRepairControlRequest } = await import('../src/runner/worker-api.mjs');
const { createChatLiveRunHost } = await import('../src/core/chat-live-run.mjs');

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
  let alarmAt = null;
  return {
    kv,
    // The async Durable Object API, for stores that use it (the connection vault).
    async get(key) { return kv.get(key); },
    async put(key, value) { kv.put(key, value); },
    async delete(key) { return kv.delete(key); },
    async list(options) { return new Map(kv.list(options)); },
    async getAlarm() { return alarmAt; },
    async setAlarm(at) { alarmAt = at; },
    async deleteAlarm() { alarmAt = null; },
    keys: () => [...rows.keys()],
    transactionSync(callback) {
      const before = new Map([...rows.entries()].map(([key, value]) => [key, structuredClone(value)]));
      try { return callback(); } catch (error) { rows = before; throw error; }
    }
  };
}
function fakeBucket() {
  const objects = new Map();
  return {
    objects,
    async head(key) { return objects.has(key) ? { size: objects.get(key).bytes.byteLength, customMetadata: objects.get(key).customMetadata } : null; },
    async put(key, bytes, options) { objects.set(key, { bytes, customMetadata: options?.customMetadata ?? {} }); },
    async get(key) { const object = objects.get(key); return object ? { size: object.bytes.byteLength, customMetadata: object.customMetadata, arrayBuffer: async () => object.bytes.buffer } : null; },
    async delete(key) { objects.delete(key); }
  };
}

const projectId = 'a'.repeat(32);
const otherProjectId = 'd'.repeat(32);
const png = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13]);

async function coordinatorWithTwoConversations() {
  const storage = fakeStorage();
  const bucket = fakeBucket();
  const coordinator = new RepairCoordinator({ storage }, {
    RUNNER_RECEIPT_SIGNING_KEY: Buffer.alloc(32, 7).toString('base64'),
    GAME_ASSETS: bucket
  });
  let n = 0;
  const event = (missionId, type, payload = {}, causationId = null) => coordinator.appendMissionEvent({
    projectId, missionId, type, payload, actor: { kind: 'operator', id: 'studio-chat' },
    correlationId: missionId, causationId, idempotencyKey: 'k' + (++n), occurredAt: new Date(Date.UTC(2026, 11, 7, 10, n)).toISOString()
  });
  for (const [missionId, runId] of [['mission-1', 'chat-run-1'], ['mission-1:copy', 'chat-run-copy'], ['mission-2', 'chat-run-2']]) {
    await event(missionId, 'mission.accepted', { goal: 'Goal of ' + missionId });
    await event(missionId, 'mission.agent_run_started', { runId, attemptId: 'attempt-' + runId }, runId);
    await event(missionId, 'mission.assistant_response', { message: 'Answer for ' + missionId, status: 'completed', runId }, runId);
    await coordinator.appendJournalEntry({ key: 'run:' + runId + ':000001', value: { runId, seq: 1, missionId } });
    await coordinator.createAgentIdempotency({ key: 'act_' + runId.replace(/[^a-z0-9]/g, ''), value: { runId, status: 'pending_approval', tool: 'web_read', arguments: {} } });
    storage.kv.put('nyaninja:agent-checkpoint:' + createHash('sha256').update(runId).digest('hex'), { version: 1, checkpoint: { runId } });
    await coordinator.createOwnerPermit({ projectId, missionId, ownerId: 'b'.repeat(64), action: { kind: 'tool.execute', toolName: 'publish', arguments: {} }, now: Date.now() });
    await coordinator.putMissionAttachment({ projectId, missionId, attachmentId: 'f'.repeat(64), contentType: 'image/png', bytes: png });
  }
  return { coordinator, storage, bucket };
}

test('erasing a conversation removes everything it owns and nothing that belongs to another one', async () => {
  const { coordinator, storage, bucket } = await coordinatorWithTwoConversations();
  assert.equal(bucket.objects.size, 3);

  const result = await coordinator.eraseMission({ projectId, missionId: 'mission-1' });
  assert.equal(result.ok, true);
  assert.deepEqual(result.erased, {
    events: 3, memories: 0, runs: 1, journalEntries: 1, checkpoints: 1, toolRecords: 1,
    permits: 1, tasks: 0, runnerJobs: 0, runnerArtifacts: 0,
    runnerArtifactObjectsPending: 0, verifierArtifactReads: 0,
    attachments: 1, attachmentObjectsPending: 0
  });

  assert.equal(await coordinator.getMission({ projectId, missionId: 'mission-1' }), null);
  assert.deepEqual(await coordinator.listMissionEvents({ projectId, missionId: 'mission-1' }), []);
  assert.deepEqual(await coordinator.listJournalEntries({ prefix: 'run:chat-run-1:' }), []);
  assert.equal(await coordinator.getAgentIdempotency({ key: 'act_chatrun1' }), null);
  assert.equal(bucket.objects.size, 2, 'the attached image bytes are gone from R2');
  const leftovers = storage.keys().filter(key => key.includes('mission-1') && !key.includes('mission-1:copy'));
  assert.deepEqual(leftovers, [], 'no key names the erased mission');
  const serialized = JSON.stringify([...storage.keys()].map(key => storage.kv.get(key)));
  assert.doesNotMatch(serialized, /Goal of mission-1"|Answer for mission-1"/, 'the conversation text is gone');

  // A Mission whose id starts with the erased one is a different conversation and is untouched.
  for (const [missionId, runId] of [['mission-1:copy', 'chat-run-copy'], ['mission-2', 'chat-run-2']]) {
    assert.ok(await coordinator.getMission({ projectId, missionId }), missionId + ' stays');
    assert.equal((await coordinator.listMissionEvents({ projectId, missionId })).length, 3);
    assert.equal((await coordinator.listJournalEntries({ prefix: 'run:' + runId + ':' })).length, 1);
    assert.ok(await coordinator.getAgentIdempotency({ key: 'act_' + runId.replace(/[^a-z0-9]/g, '') }));
  }
  const recent = await coordinator.listRecentMissions({ projectId, limit: 10 });
  assert.deepEqual(recent.missions.map(item => item.missionId).sort(), ['mission-1:copy', 'mission-2']);

  assert.deepEqual(await coordinator.eraseMission({ projectId, missionId: 'mission-1' }), { ok: false, error: 'MISSION_NOT_FOUND' });
  assert.deepEqual(await coordinator.eraseMission({ projectId: otherProjectId, missionId: 'mission-2' }), { ok: false, error: 'MISSION_NOT_FOUND' }, 'another project cannot erase it');
});

test('a conversation with a running attempt is not erased', async () => {
  const { coordinator } = await coordinatorWithTwoConversations();
  const now = Date.now();
  const lease = await coordinator.claimMissionRun({ missionId: 'mission-2', runId: 'chat-run-2', attemptId: 'attempt-2', now });
  assert.equal(lease.claimed, true);
  assert.deepEqual(await coordinator.eraseMission({ projectId, missionId: 'mission-2', now }), { ok: false, error: 'MISSION_RUN_ALREADY_ACTIVE' });
  assert.ok(await coordinator.getMission({ projectId, missionId: 'mission-2' }));
  await coordinator.settleMissionRun({
    missionId: 'mission-2', runId: 'chat-run-2', attemptId: 'attempt-2',
    generation: lease.generation, status: 'completed', now
  });
  assert.equal((await coordinator.eraseMission({ projectId, missionId: 'mission-2', now })).ok, true);
});

test('DELETE /missions/:id needs the project owner key and reports what was erased', async () => {
  const calls = [];
  const projectAccessKey = 'b'.repeat(64);
  const project = {
    async authorizeProjectAccess({ projectKey }) { return { authorized: projectKey === projectAccessKey }; },
    async eraseMission(input) {
      calls.push(input);
      if (input.missionId === 'busy') return { ok: false, error: 'MISSION_RUN_ALREADY_ACTIVE' };
      if (input.missionId === 'gone') return { ok: false, error: 'MISSION_NOT_FOUND' };
      return { ok: true, erased: { events: 4 } };
    }
  };
  const forgets = [];
  const env = {
    REPAIR_COORDINATOR: { getByName() { return project; } },
    CHAT_RUN_HOST: { getByName(name) { return { async fetch(url) { forgets.push([name, url]); return new Response('{}', { status: name.endsWith(':live') ? 409 : 200 }); } }; } }
  };
  const del = (missionId, key = projectAccessKey) => handleRepairControlRequest(new Request('https://studio.example/v1/projects/' + projectId + '/missions/' + encodeURIComponent(missionId), {
    method: 'DELETE', headers: key ? { 'x-nyaninja-project-key': key } : {}
  }), env);

  assert.equal((await del('mission-1', null)).status, 401);
  assert.equal(calls.length, 0, 'nothing is erased without the owner key');

  const ok = await del('mission-1');
  assert.equal(ok.status, 200);
  assert.deepEqual(await ok.json(), { ok: true, missionId: 'mission-1', erased: { events: 4 } });
  assert.deepEqual(calls.at(-1), { projectId, missionId: 'mission-1' });
  assert.deepEqual(forgets.at(-1), [projectId + ':mission-1', 'https://live-run/forget']);

  assert.equal((await del('busy')).status, 409);
  assert.equal((await del('gone')).status, 404);
  const before = calls.length;
  assert.equal((await del('live')).status, 409, 'a live run is never erased under its feet');
  assert.equal(calls.length, before);
  assert.equal((await del('../x')).status, 400);
});

test('the live run host forgets a finished run, but refuses while it is running', async () => {
  const stored = new Map();
  const storage = { get: async key => stored.get(key), put: async (key, value) => stored.set(key, value), delete: async key => stored.delete(key) };
  let release;
  const host = createChatLiveRunHost({
    storage, setAlarm: async () => {}, waitUntil: promise => promise,
    runChat: async () => new Response(new ReadableStream({ start(controller) { release = () => { controller.enqueue(new TextEncoder().encode('event: done\ndata: {"seq":1}\n\n')); controller.close(); }; } }), { headers: { 'content-type': 'text/event-stream' } })
  });
  await host.start({ url: 'https://x/api/chat', headers: {}, body: { message: 'hej', clientMessageId: 'c1' } });
  assert.equal((await host.forget()).status, 409);
  release();
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal((await host.forget()).status, 200);
  assert.equal(stored.size, 0, 'the run record with its message is gone');
});


test('mission erasure removes terminal Runner jobs and their undelivered outbox records', async () => {
  const { coordinator, storage } = await coordinatorWithTwoConversations();
  const runLease = await coordinator.claimMissionRun({ missionId: 'mission-1', runId: 'chat-run-1', attemptId: 'attempt-chat-run-1', now: Date.now() });
  assert.equal(runLease.claimed, true);
  const sourceCommitSha = 'c'.repeat(40);
  const evaluatorSha256 = createHash('sha256').update('frozen-runner-evaluator').digest('hex');
  const artifactDigest = createHash('sha256').update('candidate-artifact').digest('hex');
  const logsDigest = createHash('sha256').update('runner-logs').digest('hex');
  await coordinator.enqueue({
    runId: 'chat-run-1', projectId, missionId: 'mission-1',
    idempotencyKey: 'erase-proof-job',
    source: { repository: 'Neuralwiz/nyaninja', commitSha: sourceCommitSha },
    missionTask: { taskId: 'repair-source', planDigest: createHash('sha256').update('compiled-plan').digest('hex'),
      claimId: 'claim_0123456789abcdef' },
    task: { kind: 'source-repair', instructions: 'Repair the isolated candidate.', allowedWritePaths: ['src/repair/fixtures'] },
    evaluator: { id: 'frozen-evaluator', sha256: evaluatorSha256, argv: ['node', '--test', 'test/repair.test.mjs'] },
    workspaceSnapshot: { snapshotId: 'a'.repeat(32), revision: 12, manifestSha256: 'd'.repeat(64) }
  });
  const claim = await coordinator.claimNext({ runnerId: 'runner-for-erasure' });
  assert.ok(claim);
  const artifact = await coordinator.putRunnerArtifact({
    jobId: claim.job.jobId, runnerId: 'runner-for-erasure', leaseToken: claim.capability.token,
    files: [{ path: 'src/repair/fixtures/route.mjs', contentType: 'text/javascript',
      bytes: new TextEncoder().encode('export const repaired = true;') }]
  });
  await coordinator.submitResult({
    jobId: claim.job.jobId, runnerId: 'runner-for-erasure', leaseToken: claim.capability.token,
    result: {
      status: 'completed', executed: true, sourceCommitSha, evaluatorSha256,
      workspaceSnapshotDigest: claim.job.workspaceSnapshot.manifestSha256, argv: ['node', '--test', 'test/repair.test.mjs'],
      exitCode: 0, startedAt: '2026-12-07T10:00:00.000Z', finishedAt: '2026-12-07T10:00:04.000Z',
      artifactDigest: artifact.artifactDigest, logsDigest
    }
  });
  await coordinator.beginVerification({ jobId: claim.job.jobId, verifierId: 'independent-verifier' });
  const verifierArtifact = await coordinator.getRunnerArtifactForVerifier({
    jobId: claim.job.jobId, verifierId: 'independent-verifier'
  });
  assert.equal(verifierArtifact.artifactDigest, artifact.artifactDigest);
  await coordinator.completeVerification({
    jobId: claim.job.jobId, verifierId: 'independent-verifier', status: 'passed',
    evaluatorSha256, evidenceDigest: createHash('sha256').update('independent-evidence').digest('hex'),
    artifactDigest: artifact.artifactDigest
  });

  await coordinator.settleMissionRun({ missionId: 'mission-1', runId: 'chat-run-1', attemptId: 'attempt-chat-run-1', generation: runLease.generation, status: 'completed', now: Date.now() });
  const result = await coordinator.eraseMission({ projectId, missionId: 'mission-1' });
  assert.equal(result.ok, true);
  assert.equal(result.erased.runnerJobs, 1);
  assert.equal(storage.keys().filter(key => key.startsWith('nyaninja:runner:runner-job:')).length, 0);
});

test('mission erasure is retryable but never deletes a live Runner workspace', async () => {
  const { coordinator, storage } = await coordinatorWithTwoConversations();
  const runLease = await coordinator.claimMissionRun({ missionId: 'mission-1', runId: 'chat-run-1', attemptId: 'attempt-chat-run-1', now: Date.now() });
  assert.equal(runLease.claimed, true);
  await coordinator.enqueue({
    runId: 'chat-run-1', projectId, missionId: 'mission-1',
    idempotencyKey: 'erase-live-runner-job',
    source: { repository: 'Neuralwiz/nyaninja', commitSha: 'c'.repeat(40) },
    task: { kind: 'source-repair', instructions: 'Repair the isolated candidate.', allowedWritePaths: ['src/repair/fixtures'] },
    evaluator: {
      id: 'frozen-evaluator',
      sha256: createHash('sha256').update('frozen-runner-evaluator').digest('hex'),
      argv: ['node', '--test', 'test/repair.test.mjs']
    }
  });
  const claim = await coordinator.claimNext({ runnerId: 'runner-that-must-finish' });
  assert.ok(claim);
  const activeMission = await coordinator.eraseMission({ projectId, missionId: 'mission-1' });
  assert.deepEqual(activeMission, { ok: false, error: 'MISSION_RUN_ALREADY_ACTIVE' });
  await coordinator.settleMissionRun({ missionId: 'mission-1', runId: 'chat-run-1', attemptId: 'attempt-chat-run-1', generation: runLease.generation, status: 'unknown', now: Date.now() });
  const result = await coordinator.eraseMission({ projectId, missionId: 'mission-1' });
  assert.deepEqual(result, { ok: false, error: 'RUNNER_JOB_ALREADY_ACTIVE', runnerJobsPending: 1 });
  assert.ok(await coordinator.getMission({ projectId, missionId: 'mission-1' }));
  assert.equal(storage.keys().filter(key => key.startsWith('nyaninja:runner:runner-job:')).length, 1);
  const blockedRun = await coordinator.claimMissionRun({
    missionId: 'mission-1', runId: 'new-run', attemptId: 'new-attempt', now: Date.now()
  });
  assert.deepEqual(blockedRun, { claimed: false, reason: 'MISSION_ERASURE_IN_PROGRESS' });
  await assert.rejects(() => coordinator.enqueue({
    runId: 'chat-run-1', projectId, missionId: 'mission-1',
    idempotencyKey: 'late-enqueue',
    source: { repository: 'Neuralwiz/nyaninja', commitSha: 'c'.repeat(40) },
    task: { kind: 'source-repair', instructions: 'Must not enter an erasing Mission.', allowedWritePaths: ['src/repair/fixtures'] },
    evaluator: {
      id: 'frozen-evaluator',
      sha256: createHash('sha256').update('frozen-runner-evaluator').digest('hex'),
      argv: ['node', '--test', 'test/repair.test.mjs']
    }
  }), /RUNNER_MISSION_ERASING/);
});
