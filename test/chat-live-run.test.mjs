import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createChatLiveRunHost, formatSseFrame, parseSseFrame, LIVE_RUN_RECORD_KEY, LIVE_RUN_RULES } from '../src/core/chat-live-run.mjs';

const tick = () => new Promise(resolve => setTimeout(resolve, 0));
const settle = async (n = 6) => { for (let i = 0; i < n; i++) await tick(); };

function memoryStorage() {
  const map = new Map();
  return {
    map,
    async get(key) { return map.has(key) ? structuredClone(map.get(key)) : undefined; },
    async put(key, value) { map.set(key, structuredClone(value)); },
    async delete(key) { return map.delete(key); }
  };
}

/** A fake /api/chat run: the test pushes SSE frames; cancel() records that the run was stopped. */
function fakeRun() {
  let controller;
  const run = { cancelled: false, calls: [] };
  run.response = () => new Response(new ReadableStream({
    start(c) { controller = c; },
    cancel() { run.cancelled = true; }
  }), { status: 200, headers: { 'content-type': 'text/event-stream; charset=utf-8' } });
  run.emit = (event, data, seq = 99) => controller.enqueue(new TextEncoder().encode(formatSseFrame(event, { ...data, seq }, seq)));
  run.end = () => controller.close();
  return run;
}

function harness({ runs = [], now = () => 1_000 } = {}) {
  const storage = memoryStorage();
  const alarms = [];
  const background = [];
  const calls = [];
  const host = createChatLiveRunHost({
    storage,
    runChat: async input => {
      calls.push(input);
      const next = runs.shift();
      if (!next) throw new Error('no run prepared');
      return typeof next === 'function' ? next() : next.response();
    },
    setAlarm: at => { alarms.push(at); },
    waitUntil: promise => { background.push(promise); },
    now,
    randomId: (() => { let i = 0; return () => 'epoch-' + (++i); })()
  });
  return { host, storage, alarms, background, calls };
}

/** Reads SSE frames from a Response as they arrive. */
function reader(response) {
  const r = response.body.getReader(), decoder = new TextDecoder();
  let buffer = '';
  const frames = [];
  let closed = false;
  const pump = (async () => {
    while (true) {
      const { value, done } = await r.read();
      if (done) { closed = true; return; }
      buffer += decoder.decode(value, { stream: true });
      const parts = buffer.split('\n\n'); buffer = parts.pop();
      for (const part of parts) { const frame = parseSseFrame(part); if (frame) frames.push(frame); }
    }
  })().catch(() => { closed = true; });
  return { frames, get closed() { return closed; }, cancel: () => r.cancel(), pump };
}

const body = (message, extra = {}) => ({ message, projectId: 'a'.repeat(32), missionId: 'm-1', clientMessageId: 'client-message-0001', images: [], ...extra });
const start = (host, message = 'Bygg ett slotspel', extra) => host.start({ url: 'https://nyaninja.test/api/chat', headers: { 'cf-connecting-ip': '1.2.3.4', 'x-nyaninja-project-key': 'k'.repeat(64) }, body: body(message, extra) });

test('a consumed Mission continuation grant reaches the existing host with its bounded wall clock', async () => {
  const run = fakeRun();
  const { host, calls, storage, alarms } = harness({ runs: [run] });
  const claimId = 'claim-1234567890abcdef';
  const continuation = {
    schema: 'nyaninja/mission-chat-continuation/v1',
    projectId: 'a'.repeat(32), missionId: 'm-1',
    authorizationId: 'authorization-123456',
    planDigest: 'b'.repeat(64), claimId,
    runId: 'mission-run-123456', attemptId: 'attempt-123456',
    generation: 4, maxRunMs: 45_000, continuationDeadlineAt: 46_000,
    maxToolCalls: 12, maxModelCostMicroUsd: 250_000
  };
  const response = await host.start({
    url: 'https://nyaninja.test/api/chat', headers: {},
    body: body('Original owner objective', { clientMessageId: 'mission-continuation-' + claimId }),
    continuation
  });
  assert.equal(response.status, 200);
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0].missionContinuation, continuation);
  const record = await storage.get(LIVE_RUN_RECORD_KEY);
  assert.equal(record.deadlineAt, 46_000);
  assert.equal(alarms[0], Math.min(1_000 + LIVE_RUN_RULES.watchdogMs, 46_000));
  await response.body.cancel();
});

