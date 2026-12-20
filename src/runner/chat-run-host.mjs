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
    this.repairCoordinator = env.REPAIR_COORDINATOR;
    this.host = createChatLiveRunHost({
      storage: ctx.storage,
      runChat: ({ url, headers, body, epoch, hostDeadlineAt, recoveryProof, missionContinuation }) => handleXaiChat(
        new Request(url, { method: 'POST', headers: { ...headers, 'content-type': 'application/json' }, body }),
        publicRepairControlEnvironment(env),
        // The host launches a run only when none is running for this mission (see chat-live-run start()).
        { hostedRun: true, hostedRunEpoch: epoch, hostDeadlineAt, hostedRunRecoveryProof: recoveryProof, missionContinuation }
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
    if (url.pathname === '/continue' && request.method === 'POST') {
      let input;
      try { input = await request.json(); } catch { return new Response('{"ok":false,"error":"LIVE_RUN_INPUT_INVALID"}', { status: 400 }); }
      const grant = input?.handoff;
      const body = input?.body;
      if (!grant || typeof grant.token !== 'string' ||
          !/^[a-f0-9]{32}$/.test(grant.projectId ?? '') ||
          typeof grant.missionId !== 'string' ||
          typeof grant.authorizationId !== 'string' ||
          !/^[a-f0-9]{64}$/.test(grant.planDigest ?? '') ||
          typeof grant.claimId !== 'string' || typeof grant.runId !== 'string' ||
          typeof grant.attemptId !== 'string' || !Number.isSafeInteger(grant.generation) ||
          body?.projectId !== grant.projectId || body?.missionId !== grant.missionId ||
          body?.clientMessageId !== 'mission-continuation-' + grant.claimId ||
          typeof body?.message !== 'string' || !body.message.trim()) {
        return new Response('{"ok":false,"error":"MISSION_CONTINUATION_GRANT_INVALID"}', { status: 400 });
      }
      try {
        const namespace = this.repairCoordinator;
        if (typeof namespace?.getByName !== 'function') throw new Error('MISSION_CONTINUATION_COORDINATOR_UNAVAILABLE');
        const project = namespace.getByName(grant.projectId);
        const consumed = await project.consumeMissionContinuationHandoff({
          projectId: grant.projectId, missionId: grant.missionId, token: grant.token,
          authorizationId: grant.authorizationId, planDigest: grant.planDigest,
          claimId: grant.claimId, runId: grant.runId, attemptId: grant.attemptId,
          generation: grant.generation, now: Date.now()
        });
        if (!consumed?.authorized) {
          return new Response(JSON.stringify({ ok: false, error: consumed?.reason || 'MISSION_CONTINUATION_HANDOFF_REJECTED' }), {
            status: 403, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }
          });
        }
        const authorization = await project.getMissionContinuationAuthorization({
          missionId: grant.missionId, now: Date.now()
        });
        if (!authorization || authorization.authorizationId !== grant.authorizationId ||
            authorization.planDigest !== grant.planDigest || authorization.enabled !== true ||
            authorization.revokedAt != null || authorization.expiresAt <= Date.now()) {
          return new Response('{"ok":false,"error":"MISSION_CONTINUATION_AUTHORIZATION_INACTIVE"}', { status: 403 });
        }
        const lease = await project.getMissionRunLease({ missionId: grant.missionId });
        const now = Date.now();
        if (!lease || lease.status !== 'running' || lease.runId !== grant.runId ||
            lease.attemptId !== grant.attemptId || lease.generation !== grant.generation ||
            lease.continuationClaimId !== grant.claimId ||
            !Number.isSafeInteger(lease.continuationDeadlineAt) || lease.continuationDeadlineAt <= now) {
          return new Response('{"ok":false,"error":"MISSION_CONTINUATION_RUN_FENCE_REJECTED"}', { status: 403 });
        }
        const maxRunMs = Math.min(authorization.maxRunMs, lease.continuationDeadlineAt - now);
        if (maxRunMs < 1_000) {
          return new Response('{"ok":false,"error":"MISSION_CONTINUATION_WINDOW_TOO_SHORT"}', { status: 409 });
        }
        const continuation = {
          schema: 'nyaninja/mission-chat-continuation/v1',
          ...consumed.handoff,
          maxRunMs,
          continuationDeadlineAt: lease.continuationDeadlineAt,
          maxToolCalls: authorization.maxToolCalls,
          maxModelCostMicroUsd: authorization.maxModelCostMicroUsd
        };
        return this.host.start({
          url: input.url, headers: input.headers, body, continuation
        });
      } catch (error) {
        return new Response(JSON.stringify({
          ok: false, error: String(error?.message ?? 'MISSION_CONTINUATION_HANDOFF_FAILED').slice(0, 120)
        }), { status: 503, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' } });
      }
    }
    if (url.pathname === '/live' && request.method === 'GET') {
      const after = Number(url.searchParams.get('after') ?? 0);
      return this.host.subscribe({ after: Number.isSafeInteger(after) ? after : 0, epoch: url.searchParams.get('epoch') || null });
    }
    if (url.pathname === '/stop' && request.method === 'POST') return this.host.stop();
    if (url.pathname === '/forget' && request.method === 'POST') return this.host.forget();
    return new Response('{"ok":false,"error":"NOT_FOUND"}', { status: 404 });
  }

  async alarm() { await this.host.alarm(); }
}
