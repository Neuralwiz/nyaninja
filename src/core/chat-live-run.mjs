// One live agent run per mission, owned by a Durable Object instead of the browser connection.
//
// The browser used to *be* the run: the agent loop executed inside the /api/chat request, so a
// phone that locked its screen or switched tab cancelled the work and left a lease that blocked
// the retry for minutes. Here the run is a stream the host reads itself. Browsers only subscribe:
// they replay the events they missed (by seq, within one epoch) and then follow live.
//
// A new owner message starts a run through POST /start. Viewing, page loads and a live
// watchdog never relaunch work. If the host is reset or the run is cut, the run is marked
// "paused". After a completed, paused, or reset/interrupted record, one bounded compiled-plan
// continuation may wake when continueAuthorized is provided; stopped, failed and
// timed-out runs stay idle. Unknown task outcomes stay fail-closed and never auto-resume.
// If that first wake finds Runner settlement still pending, the project coordinator alarm
// may ask the same host to try again after settlement for owner-authorized grants.
// Recovery reuses journaled tool results, so a completed or unknown effect is not
// executed again. An expired lease alone never authorizes resume.
// After a host reset, a finished record is reported as ended or failed rather than
// LIVE_RUN_NOT_FOUND, so Studio can show why the turn stopped. Snapshot reads never
// start, pause or resume a paid run.

export const LIVE_RUN_RULES = Object.freeze({
  watchdogMs: 30_000,          // how often a running host checks that its run is still alive
  maxWallClockMs: 15 * 60_000, // absolute lifetime; matches the continuation wakeup ceiling
  retainMs: 15 * 60_000,       // how long a finished run's events stay replayable
  heartbeatMs: 15_000,         // keep-alive for subscribers while the agent is quiet
  maxFrames: 20_000,           // replay window; older frames make a late subscriber fall back to the journal
  maxReplayBytes: 8 * 1024 * 1024 // bound retained SSE payload memory as well as frame count
});