test('the chat host rejects malformed continuation grants before any model launch', async () => {
  const { host, calls } = harness();
  const rejected = await host.start({
    url: 'https://nyaninja.test/api/chat', headers: {},
    body: body('Original owner objective', { clientMessageId: 'mission-continuation-claim-1234567890abcdef' }),
    continuation: {
      schema: 'nyaninja/mission-chat-continuation/v1',
      projectId: 'a'.repeat(32), missionId: 'm-1',
      claimId: 'claim-1234567890abcdef', maxRunMs: 0
    }
  });
  assert.equal(rejected.status, 403);
  assert.equal((await rejected.json()).error, 'MISSION_CONTINUATION_GRANT_INVALID');
  assert.equal(calls.length, 0);
});

test('the run belongs to the host: a subscriber that disconnects only stops listening', async () => {
  const run = fakeRun();
  const { host, storage } = harness({ runs: [run] });
  const first = reader(await start(host));
  run.emit('status', { label: 'Kartlägger workspace' });
  run.emit('heartbeat', { alive: true });
  run.emit('plan', { steps: 6 });
  await settle();
  assert.deepEqual(first.frames.map(f => [f.event, f.data.seq ?? null]), [['status', 1], ['heartbeat', null], ['plan', 2]],
    'events are renumbered by the host; heartbeats carry no sequence number');
  assert.equal(first.frames[0].data.epoch, 'epoch-1');
  await first.cancel(); // the phone locks its screen
  run.emit('status', { label: 'Designar slot-math' });
  run.emit('delta', { text: 'Klart: ' });
  await settle();
  assert.equal(run.cancelled, false, 'a disconnected browser never cancels the agent run');
  assert.equal(host.state().live, true);
  // Back again: only what was missed, from exactly after the last seen event.
  const second = reader(await host.subscribe({ after: 2, epoch: 'epoch-1' }));
  run.emit('delta', { text: 'spelet är byggt.' });
  run.emit('done', { status: 'completed', answer: 'Klart: spelet är byggt.' });
  run.end();
  await settle(12);
  assert.deepEqual(second.frames.map(f => [f.event, f.data.seq ?? null]),
    [['status', 3], ['delta', 4], ['delta', 5], ['done', 6], ['live_end', null]]);
  assert.equal(second.closed, true, 'a finished run closes its subscribers');
  const record = await storage.get(LIVE_RUN_RECORD_KEY);
  assert.equal(record.status, 'completed');
  assert.equal(record.headers, undefined, 'the project key is forgotten when the run finishes');
  assert.equal(record.body, undefined);
});


test('replay retention is bounded by bytes and reports gaps without hiding later contiguous events', async () => {
  const run = fakeRun();
  const { host } = harness({ runs: [run] });
  // Keep the replay budget deliberately small to exercise byte eviction deterministically.
  const bounded = createChatLiveRunHost({
    storage: memoryStorage(),
    runChat: async () => run.response(),
    setAlarm: () => {},
    waitUntil: () => {},
    now: () => 1_000,
    randomId: () => 'epoch-bounded',
    rules: { ...LIVE_RUN_RULES, maxFrames: 20, maxReplayBytes: 220 }
  });
  const active = await bounded.start({
    url: 'https://nyaninja.test/api/chat', headers: {},
    body: body('Bounded replay', { clientMessageId: 'bounded-message-01' })
  });
  await active.body.cancel();
  run.emit('status', { label: 'first-' + 'a'.repeat(70) });
  run.emit('status', { label: 'second-' + 'b'.repeat(70) });
  await settle();
  const state = bounded.state();
  assert.ok(state.replayBytes <= 220, 'retained replay bytes never exceed the configured budget');
  assert.ok(state.replayFloor >= 1, 'evicted sequence numbers advance the replay floor');
  const stale = await bounded.subscribe({ after: 0, epoch: 'epoch-bounded' });
  assert.equal(stale.status, 410, 'a cursor before the retained floor is explicitly rejected');
  assert.equal((await stale.json()).error, 'LIVE_RUN_TRUNCATED');

  // A new event after the floor remains replayable from the exact floor cursor.
  run.emit('status', { label: 'tail' });
  await settle();
  const caughtUp = reader(await bounded.subscribe({ after: bounded.state().replayFloor, epoch: 'epoch-bounded' }));
  await settle();
  assert.deepEqual(caughtUp.frames.map(frame => frame.data.label), ['tail']);
});

