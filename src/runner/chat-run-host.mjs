import { DurableObject } from 'cloudflare:workers';
import { createChatLiveRunHost } from '../core/chat-live-run.mjs';
import { handleXaiChat, publicRepairControlEnvironment } from './worker-api.mjs';

/**
 * Owns one mission's live agent run (named projectId:missionId). The Worker authorizes the owner
 * before it reaches this object; here the run is executed by the same /api/chat handler as before,
 * but its stream is read by this object, so a browser that disconnects only stops listening.
 */
export class NyaNinjaChatRunHost extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.host = createChatLiveRunHost({
      storage: ctx.storage,
      runChat: ({ url, headers, body }) => handleXaiChat(
        new Request(url, { method: 'POST', headers: { ...headers, 'content-type': 'application/json' }, body }),
        publicRepairControlEnvironment(env),
        // The host launches a run only when none is running for this mission (see chat-live-run start()).
        { hostedRun: true }
      ),
      setAlarm: at => ctx.storage.setAlarm(at),
      waitUntil: promise => ctx.waitUntil(promise)
    });
  }

  async fetch(request) {
    const url = new URL(request.url);
    if (url.pathname === '/start' && request.method === 'POST') {
      let input;
      try { input = await request.json(); } catch { return new Response('{"ok":false,"error":"LIVE_RUN_INPUT_INVALID"}', { status: 400 }); }
      return this.host.start(input);
    }
    if (url.pathname === '/live' && request.method === 'GET') {
      const after = Number(url.searchParams.get('after') ?? 0);
      return this.host.subscribe({ after: Number.isSafeInteger(after) ? after : 0, epoch: url.searchParams.get('epoch') || null });
    }
    if (url.pathname === '/status' && request.method === 'GET') return this.host.status();
    if (url.pathname === '/stop' && request.method === 'POST') return this.host.stop();
    if (url.pathname === '/forget' && request.method === 'POST') return this.host.forget();
    return new Response('{"ok":false,"error":"NOT_FOUND"}', { status: 404 });
  }

  async alarm() { await this.host.alarm(); }
}
