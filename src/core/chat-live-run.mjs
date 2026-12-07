// One live agent run per mission, owned by a Durable Object instead of the browser connection.
//
// The browser used to *be* the run: the agent loop executed inside the /api/chat request, so a
// phone that locked its screen or switched tab cancelled the work and left a lease that blocked
// the retry for minutes. Here the run is a stream the host reads itself. Browsers only subscribe:
// they replay the events they missed (by seq, within one epoch) and then follow live. If the host
// itself is reset (deploy, runtime update) the watchdog alarm relaunches the same message, and the
// server's mission recovery reuses every journaled tool result, so nothing runs twice.

export const LIVE_RUN_RULES = Object.freeze({
  watchdogMs: 30_000,          // how often a running host checks that its run is still alive
  wakeMs: 1_000,               // how soon a subscriber that finds no live run asks for a relaunch
  retainMs: 15 * 60_000,       // how long a finished run's events stay replayable
  heartbeatMs: 15_000,         // keep-alive for subscribers while the agent is quiet
  maxFrames: 20_000,           // replay window; older frames make a late subscriber fall back to the journal
  maxReplayBytes: 8 * 1024 * 1024, // bound retained SSE payload memory as well as frame count
  maxRelaunches: 20            // relaunches after resets (lease waits included) before the host gives up
});

export const LIVE_RUN_RECORD_KEY = 'nyaninja:live-run:v1';
const LEASE_BUSY = /MISSION_RUN_ALREADY_ACTIVE|MISSION_RUN_LEASE/;
const TERMINAL_EVENTS = new Set(['done', 'error']);
const SSE_HEADERS = Object.freeze({
  'content-type': 'text/event-stream; charset=utf-8',
  'cache-control': 'no-cache, no-store, no-transform',
  'x-accel-buffering': 'no'
});

export function parseSseFrame(frame) {
  let event = 'message', data = '';
  for (const line of String(frame).split(/\r?\n/)) {
    if (line.startsWith('event:')) event = line.slice(6).trim();
    else if (line.startsWith('data:')) data += line.slice(5).trim();
  }
  if (!data) return null;
  try { return { event, data: JSON.parse(data) }; } catch { return null; }
}

export function formatSseFrame(event, data, id = null) {
  return (id == null ? '' : 'id: ' + id + '\n') + 'event: ' + event + '\ndata: ' + JSON.stringify(data) + '\n\n';
}

function json(status, body) {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' } });
}

function isEventStream(response) {
  return response instanceof Response && response.ok && response.body &&
    /^text\/event-stream/i.test(response.headers.get('content-type') ?? '');
}

function leaseBusy(data) {
  return LEASE_BUSY.test(String(data?.error ?? '') + ' ' + String(data?.message ?? '') + ' ' + String(data?.diagnostic?.message ?? ''));
}

function canonicalJson(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return '[' + value.map(canonicalJson).join(',') + ']';
  return '{' + Object.keys(value).sort()
    .filter(key => value[key] !== undefined)
    .map(key => JSON.stringify(key) + ':' + canonicalJson(value[key]))
    .join(',') + '}';
}

async function fingerprintRequest(body) {
  const bytes = new TextEncoder().encode(canonicalJson(body));
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
}

function sameRequest(record, body, fingerprint) {
  return Boolean(record) &&
    (record.clientMessageId ?? null) === (body.clientMessageId ?? null) &&
    record.requestFingerprint === fingerprint;
}

function requestConflict(message = 'Det här meddelande-ID:t har redan använts med ett annat innehåll.') {
  return json(409, { ok: false, error: 'LIVE_RUN_IDEMPOTENCY_CONFLICT', message });
}

/**
 * @param {object} deps
 * @param {{get(key:string):Promise<any>, put(key:string, value:any):Promise<void>, delete(key:string):Promise<any>}} deps.storage
 * @param {(input:{url:string, headers:Record<string,string>, body:string}) => Promise<Response>} deps.runChat
 * @param {(at:number) => Promise<void>|void} deps.setAlarm
 * @param {(promise:Promise<unknown>) => void} deps.waitUntil
 */