test('a late subscriber of a finished run gets the replay and the end marker', async () => {
  const run = fakeRun();
  const { host } = harness({ runs: [run] });
  await (await start(host)).body.cancel();
  run.emit('status', { label: 'a' }); run.emit('done', { status: 'completed', answer: 'ok' }); run.end();
  await settle(12);
  const late = reader(await host.subscribe({ after: 1, epoch: 'epoch-1' }));
  await settle(6);
  assert.deepEqual(late.frames.map(f => f.event), ['done', 'live_end']);
  const caughtUp = reader(await host.subscribe({ after: 2, epoch: 'epoch-1' }));
  await settle(6);
  assert.deepEqual(caughtUp.frames.map(f => f.event), ['live_end'], 'nothing missed: only the end marker');
});

test('concurrent identical starts share one reserved launch before the upstream stream exists', async () => {
  const run = fakeRun();
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  const { host, calls } = harness({ runs: [async () => { await gate; return run.response(); }] });
  const firstStart = start(host);
  await settle(12); // first request is inside runChat, before pump can be assigned
  const secondStart = start(host);
  await settle(12);
  release();
  const [first, second] = await Promise.all([firstStart, secondStart]);
  assert.equal(first.status, 200);
  assert.equal(second.status, 200);
  assert.equal(calls.length, 1, 'the reservation prevents a second paid agent run during launch');
  await Promise.all([first.body.cancel(), second.body.cancel()]);
});

test('a duplicate POST after a host reset marks the old run paused instead of launching it again', async () => {
  const firstRun = fakeRun();
  const storage = memoryStorage();
  const input = {
    url: 'https://nyaninja.test/api/chat',
    headers: {},
    body: body('Bygg ett slotspel')
  };
  const firstHost = createChatLiveRunHost({
    storage, runChat: async () => firstRun.response(), setAlarm: () => {}, waitUntil: () => {},
    now: () => 2_000, randomId: () => 'epoch-before-reset'
  });
  const first = await firstHost.start(input);
  await first.body.cancel();
  firstRun.emit('status', { label: 'arbetar' });
  await settle();
  assert.equal((await storage.get(LIVE_RUN_RECORD_KEY)).status, 'running');

  let restartedCalls = 0;
  const restartedHost = createChatLiveRunHost({
    storage, runChat: async () => { restartedCalls++; return fakeRun().response(); },
    setAlarm: () => {}, waitUntil: () => {}, now: () => 3_000,
    randomId: () => 'epoch-after-reset'
  });
  const duplicate = await restartedHost.start(input);
  assert.equal(duplicate.status, 409);
  assert.equal((await duplicate.json()).error, 'LIVE_RUN_PAUSED');
  assert.equal(restartedCalls, 0, 'the same idempotency key cannot relaunch a run whose host was reset');
  assert.equal((await storage.get(LIVE_RUN_RECORD_KEY)).status, 'paused');
});