export const LIVE_RUN_RECORD_KEY = 'nyaninja:live-run:v1';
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
export function createChatLiveRunHost({ storage, runChat, setAlarm, waitUntil, continueAuthorized = null, now = () => Date.now(), randomId = () => crypto.randomUUID(), rules = LIVE_RUN_RULES } = {}) {
  if (!storage || typeof runChat !== 'function' || typeof setAlarm !== 'function' || typeof waitUntil !== 'function') {
    throw new Error('LIVE_RUN_HOST_DEPENDENCIES_INVALID');
  }
  if (continueAuthorized != null && typeof continueAuthorized !== 'function') {
    throw new Error('LIVE_RUN_HOST_DEPENDENCIES_INVALID');
  }
  const encoder = new TextEncoder();
  // In-memory state. A Durable Object is unique, so "pump is set" means the run is alive right here.
  let pump = null;            // { epoch, message, clientMessageId, requestFingerprint, reader, stopped }
  // Reserve the start before the first awaited launch step. Durable Objects can interleave
  // concurrent requests at awaits, so `pump` alone leaves a window for duplicate paid runs.
  let starting = null;         // { clientMessageId, requestFingerprint, promise }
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

  async function drain(reader, runEpoch) {
    const decoder = new TextDecoder();
    let buffer = '', terminal = null, terminalStatus = null;
    const handle = raw => {
      const frame = parseSseFrame(raw);
      if (!frame || pump?.epoch !== runEpoch) return;
      const { event } = frame;
      const { seq: _seq, epoch: _epoch, ...data } = frame.data;
      if (event === 'heartbeat') {
        for (const subscriber of [...subscribers]) send(subscriber, formatSseFrame('heartbeat', { alive: true, live: true }));
        return;
      }
      publish(event, data);
      if (TERMINAL_EVENTS.has(event)) {
        terminal = event;
        terminalStatus = typeof data?.status === 'string' ? data.status : null;
      }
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
    const stopReason = pump.stopReason;
    pump = null;
    const record = await storage.get(LIVE_RUN_RECORD_KEY);
    if (!record || record.epoch !== runEpoch) return;
    if (stopped || terminal === 'done' || terminal === 'error') {
      const status = stopped
        ? (stopReason === 'wall_clock_limit' ? 'timed_out' : 'stopped')
        : terminal === 'done'
          ? (terminalStatus === 'failed' ? 'failed' : terminalStatus === 'cancelled' ? 'stopped' : terminalStatus === 'blocked' ? 'paused' : 'completed')
          : 'failed';
      finished = { status, at: now() };
      const continuationWake = Boolean(continueAuthorized) && status === 'completed';
      await storage.put(LIVE_RUN_RECORD_KEY, { ...record, status: finished.status, finishedAt: finished.at, continuationWake, continuationWakeAttempts: 0 });
      await setAlarm(continuationWake ? finished.at + 2_000 : finished.at + rules.retainMs);
      endAll(finished.status);
      return;
    }
    // The stream ended without an answer. The same POST is never replayed. An owner-authorized
    // Mission may later continue from a settled checkpoint; an unauthorized pause stays idle.
    finished = { status: 'paused', at: now() };
    const continuationWake = Boolean(continueAuthorized);
    await storage.put(LIVE_RUN_RECORD_KEY, { ...record, status: 'paused', finishedAt: finished.at, continuationWake, continuationWakeAttempts: 0 });
    await setAlarm(continuationWake ? finished.at + 2_000 : finished.at + rules.retainMs);
    endAll('paused');
  }

  /** A model run begins only from an owner message or an exact, consumed Mission continuation grant. */
  async function launch({ url, headers, requestBody, message, clientMessageId, requestFingerprint, recoveryProof, continuation = null, projectId = null, missionId = null }) {
    const runEpoch = randomId();
    // Only metadata is kept: no project key and no request body outlive the request they belong to.
    const startedAt = now();
    const maxWallClockMs = continuation
      ? Math.min(continuation.maxRunMs, continuation.continuationDeadlineAt - startedAt)
      : (Number.isSafeInteger(rules.maxWallClockMs) && rules.maxWallClockMs > 0
        ? rules.maxWallClockMs : LIVE_RUN_RULES.maxWallClockMs);
    const next = {
      epoch: runEpoch, status: 'running', startedAt, deadlineAt: startedAt + maxWallClockMs,
      message, clientMessageId, requestFingerprint,
      projectId: typeof projectId === 'string' ? projectId : null,
      missionId: typeof missionId === 'string' ? missionId : null
    };
    await storage.put(LIVE_RUN_RECORD_KEY, next);
    await setAlarm(Math.min(now() + rules.watchdogMs, next.deadlineAt));
    let response;
    try { response = await runChat({ url, headers, body: requestBody, epoch: runEpoch, hostDeadlineAt: next.deadlineAt, recoveryProof: recoveryProof ?? null, missionContinuation: continuation }); }
    catch (error) { response = json(503, { ok: false, error: 'LIVE_RUN_START_FAILED', message: String(error?.message ?? error).slice(0, 160) }); }
    if (!isEventStream(response)) {
      // Rejected before any agent step (auth, validation, rate limit): nothing to keep alive.
      await storage.put(LIVE_RUN_RECORD_KEY, { ...next, status: 'rejected', finishedAt: now() });
      return { response };
    }
    if (epoch !== runEpoch) {
      // A new epoch restarts numbering; subscribers that were waiting hear the reset first.
      epoch = runEpoch; seq = 0; frames = []; replayBytes = 0; replayFloor = 0; finished = null;
      for (const subscriber of [...subscribers]) send(subscriber, formatSseFrame('live_reset', { epoch }));
    }
    pump = { epoch: runEpoch, message, clientMessageId: clientMessageId ?? null, requestFingerprint: requestFingerprint ?? null, reader: response.body.getReader(), stopped: false, stopReason: null, drainPromise: null };
    pump.drainPromise = drain(pump.reader, runEpoch);
    waitUntil(pump.drainPromise);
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
    async start({ url, headers, body, continuation = null }) {
      if (!body || typeof body.message !== 'string') return json(400, { ok: false, error: 'CHAT_MESSAGE_INVALID' });
      if (continuation != null && (
        continuation.schema !== 'nyaninja/mission-chat-continuation/v1' ||
        continuation.projectId !== body.projectId || continuation.missionId !== body.missionId ||
        typeof continuation.authorizationId !== 'string' || typeof continuation.planDigest !== 'string' ||
        !/^[a-f0-9]{64}$/.test(continuation.planDigest) ||
        typeof continuation.claimId !== 'string' || typeof continuation.runId !== 'string' ||
        typeof continuation.attemptId !== 'string' || !Number.isSafeInteger(continuation.generation) ||
        !Number.isSafeInteger(continuation.maxRunMs) || continuation.maxRunMs < 1_000 || continuation.maxRunMs > 15 * 60_000 ||
        !Number.isSafeInteger(continuation.continuationDeadlineAt) || continuation.continuationDeadlineAt <= now() + 999 ||
        !Number.isSafeInteger(continuation.maxToolCalls) || continuation.maxToolCalls < 1 || continuation.maxToolCalls > 500 ||
        !Number.isSafeInteger(continuation.maxModelCostMicroUsd) || continuation.maxModelCostMicroUsd < 0 ||
        continuation.maxModelCostMicroUsd > 100_000_000 ||
        body.clientMessageId !== 'mission-continuation-' + continuation.claimId
      )) return json(403, { ok: false, error: 'MISSION_CONTINUATION_GRANT_INVALID' });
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
      if (starting) {
        if (!sameRequest(starting, body, fingerprint)) {
          return json(409, { ok: false, error: 'MISSION_RUN_ALREADY_ACTIVE', message: 'NyaNinja håller redan på att starta en annan körning i den här sessionen.' });
        }
        const result = await starting.promise;
        if (result.response) return result.response.clone();
        return subscribe(0, result.epoch);
      }
      if (record && record.clientMessageId && record.clientMessageId === (body.clientMessageId ?? null)) {
        if (record.requestFingerprint !== fingerprint) return requestConflict();
        if (finished && frames.length) return subscribe(0, null);
        if (['running', 'interrupted', 'paused'].includes(record.status)) {
          // The Durable Object was reset after recording the start. Replaying the same POST
          // must not turn a lost response into a second model/tool execution.
          const paused = { ...record, status: 'paused', finishedAt: record.finishedAt ?? now() };
          await storage.put(LIVE_RUN_RECORD_KEY, paused);
          await setAlarm(paused.finishedAt + rules.retainMs);
          return json(409, { ok: false, error: 'LIVE_RUN_PAUSED', message: 'Den tidigare körningen avbröts när servern startades om. Hämta uppdragshistoriken och fortsätt uttryckligen i stället för att skicka samma startförfrågan igen.' });
        }
        if (['completed', 'failed', 'stopped', 'abandoned', 'timed_out'].includes(record.status)) {
          return json(409, { ok: false, error: 'LIVE_RUN_RESULT_NOT_REPLAYABLE', message: 'Det här uppdraget är redan avslutat. Hämta resultatet från uppdragshistoriken i stället för att starta om det.' });
        }
      }
      if (record && !record.clientMessageId && !(body.clientMessageId ?? null) &&
          record.requestFingerprint === fingerprint && finished && frames.length) return subscribe(0, null);
      // This proof is minted only after the Durable Object has established that no pump or
      // concurrent start owns the Mission. It is bound to the exact previous live-run epoch.
      const recoveryProof = record && ['running', 'interrupted', 'paused'].includes(record.status)
        ? {
            schema: 'nyaninja/live-run-termination-proof/v1',
            missionId: typeof body.missionId === 'string' ? body.missionId : null,
            previousHostEpoch: record.epoch,
            observedStatus: 'idle',
            hostObservedIdle: pump === null && starting === null,
            observedAt: now(),
            nonce: randomId()
          }
        : null;
      const reservation = {
        clientMessageId: body.clientMessageId ?? null,
        requestFingerprint: fingerprint,
        promise: null
      };
      starting = reservation;
      reservation.promise = launch({
        url, headers, requestBody: JSON.stringify(body),
        message: body.message,
        clientMessageId: body.clientMessageId ?? null,
        requestFingerprint: fingerprint,
        recoveryProof,
        continuation,
        projectId: typeof body.projectId === 'string' ? body.projectId : null,
        missionId: typeof body.missionId === 'string' ? body.missionId : null
      }).catch(error => ({ response: json(503, { ok: false, error: 'LIVE_RUN_START_FAILED', message: String(error?.message ?? error).slice(0, 160) }) }))
        .then(result => ({ ...result, epoch }));
      const result = await reservation.promise;
      if (starting === reservation) starting = null;
      if (result.response) return result.response;
      return subscribe(0, result.epoch);
    },
    /** Follows the run from after `after` in `knownEpoch`; a different epoch replays the new one from its start. */
    async subscribe({ after = 0, epoch: knownEpoch = null } = {}) {
      if (pump || frames.length || finished) return subscribe(after, knownEpoch);
      const record = await storage.get(LIVE_RUN_RECORD_KEY);
      if (record && ['running', 'interrupted'].includes(record.status)) {
        // This instance was reset while the run was live. Looking at it must never restart it (that spends
        // model credits): it is recorded as paused and the viewer is told so. A later alarm may continue a
        // committed mission only through the fail-closed continueAuthorized gate.
        finished = { status: 'paused', at: now() };
        const continuationWake = Boolean(continueAuthorized);
        await storage.put(LIVE_RUN_RECORD_KEY, {
          ...record, status: 'paused', finishedAt: finished.at, continuationWake, continuationWakeAttempts: 0
        });
        await setAlarm(continuationWake ? finished.at + 2_000 : finished.at + rules.retainMs);
        return json(404, { ok: false, error: 'LIVE_RUN_PAUSED', message: 'Körningen pausades när servern startades om. Den startas inte om automatiskt.' });
      }
      if (record?.status === 'paused') return json(404, { ok: false, error: 'LIVE_RUN_PAUSED', message: 'Körningen är pausad. Den startas inte om automatiskt.' });
      if (record && ['completed', 'failed', 'stopped', 'timed_out', 'abandoned', 'rejected'].includes(record.status)) {
        const failed = record.status === 'failed' || record.status === 'rejected';
        return json(404, {
          ok: false,
          error: failed ? 'LIVE_RUN_FAILED' : 'LIVE_RUN_ENDED',
          status: record.status,
          message: failed
            ? 'Körningen misslyckades innan den blev klar. Den startas inte om automatiskt.'
            : 'Körningen är avslutad. Hämta resultatet från uppdragshistoriken.'
        });
      }
      return json(404, { ok: false, error: 'LIVE_RUN_NOT_FOUND' });
    },
    async stop() {
      // A start reservation owns the launch before its upstream stream is available.
      // Wait for that bounded launch to resolve, then cancel the resulting pump below.
      // Otherwise stop could mark the record stopped while the paid run starts afterward.
      const pendingStart = starting;
      if (pendingStart) await pendingStart.promise;
      const record = await storage.get(LIVE_RUN_RECORD_KEY);
      if (pump) {
        pump.stopped = true;
        try { await pump.reader.cancel('stopped by owner'); } catch {}
        return json(202, { ok: true, stopped: true });
      }
      if (record && ['running', 'interrupted', 'paused'].includes(record.status)) {
        await storage.put(LIVE_RUN_RECORD_KEY, { ...record, status: 'stopped', finishedAt: now() });
        return json(202, { ok: true, stopped: true });
      }
      return json(404, { ok: false, error: 'LIVE_RUN_NOT_FOUND' });
    },
    /** The owner deleted this conversation: drop the retained replay and its record. Refused while a run is live. */
    async forget() {
      // Deletion must not race a launch that has reserved the Mission but has not
      // received its upstream stream yet.
      if (pump || starting) return json(409, { ok: false, error: 'MISSION_RUN_ALREADY_ACTIVE' });
      await storage.delete(LIVE_RUN_RECORD_KEY);
      endAll('forgotten');
      frames = []; replayBytes = 0; replayFloor = 0; finished = null; epoch = null; seq = 0;
      return json(200, { ok: true, forgotten: true });
    },
    /**
     * Watchdog. It never starts model work: a run whose host was reset is marked paused, and finished or
     * paused runs are forgotten after the replay window.
     */
    async idleProof({ missionId = null } = {}) {
      if (pump || starting) return { idle: false, proof: null };
      const record = await storage.get(LIVE_RUN_RECORD_KEY);
      return {
        idle: true,
        proof: {
          schema: 'nyaninja/live-run-termination-proof/v1',
          missionId: typeof missionId === 'string' ? missionId : (record?.missionId ?? null),
          previousHostEpoch: record?.epoch ?? epoch,
          observedStatus: 'idle',
          hostObservedIdle: true,
          observedAt: now(),
          nonce: randomId()
        }
      };
    },
    /** Read-only host snapshot. Looking never starts, pauses or resumes model work. */
    async snapshot() {
      const record = await storage.get(LIVE_RUN_RECORD_KEY);
      const live = Boolean(pump);
      return {
        live,
        starting: Boolean(starting),
        status: live ? 'running' : (finished?.status ?? record?.status ?? null),
        epoch: epoch ?? record?.epoch ?? null,
        recorded: Boolean(record)
      };
    },
    async alarm() {
      const record = await storage.get(LIVE_RUN_RECORD_KEY);
      if (!record) return;
      if (['running', 'interrupted'].includes(record.status)) {
        if (Number.isFinite(record.deadlineAt) && now() >= record.deadlineAt) {
          if (pump && pump.epoch === record.epoch) {
            const activePump = pump;
            activePump.stopped = true;
            activePump.stopReason = 'wall_clock_limit';
            publish('limit', { reason: 'MAX_WALL_CLOCK_EXCEEDED', deadlineAt: record.deadlineAt });
            try { await activePump.reader.cancel('absolute run wall-clock limit exceeded'); } catch {}
            try { await activePump.drainPromise; } catch {}
          } else {
            finished = { status: 'timed_out', at: now() };
            await storage.put(LIVE_RUN_RECORD_KEY, { ...record, status: 'timed_out', finishedAt: finished.at });
            endAll('timed_out');
            await setAlarm(finished.at + rules.retainMs);
          }
          return;
        }
        if (pump) { await setAlarm(Math.min(now() + rules.watchdogMs, Number.isFinite(record.deadlineAt) ? record.deadlineAt : Infinity)); return; }
        finished = { status: 'paused', at: now() };
        const continuationWake = Boolean(continueAuthorized);
        await storage.put(LIVE_RUN_RECORD_KEY, {
          ...record, status: 'paused', finishedAt: finished.at, continuationWake, continuationWakeAttempts: 0
        });
        endAll('paused');
        await setAlarm(continuationWake ? finished.at + 2_000 : finished.at + rules.retainMs);
        return;
      }
      if (continueAuthorized && record.continuationWake === true &&
          ['completed', 'paused'].includes(record.status) &&
          (record.continuationWakeAttempts ?? 0) < 1 && !pump && !starting) {
        const attempts = (record.continuationWakeAttempts ?? 0) + 1;
        await storage.put(LIVE_RUN_RECORD_KEY, { ...record, continuationWakeAttempts: attempts, continuationWake: false });
        try { await continueAuthorized({ record, idle: true }); } catch {}
      }
      const latest = await storage.get(LIVE_RUN_RECORD_KEY) ?? record;
      if (latest.status === 'running') return;
      const finishedAt = latest.finishedAt ?? 0;
      if (now() - finishedAt >= rules.retainMs) {
        await storage.delete(LIVE_RUN_RECORD_KEY);
        if (!pump) { frames = []; replayBytes = 0; replayFloor = 0; finished = null; epoch = null; seq = 0; }
      } else await setAlarm(finishedAt + rules.retainMs);
    },
    state() { return { live: Boolean(pump), epoch, seq, frames: frames.length, replayBytes, replayFloor, subscribers: subscribers.size, finished }; }
  };
}
