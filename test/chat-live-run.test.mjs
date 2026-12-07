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

test('a host reset relaunches the same message without the image, and subscribers hear the new epoch', async () => {
  const first = fakeRun();
  const storage = memoryStorage();
  const alarms = [];
  let calls = [];
  const make = runs => createChatLiveRunHost({
    storage,
    runChat: async input => { calls.push(input); return runs.shift().response(); },
    setAlarm: at => { alarms.push(at); }, waitUntil: () => {}, now: () => 5_000,
    randomId: (() => { let i = 0; return () => 'epoch-' + (++i) + '-' + runs.length; })()
  });
  const before = make([first]);
  await (await before.start({ url: 'https://nyaninja.test/api/chat', headers: { 'x-nyaninja-project-key': 'k'.repeat(64) }, body: body('Bygg', { images: ['data:image/png;base64,AAAA'] }) })).body.cancel();
  assert.match(calls[0].body, /AAAA/, 'the first launch carries the image');
  first.emit('status', { label: 'a' });
  await settle();
  // Deploy: the object is reset. Its memory is gone; storage says the run was live.
  const second = fakeRun();
  const after = make([second]);
  calls = [];
  const waiting = reader(await after.subscribe({ after: 1, epoch: 'epoch-1-0' }));
  assert.equal(alarms.at(-1), 5_000 + 1_000, 'a subscriber that finds no live run asks for a relaunch at once');
  await after.alarm();
  assert.equal(calls.length, 1);
  const relaunched = JSON.parse(calls[0].body);
  assert.equal(relaunched.message, 'Bygg');
  assert.deepEqual(relaunched.images, [], 'images are reloaded from the mission attachment store, not kept here');
  assert.equal(calls[0].headers['x-nyaninja-project-key'], 'k'.repeat(64));
  second.emit('status', { label: 'Fortsätter' });
  await settle();
  const events = waiting.frames.map(f => f.event);
  assert.equal(events.filter(e => e === 'live_reset').length >= 1, true);
  assert.equal(events.at(-1), 'status');
  assert.equal(waiting.frames.at(-1).data.seq, 1, 'a new epoch numbers from one');
  assert.equal((await storage.get(LIVE_RUN_RECORD_KEY)).relaunches, 1);
});

test('a relaunch that meets the dead attempt\'s lease waits instead of reporting an error', async () => {
  const storage = memoryStorage();
  await storage.put(LIVE_RUN_RECORD_KEY, { status: 'running', epoch: 'old', url: 'https://nyaninja.test/api/chat', headers: { 'x-nyaninja-project-key': 'k'.repeat(64) }, body: body('Bygg'), message: 'Bygg', relaunches: 0 });
  const busy = fakeRun();
  const alarms = [];
  const host = createChatLiveRunHost({
    storage, runChat: async () => busy.response(), setAlarm: at => { alarms.push(at); },
    waitUntil: () => {}, now: () => 10_000, randomId: () => 'epoch-new'
  });
  const waiting = reader(await host.subscribe({ after: 0, epoch: null }));
  await host.alarm();
  busy.emit('error', { error: 'AGENT_RUN_FAILED', diagnostic: { message: 'MISSION_RUN_ALREADY_ACTIVE' } });
  busy.end();
  await settle(12);
  assert.equal(waiting.frames.some(f => f.event === 'error'), false, 'the lease wait is not shown as a failure');
  assert.equal((await storage.get(LIVE_RUN_RECORD_KEY)).status, 'interrupted');
  assert.equal(alarms.at(-1), 10_000 + 30_000, 'the watchdog tries again after the lease interval');
});

test('a rejected start (auth, validation) is returned as is and keeps nothing alive', async () => {
  const { host, storage } = harness({ runs: [() => new Response('{"ok":false,"error":"PROJECT_ACCESS_DENIED"}', { status: 403, headers: { 'content-type': 'application/json' } })] });
  const rejected = await start(host);
  assert.equal(rejected.status, 403);
  const record = await storage.get(LIVE_RUN_RECORD_KEY);
  assert.equal(record.status, 'rejected');
  assert.equal(record.headers, undefined);
  assert.equal((await host.subscribe({ after: 0 })).status, 404);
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