test('a new owner message receives a host-issued proof only after the previous live pump is idle', async () => {
  const storage = memoryStorage();
  const firstRun = fakeRun();
  const secondRun = fakeRun();
  const calls = [];
  let clock = 2_000;
  const host = createChatLiveRunHost({
    storage,
    runChat: async input => {
      calls.push(input);
      return (calls.length === 1 ? firstRun : secondRun).response();
    },
    setAlarm: () => {}, waitUntil: () => {}, now: () => clock,
    randomId: (() => { let i = 0; return () => 'host-epoch-' + (++i); })()
  });
  const first = await start(host, 'Fortsätt bygget');
  await first.body.cancel();
  firstRun.end();
  await settle();
  assert.equal((await storage.get(LIVE_RUN_RECORD_KEY)).status, 'paused');
  clock += 1_000;
  const second = await start(host, 'Fortsätt bygget', { clientMessageId: 'client-message-0002' });
  assert.equal(second.status, 200);
  assert.equal(calls.length, 2);
  assert.deepEqual(calls[1].recoveryProof, {
    schema: 'nyaninja/live-run-termination-proof/v1',
    missionId: 'm-1',
    previousHostEpoch: 'host-epoch-1',
    observedStatus: 'idle',
    hostObservedIdle: true,
    observedAt: 3_000,
    nonce: 'host-epoch-2'
  });
  await second.body.cancel();
});

test('the same message again attaches to the running run; another message is refused', async () => {
  const run = fakeRun();
  const { host, calls } = harness({ runs: [run] });
  await (await start(host)).body.cancel();
  run.emit('status', { label: 'a' });
  await settle();
  const again = reader(await start(host));
  await settle();
  assert.equal(calls.length, 1, 'no second agent run is started');
  assert.deepEqual(again.frames.map(f => f.event), ['live_reset', 'status'], 'an attach replays the run from its start');
  const other = await start(host, 'Något annat');
  assert.equal(other.status, 409);
  assert.equal((await other.json()).error, 'LIVE_RUN_IDEMPOTENCY_CONFLICT',
    'reusing the same client message ID for different prompt content is an idempotency conflict');
});

test('active-run idempotency binds the client message ID to the complete request payload', async () => {
  const run = fakeRun();
  const { host, calls } = harness({ runs: [run] });
  const firstBody = body('Bygg', { options: { theme: 'dark', seed: 7 }, images: ['data:image/png;base64,AAAA'] });
  const first = await host.start({ url: 'https://nyaninja.test/api/chat', headers: {}, body: firstBody });
  await first.body.cancel();

  // Object key order is irrelevant, but the complete semantic payload must match.
  const reordered = body('Bygg', { options: { seed: 7, theme: 'dark' }, images: ['data:image/png;base64,AAAA'] });
  const attached = await host.start({ url: 'https://nyaninja.test/api/chat', headers: {}, body: reordered });
  assert.equal(attached.status, 200);
  assert.equal(calls.length, 1, 'identical requests attach instead of starting another agent');

  const changedImage = await host.start({
    url: 'https://nyaninja.test/api/chat', headers: {},
    body: body('Bygg', { options: { theme: 'dark', seed: 7 }, images: ['data:image/png;base64,BBBB'] })
  });
  assert.equal(changedImage.status, 409);
  assert.equal((await changedImage.json()).error, 'LIVE_RUN_IDEMPOTENCY_CONFLICT',
    'same visible prompt and client ID with different image content must not attach');
  assert.equal(calls.length, 1);
});

test('same prompt with a different client message ID is not mistaken for the same run', async () => {
  const run = fakeRun();
  const { host, calls } = harness({ runs: [run] });
  const first = await start(host);
  await first.body.cancel();
  const second = await start(host, 'Bygg ett slotspel', { clientMessageId: 'client-message-0002' });
  assert.equal(second.status, 409);
  assert.equal((await second.json()).error, 'MISSION_RUN_ALREADY_ACTIVE');
  assert.equal(calls.length, 1);
});