export function createChatLiveRunHost({ storage, runChat, setAlarm, waitUntil, now = () => Date.now(), randomId = () => crypto.randomUUID(), rules = LIVE_RUN_RULES } = {}) {
  if (!storage || typeof runChat !== 'function' || typeof setAlarm !== 'function' || typeof waitUntil !== 'function') {
    throw new Error('LIVE_RUN_HOST_DEPENDENCIES_INVALID');
  }
  const encoder = new TextEncoder();
  // In-memory state. A Durable Object is unique, so "pump is set" means the run is alive right here.
  let pump = null;            // { epoch, message, clientMessageId, requestFingerprint, reader, stopped }
  let epoch = null, seq = 0, frames = [], replayBytes = 0, replayFloor = 0, finished = null;
  const subscribers = new Set();
  let heartbeat = null;

  const send = (subscriber, text) => {
    try { subscriber.enqueue(encoder.encode(text)); return true; }
    catch { subscribers.delete(subscriber); return false; }
  };
  const close = subscriber => { subscribers.delete(subscriber); try { subscriber.close(); } catch {} };
  const syncHeartbeat = () => {
    if (subscribers.size && !heartbeat) {
      heartbeat = setInterval(() => {
        for (const subscriber of [...subscribers]) send(subscriber, formatSseFrame('heartbeat', { alive: true, live: Boolean(pump) }));
      }, rules.heartbeatMs);
      heartbeat.unref?.();
    } else if (!subscribers.size && heartbeat) { clearInterval(heartbeat); heartbeat = null; }
  };
  const endAll = (status) => {
    for (const subscriber of [...subscribers]) {
      send(subscriber, formatSseFrame('live_end', { status, epoch }));
      close(subscriber);
    }
    syncHeartbeat();
  };

  const publish = (event, data) => {
    seq += 1;
    const text = formatSseFrame(event, { ...data, seq, epoch }, seq);
    const bytes = encoder.encode(text).byteLength;
    // Oversized events are still delivered live, but never retained in the replay buffer.
    // Advancing the floor makes a reconnecting client receive an explicit truncation response.
    if (bytes > rules.maxReplayBytes) {
      replayFloor = Math.max(replayFloor, seq);
    } else {
      frames.push({ seq, text, bytes });
      replayBytes += bytes;
      while (frames.length > rules.maxFrames || replayBytes > rules.maxReplayBytes) {
        const removed = frames.shift();
        if (!removed) break;
        replayBytes -= removed.bytes;
        replayFloor = Math.max(replayFloor, removed.seq);
      }
    }
    for (const subscriber of [...subscribers]) send(subscriber, text);
  };

  async function drain(reader, runEpoch, relaunch) {
    const decoder = new TextDecoder();
    let buffer = '', terminal = null, published = 0;
    const handle = raw => {
      const frame = parseSseFrame(raw);
      if (!frame || pump?.epoch !== runEpoch) return;
      const { event } = frame;
      const { seq: _seq, epoch: _epoch, ...data } = frame.data;
      if (event === 'heartbeat') {
        for (const subscriber of [...subscribers]) send(subscriber, formatSseFrame('heartbeat', { alive: true, live: true }));
        return;
      }
      // A relaunch that meets the dead attempt's lease is not an answer: wait for the lease instead.
      if (relaunch && published === 0 && event === 'error' && leaseBusy(data)) { terminal = 'lease_busy'; return; }
      published += 1;
      publish(event, data);
      if (TERMINAL_EVENTS.has(event)) terminal = event;
    };
    try {
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const parts = buffer.split(/\r?\n\r?\n/);
        buffer = parts.pop() ?? '';
        for (const part of parts) handle(part);
        if (terminal) break;
      }
      buffer += decoder.decode();
      if (buffer.trim() && !terminal) handle(buffer);
    } catch {}
    if (pump?.epoch !== runEpoch) return;
    const stopped = pump.stopped;
    pump = null;
    const record = await storage.get(LIVE_RUN_RECORD_KEY);
    if (!record || record.epoch !== runEpoch) return;
    if (stopped || terminal === 'done' || terminal === 'error') {
      finished = { status: stopped ? 'stopped' : terminal === 'done' ? 'completed' : 'failed', at: now() };
      // The project key is only needed to relaunch; a finished run forgets it.
      const { headers: _headers, body: _body, ...rest } = record;
      await storage.put(LIVE_RUN_RECORD_KEY, { ...rest, status: finished.status, finishedAt: finished.at });
      await setAlarm(finished.at + rules.retainMs);
      endAll(finished.status);
      return;
    }
    // The stream ended without an answer (lease still held, or the run was cut): the watchdog relaunches.
    await storage.put(LIVE_RUN_RECORD_KEY, { ...record, status: 'interrupted' });
    await setAlarm(now() + (terminal === 'lease_busy' ? rules.watchdogMs : rules.wakeMs));
  }

  async function launch(record, { relaunch, requestBody = null }) {
    const runEpoch = randomId();
    const next = { ...record, epoch: runEpoch, status: 'running', startedAt: now(), relaunches: relaunch ? (record.relaunches ?? 0) + 1 : 0 };
    delete next.finishedAt;
    await storage.put(LIVE_RUN_RECORD_KEY, next);
    await setAlarm(now() + rules.watchdogMs);
    let response;
    try { response = await runChat({ url: record.url, headers: record.headers, body: requestBody ?? JSON.stringify(record.body) }); }
    catch (error) { response = json(503, { ok: false, error: 'LIVE_RUN_START_FAILED', message: String(error?.message ?? error).slice(0, 160) }); }
    if (!isEventStream(response)) {
      // Rejected before any agent step (auth, validation, rate limit): nothing to keep alive.
      if (!relaunch) await storage.put(LIVE_RUN_RECORD_KEY, { ...next, headers: undefined, body: undefined, status: 'rejected', finishedAt: now() });
      return { response };
    }
    if (epoch !== runEpoch) {
      // A new epoch restarts numbering; subscribers that were waiting hear the reset first.
      epoch = runEpoch; seq = 0; frames = []; replayBytes = 0; replayFloor = 0; finished = null;
      for (const subscriber of [...subscribers]) send(subscriber, formatSseFrame('live_reset', { epoch }));
    }
    pump = { epoch: runEpoch, message: record.message, clientMessageId: record.clientMessageId ?? null, requestFingerprint: record.requestFingerprint ?? null, reader: response.body.getReader(), stopped: false };
    waitUntil(drain(pump.reader, runEpoch, relaunch));
    return { response: null };
  }

  function subscribe(after, knownEpoch) {
    let start = Number.isSafeInteger(after) && after >= 0 ? after : 0;
    const prefix = [];
    if (knownEpoch !== epoch || start > seq) { prefix.push(formatSseFrame('live_reset', { epoch })); start = 0; }
    const first = frames[0]?.seq ?? seq + 1;
    if (start < replayFloor || start + 1 < first) return json(410, { ok: false, error: 'LIVE_RUN_TRUNCATED', replayFloor });
    const replay = frames.filter(frame => frame.seq > start).map(frame => frame.text);
    let self;
    const stream = new ReadableStream({
      start(controller) {
        self = controller;
        for (const text of [...prefix, ...replay]) controller.enqueue(encoder.encode(text));
        if (!pump && finished) {
          controller.enqueue(encoder.encode(formatSseFrame('live_end', { status: finished.status, epoch })));
          controller.close();
          return;
        }
        subscribers.add(controller);
        syncHeartbeat();
      },
      cancel() { subscribers.delete(self); syncHeartbeat(); }
    });
    return new Response(stream, { status: 200, headers: { ...SSE_HEADERS, 'x-nyaninja-live-epoch': epoch ?? '' } });
  }

  return {
    /** Starts a run, or attaches to the identical one already running. Returns the subscriber stream or the rejection. */
    async start({ url, headers, body }) {
      if (!body || typeof body.message !== 'string') return json(400, { ok: false, error: 'CHAT_MESSAGE_INVALID' });
      const fingerprint = await fingerprintRequest(body);
      const record = await storage.get(LIVE_RUN_RECORD_KEY);
      if (pump) {
        if (sameRequest({ clientMessageId: pump.clientMessageId, requestFingerprint: pump.requestFingerprint }, body, fingerprint)) {
          return subscribe(0, null);
        }
        if (pump.clientMessageId && pump.clientMessageId === (body.clientMessageId ?? null)) return requestConflict();
        return json(409, { ok: false, error: 'MISSION_RUN_ALREADY_ACTIVE', message: 'NyaNinja arbetar redan med ett annat meddelande i den här sessionen. Vänta tills det är klart eller stoppa det.' });
      }
      // A client message ID is an idempotency key, not a hint based on visible prompt text.
      if (record && record.clientMessageId && record.clientMessageId === (body.clientMessageId ?? null)) {
        if (record.requestFingerprint !== fingerprint) return requestConflict();
        if (finished && frames.length) return subscribe(0, null);
        if (['completed', 'failed', 'stopped', 'abandoned'].includes(record.status)) {
          return json(409, { ok: false, error: 'LIVE_RUN_RESULT_NOT_REPLAYABLE', message: 'Det här uppdraget är redan avslutat. Hämta resultatet från uppdragshistoriken i stället för att starta om det.' });
        }
      }
      if (record && !record.clientMessageId && !(body.clientMessageId ?? null) &&
          record.requestFingerprint === fingerprint && finished && frames.length) return subscribe(0, null);
      const { images: _images, ...durableBody } = body;
      const result = await launch({
        url, headers,
        // Images live in the mission's attachment store; a relaunch reloads them from there.
        body: { ...durableBody, images: [] },
        message: body.message,
        clientMessageId: body.clientMessageId ?? null,
        requestFingerprint: fingerprint
      }, { relaunch: false, requestBody: JSON.stringify(body) }).catch(error => ({ response: json(503, { ok: false, error: 'LIVE_RUN_START_FAILED', message: String(error?.message ?? error).slice(0, 160) }) }));
      if (result.response) return result.response;
      return subscribe(0, epoch);
    },
    /** Follows the run from after `after` in `knownEpoch`; a different epoch replays the new one from its start. */
    async subscribe({ after = 0, epoch: knownEpoch = null } = {}) {
      if (pump || frames.length || finished) return subscribe(after, knownEpoch);
      const record = await storage.get(LIVE_RUN_RECORD_KEY);
      if (record && ['running', 'interrupted'].includes(record.status)) {
        // This instance was reset while the run was live: hold the subscriber and relaunch right away.
        await setAlarm(now() + rules.wakeMs);
        return subscribe(0, null);
      }
      return json(404, { ok: false, error: 'LIVE_RUN_NOT_FOUND' });
    },
    async stop() {
      const record = await storage.get(LIVE_RUN_RECORD_KEY);
      if (pump) {
        pump.stopped = true;
        try { await pump.reader.cancel('stopped by owner'); } catch {}
        return json(202, { ok: true, stopped: true });
      }
      if (record && ['running', 'interrupted'].includes(record.status)) {
        const { headers: _headers, body: _body, ...rest } = record;
        await storage.put(LIVE_RUN_RECORD_KEY, { ...rest, status: 'stopped', finishedAt: now() });
        return json(202, { ok: true, stopped: true });
      }
      return json(404, { ok: false, error: 'LIVE_RUN_NOT_FOUND' });
    },
    /** Watchdog: relaunches a run whose host was reset; forgets finished runs after the replay window. */
    async alarm() {
      const record = await storage.get(LIVE_RUN_RECORD_KEY);
      if (!record) return;
      if (['running', 'interrupted'].includes(record.status)) {
        if (pump) { await setAlarm(now() + rules.watchdogMs); return; }
        if ((record.relaunches ?? 0) >= rules.maxRelaunches || !record.body || !record.headers) {
          const { headers: _headers, body: _body, ...rest } = record;
          await storage.put(LIVE_RUN_RECORD_KEY, { ...rest, status: 'abandoned', finishedAt: now() });
          finished = { status: 'abandoned', at: now() };
          endAll('abandoned');
          await setAlarm(now() + rules.retainMs);
          return;
        }
        await launch(record, { relaunch: true });
        return;
      }
      const finishedAt = record.finishedAt ?? 0;
      if (now() - finishedAt >= rules.retainMs) {
        await storage.delete(LIVE_RUN_RECORD_KEY);
        if (!pump) { frames = []; replayBytes = 0; replayFloor = 0; finished = null; epoch = null; seq = 0; }
      } else await setAlarm(finishedAt + rules.retainMs);
    },
    state() { return { live: Boolean(pump), epoch, seq, frames: frames.length, replayBytes, replayFloor, subscribers: subscribers.size, finished }; }
  };
}