test('a completed client message ID cannot be replayed with altered content', async () => {
  const run = fakeRun();
  const { host, calls } = harness({ runs: [run] });
  await (await start(host)).body.cancel();
  run.emit('done', { status: 'completed', answer: 'klart' });
  run.end();
  await settle(12);
  const conflict = await start(host, 'Bygg ett slotspel', { options: { difficulty: 'hard' } });
  assert.equal(conflict.status, 409);
  assert.equal((await conflict.json()).error, 'LIVE_RUN_IDEMPOTENCY_CONFLICT');
  assert.equal(calls.length, 1);
});

test('stop reaches the agent run through the host', async () => {
  const run = fakeRun();
  const { host, storage } = harness({ runs: [run] });
  const live = reader(await start(host));
  run.emit('status', { label: 'a' });
  await settle();
  const stopped = await host.stop();
  assert.equal(stopped.status, 202);
  await settle(12);
  assert.equal(run.cancelled, true, 'the /api/chat stream is cancelled, which aborts the agent');
  assert.equal((await storage.get(LIVE_RUN_RECORD_KEY)).status, 'stopped');
  assert.equal(live.frames.at(-1).event, 'live_end');
  assert.equal(live.frames.at(-1).data.status, 'stopped');
});

test('a host reset never restarts the run: viewers and the watchdog only mark it paused, and no project key is kept', async () => {
  const first = fakeRun();
  const storage = memoryStorage();
  let calls = [];
  const make = runs => createChatLiveRunHost({
    storage,
    runChat: async input => { calls.push(input); return runs.shift().response(); },
    setAlarm: () => {}, waitUntil: () => {}, now: () => 5_000,
    randomId: (() => { let i = 0; return () => 'epoch-' + (++i); })()
  });
  const before = make([first]);
  await (await before.start({ url: 'https://nyaninja.test/api/chat', headers: { 'x-nyaninja-project-key': 'k'.repeat(64) }, body: body('Bygg', { images: ['data:image/png;base64,AAAA'] }) })).body.cancel();
  assert.equal(calls.length, 1, 'the owner\'s message started exactly one run');
  assert.doesNotMatch(JSON.stringify(await storage.get(LIVE_RUN_RECORD_KEY)), /kkkk|AAAA|Bygg"?,"images/, 'neither the project key nor the image is stored');
  first.emit('status', { label: 'a' });
  await settle();
  // Deploy: the object is reset. Its memory is gone; storage says the run was live.
  calls = [];
  const spare = fakeRun();
  const after = make([spare]);
  const viewed = await after.subscribe({ after: 1, epoch: 'epoch-1' });
  assert.equal(viewed.status, 404, 'looking at a dead run does not hold a stream open waiting for a relaunch');
  assert.equal((await viewed.json()).error, 'LIVE_RUN_PAUSED');
  await after.alarm();
  await (await after.subscribe({ after: 0, epoch: null })).text().catch(() => '');
  await after.alarm();
  assert.equal(calls.length, 0, 'viewing and the watchdog started no model run');
  const record = await storage.get(LIVE_RUN_RECORD_KEY);
  assert.equal(record.status, 'paused');
  assert.equal(record.headers, undefined);
  assert.equal(record.body, undefined);
});



test('an absolute wall-clock deadline stops a live run even when the owner is disconnected', async () => {
  let clock = 1_000;
  const run = fakeRun();
  const { host, storage, alarms, calls } = harness({ runs: [run], now: () => clock });
  const live = reader(await start(host));
  run.emit('status', { label: 'arbetar' });
  await settle();
  const started = await storage.get(LIVE_RUN_RECORD_KEY);
  assert.equal(started.deadlineAt, 1_000 + LIVE_RUN_RULES.maxWallClockMs);
  assert.equal(alarms[0], Math.min(1_000 + LIVE_RUN_RULES.watchdogMs, started.deadlineAt));

  await live.cancel(); // the browser disconnects; the server-owned run must still obey its deadline
  clock = started.deadlineAt;
  await host.alarm();
  await settle(12);

  assert.equal(run.cancelled, true, 'the host cancels the upstream model stream at the absolute deadline');
  const record = await storage.get(LIVE_RUN_RECORD_KEY);
  assert.equal(record.status, 'timed_out');
  assert.equal(record.finishedAt, clock);
  const duplicate = await start(host);
  assert.equal(duplicate.status, 200, 'an exact retry replays the terminal result instead of starting another paid run');
  await duplicate.body.cancel();
  assert.equal(calls.length, 1, 'replaying the expired run never launches another paid execution');
  const replay = reader(await host.subscribe({ after: 0, epoch: 'epoch-1' }));
  await settle();
  assert.ok(replay.frames.some(frame => frame.event === 'limit' && frame.data.reason === 'MAX_WALL_CLOCK_EXCEEDED'));
  assert.equal(replay.frames.at(-1).data.status, 'timed_out');
});

test('the watchdog marks an expired run timed out after a host reset instead of pausing it for manual recovery', async () => {
  const storage = memoryStorage();
  await storage.put(LIVE_RUN_RECORD_KEY, {
    epoch: 'epoch-expired', status: 'running', startedAt: 1_000, deadlineAt: 2_000,
    message: 'redacted', clientMessageId: 'old-message', requestFingerprint: 'a'.repeat(64)
  });
  const host = createChatLiveRunHost({
    storage, runChat: async () => { throw new Error('must not launch'); },
    setAlarm: () => {}, waitUntil: () => {}, now: () => 2_000
  });
  await host.alarm();
  const record = await storage.get(LIVE_RUN_RECORD_KEY);
  assert.equal(record.status, 'timed_out');
  assert.equal(record.finishedAt, 2_000);
  assert.equal(host.state().live, false);
});

test('the watchdog alarm of a live run only re-arms itself; a run that is cut stays paused', async () => {
  const run = fakeRun();
  const { host, storage, alarms, calls } = harness({ runs: [run] });
  const live = reader(await start(host));
  run.emit('status', { label: 'arbetar' });
  await settle();
  await host.alarm();
  assert.equal(calls.length, 1, 'the alarm of a live run starts nothing');
  assert.ok(alarms.length >= 2, 'it re-arms the watchdog');
  // The upstream stream ends without an answer (cut).
  run.end();
  await settle(12);
  assert.equal((await storage.get(LIVE_RUN_RECORD_KEY)).status, 'paused');
  assert.equal(live.frames.at(-1).event, 'live_end');
  assert.equal(live.frames.at(-1).data.status, 'paused');
  await host.alarm();
  await host.alarm();
  assert.equal(calls.length, 1, 'a cut run is not relaunched by any alarm');
  assert.equal((await host.subscribe({ after: 0, epoch: 'epoch-1' })).status, 200, 'the replay of what happened is still viewable');
  const stopped = await host.stop();
  assert.equal(stopped.status, 202, 'a paused run can be closed');
  assert.equal((await storage.get(LIVE_RUN_RECORD_KEY)).status, 'stopped');
});

test('a rejected start (auth, validation) is returned as is and keeps nothing alive', async () => {
  const { host, storage } = harness({ runs: [() => new Response('{"ok":false,"error":"PROJECT_ACCESS_DENIED"}', { status: 403, headers: { 'content-type': 'application/json' } })] });
  const rejected = await start(host);
  assert.equal(rejected.status, 403);
  const record = await storage.get(LIVE_RUN_RECORD_KEY);
  assert.equal(record.status, 'rejected');
  assert.equal(record.headers, undefined);
  assert.equal((await host.subscribe({ after: 0 })).status, 404);
  assert.equal((await (await host.subscribe({ after: 0 })).json()).error, 'LIVE_RUN_FAILED');
});

test('finished runs are forgotten after the replay window', async () => {
  let clock = 1_000;
  const run = fakeRun();
  const { host, storage } = harness({ runs: [run], now: () => clock });
  await (await start(host)).body.cancel();
  run.emit('done', { status: 'completed', answer: 'ok' }); run.end();
  await settle(12);
  clock += 15 * 60_000;
  await host.alarm();
  assert.equal(await storage.get(LIVE_RUN_RECORD_KEY), undefined);
  assert.equal((await host.subscribe({ after: 0 })).status, 404);
  assert.equal((await (await host.subscribe({ after: 0 })).json()).error, 'LIVE_RUN_NOT_FOUND');
});

test('a failed or finished record is not reported as missing after the host resets', async () => {
  const storage = memoryStorage();
  await storage.put(LIVE_RUN_RECORD_KEY, {
    epoch: 'epoch-failed', status: 'failed', startedAt: 1_000, finishedAt: 2_000,
    message: 'Inspect the repository', clientMessageId: 'client-message-failed', requestFingerprint: 'abc'
  });
  const host = createChatLiveRunHost({
    storage, runChat: async () => { throw new Error('must not relaunch'); },
    setAlarm: () => {}, waitUntil: () => {}, now: () => 3_000
  });
  const viewed = await host.subscribe({ after: 0 });
  assert.equal(viewed.status, 404);
  const body = await viewed.json();
  assert.equal(body.error, 'LIVE_RUN_FAILED');
  assert.equal(body.status, 'failed');
  const snapshot = await host.snapshot();
  assert.equal(snapshot.live, false);
  assert.equal(snapshot.status, 'failed');
  assert.equal(snapshot.recorded, true);
  assert.equal((await storage.get(LIVE_RUN_RECORD_KEY)).status, 'failed', 'snapshot never mutates a finished record');
});

test('the Worker hosts project chats in the live run host and exposes owner-only live routes', async () => {
  const api = await readFile(new URL('../src/runner/worker-api.mjs', import.meta.url), 'utf8');
  const config = JSON.parse(await readFile(new URL('../wrangler.jsonc', import.meta.url), 'utf8'));
  const worker = await readFile(new URL('../src/runner/worker.mjs', import.meta.url), 'utf8');
  assert.match(api, /if \(url\.pathname === '\/api\/chat'\) return await routeChat\(request, env\);/);
  assert.match(api, /authorizeProjectAccess\(\{ projectId, projectKey \}\)[\s\S]{0,700}liveRunHost\(env, projectId, missionId\)\.fetch\('https:\/\/live-run\/start'/,
    'the owner is authorized before the host is reached');
  assert.match(api, /const liveRunRoute = [\s\S]{0,400}authorizeProjectPreview\(request, projectId, env\)/);
  assert.ok(config.durable_objects.bindings.some(item => item.name === 'CHAT_RUN_HOST' && item.class_name === 'NyaNinjaChatRunHost'));
  assert.ok(config.migrations.some(item => item.tag === 'v4' && item.new_sqlite_classes.includes('NyaNinjaChatRunHost')));
  assert.match(worker, /export \{ NyaNinjaChatRunHost \} from '\.\/chat-run-host\.mjs';/);
});

test('mission deletion cannot race a reserved launch and stop cancels the eventual upstream stream', async () => {
  const run = fakeRun();
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  const { host, storage, calls } = harness({
    runs: [async () => { await gate; return run.response(); }]
  });

  const starting = start(host, 'Bygg ett projekt');
  await settle(12); // reservation exists, but runChat has not returned its stream yet
  assert.equal(calls.length, 1);
  const forgottenEarly = await host.forget();
  assert.equal(forgottenEarly.status, 409, 'forget refuses while the start reservation owns the mission');
  assert.equal((await storage.get(LIVE_RUN_RECORD_KEY)).status, 'running');

  const stopping = host.stop();
  await settle();
  release();
  const live = await starting;
  assert.equal(live.status, 200);
  const stopped = await stopping;
  assert.equal(stopped.status, 202);
  assert.equal(run.cancelled, true, 'stop waits for launch then cancels the upstream stream');
  await settle(12);
  assert.equal((await storage.get(LIVE_RUN_RECORD_KEY)).status, 'stopped');

  const forgotten = await host.forget();
  assert.equal(forgotten.status, 200, 'the mission can be forgotten after the run is actually stopped');
  assert.equal(await storage.get(LIVE_RUN_RECORD_KEY), undefined);
});


test('terminal run records survive duplicate POST after host reset without relaunch', async () => {
  for (const status of ['completed', 'failed', 'stopped', 'timed_out', 'abandoned']) {
    const run = fakeRun();
    const { host, storage } = harness({ runs: [run] });
    await (await start(host)).body.cancel();
    run.emit('done', { status: 'completed', answer: 'ok' });
    run.end();
    await settle(12);
    const record = await storage.get(LIVE_RUN_RECORD_KEY);
    await storage.put(LIVE_RUN_RECORD_KEY, { ...record, status });
    let calls = 0;
    const restarted = createChatLiveRunHost({ storage, runChat: async () => { calls++; throw new Error('unexpected launch'); }, setAlarm: () => {}, waitUntil: () => {} });
    const duplicate = await start(restarted);
    assert.equal(duplicate.status, 409);
    assert.equal((await duplicate.json()).error, 'LIVE_RUN_RESULT_NOT_REPLAYABLE');
    assert.equal((await storage.get(LIVE_RUN_RECORD_KEY)).status, status);
    assert.equal(calls, 0);
  }
});

test('an unauthorized alarm still never relaunches a cut run; an authorized wake is opt-in', async () => {
  const run = fakeRun();
  const wakes = [];
  const storage = memoryStorage();
  const host = createChatLiveRunHost({
    storage,
    runChat: async () => run.response(),
    setAlarm: () => {},
    waitUntil: () => {},
    continueAuthorized: async input => { wakes.push(input); },
    now: () => 1_000,
    randomId: (() => { let i = 0; return () => 'epoch-' + (++i); })()
  });
  await (await start(host)).body.cancel();
  run.end();
  await settle(12);
  assert.equal((await storage.get(LIVE_RUN_RECORD_KEY)).status, 'paused');
  await host.alarm();
  assert.equal(wakes.length, 1);
  await host.alarm();
  assert.equal(wakes.length, 1, 'a continuation wake is attempted once');
});

test('a failed done event stays failed and does not arm continuation wake', async () => {
  const run = fakeRun();
  const wakes = [];
  const storage = memoryStorage();
  const host = createChatLiveRunHost({
    storage,
    runChat: async () => run.response(),
    setAlarm: () => {},
    waitUntil: () => {},
    continueAuthorized: async input => { wakes.push(input); },
    now: () => 1_000,
    randomId: (() => { let i = 0; return () => 'epoch-' + (++i); })()
  });
  const live = reader(await start(host));
  run.emit('done', { status: 'failed', reason: 'XAI_CREDITS_EXHAUSTED', answer: 'stopped' });
  run.end();
  await settle(12);
  const record = await storage.get(LIVE_RUN_RECORD_KEY);
  assert.equal(record.status, 'failed');
  assert.equal(record.continuationWake, false);
  assert.equal(live.frames.at(-1).event, 'live_end');
  assert.equal(live.frames.at(-1).data.status, 'failed');
  await host.alarm();
  assert.equal(wakes.length, 0, 'failed runs stay idle');
  const viewed = await host.subscribe({ after: 0, epoch: 'epoch-1' });
  assert.equal(viewed.status, 200, 'failed run events remain replayable during retention');
});

test('a cancelled done event is recorded as stopped and does not arm continuation wake', async () => {
  const run = fakeRun();
  const wakes = [];
  const storage = memoryStorage();
  const host = createChatLiveRunHost({
    storage,
    runChat: async () => run.response(),
    setAlarm: () => {},
    waitUntil: () => {},
    continueAuthorized: async input => { wakes.push(input); },
    now: () => 1_000,
    randomId: (() => { let i = 0; return () => 'epoch-' + (++i); })()
  });
  await (await start(host)).body.cancel();
  run.emit('done', { status: 'cancelled', answer: 'stopped' });
  run.end();
  await settle(12);
  const record = await storage.get(LIVE_RUN_RECORD_KEY);
  assert.equal(record.status, 'stopped');
  assert.equal(record.continuationWake, false);
  await host.alarm();
  assert.equal(wakes.length, 0);
});

