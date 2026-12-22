import { DurableObject } from 'cloudflare:workers';
import { createChatLiveRunHost } from '../core/chat-live-run.mjs';
import { buildMissionContinuationFocus } from '../core/mission-supervisor.mjs';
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
      runChat: ({ url, headers, body, epoch, hostDeadlineAt, recoveryProof, missionContinuation, hostedContinuation = false }) => handleXaiChat(
        new Request(url, { method: 'POST', headers: { ...headers, 'content-type': 'application/json' }, body }),
        publicRepairControlEnvironment(env),
        // The host launches a run only when none is running for this mission (see chat-live-run start()).
        { hostedRun: true, hostedRunEpoch: epoch, hostDeadlineAt, hostedRunRecoveryProof: recoveryProof, missionContinuation, hostedContinuation }
      ),
      setAlarm: at => ctx.storage.setAlarm(at),
      waitUntil: promise => ctx.waitUntil(promise),
      continueAuthorized: () => this.continueAuthorizedMission()
    });
  }

  missionIdentity() {
    const name = typeof this.ctx?.id?.name === 'string' ? this.ctx.id.name : '';
    const split = name.indexOf(':');
    if (split < 1) return null;
    const projectId = name.slice(0, split);
    const missionId = name.slice(split + 1);
    if (!/^[a-f0-9]{32}$/.test(projectId) || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(missionId)) return null;
    return { projectId, missionId };
  }

  async continueAuthorizedMission() {
    const identity = this.missionIdentity();
    if (!identity || typeof this.repairCoordinator?.getByName !== 'function') return;
    const { projectId, missionId } = identity;
    const project = this.repairCoordinator.getByName(projectId);
    const now = Date.now();
    const mission = await project.getMission({ projectId, missionId });
    if (!mission?.planDigest || !mission.compiledPlan) return;
    const authorization = await project.getMissionContinuationAuthorization({ missionId, now });
    if (!authorization || authorization.enabled !== true || authorization.revokedAt != null ||
        authorization.effectiveStatus !== 'enabled' || authorization.expiresAt <= now ||
        authorization.planDigest !== mission.planDigest) return;
    let previous = await project.getMissionRunLease({ missionId });
    if (!previous?.runId || !previous.attemptId || !Number.isSafeInteger(previous.generation)) return;
    const hostState = this.host.state();
    if (previous.status === 'running') {
      if (typeof project.abandonInterruptedMissionRun !== 'function') return { retry: true };
      if (hostState.live) return { retry: true };
      const abandoned = await project.abandonInterruptedMissionRun({
        missionId, runId: previous.runId, attemptId: previous.attemptId, generation: previous.generation,
        now, terminationProof: {
          schema: 'nyaninja/live-run-termination-proof/v1',
          missionId, previousHostEpoch: previous.hostEpoch ?? null,
          previousRunId: previous.runId, previousAttemptId: previous.attemptId,
          observedStatus: 'idle', hostObservedIdle: hostState.live !== true, observedAt: now,
          nonce: crypto.randomUUID()
        }
      });
      if (abandoned?.abandoned !== true) return { retry: abandoned?.reason === 'MISSION_RUN_STILL_LIVE' };
      previous = await project.getMissionRunLease({ missionId });
    }
    if (!previous || !['completed', 'unknown'].includes(previous.status)) return;
    const taskStates = await project.getMissionTaskStates({ projectId, missionId, planDigest: mission.planDigest });
    const focus = buildMissionContinuationFocus({ mission, taskStates });
    if (focus.reality?.frontier?.status === 'verify' || focus.reality?.frontier?.reason === 'MISSION_TASKS_STILL_RUNNING') {
      return { retry: true };
    }
    if (!focus.nextReadyTasks.length) return;
    const budgetSnapshot = typeof project.getMissionModelCostBudget === 'function'
      ? await project.getMissionModelCostBudget({ missionId }) : null;
    const remainingModelCostMicroUsd = Math.min(
      authorization.maxModelCostMicroUsd,
      Number.isSafeInteger(budgetSnapshot?.remainingMicroUsd) ? budgetSnapshot.remainingMicroUsd : 0
    );
    if (remainingModelCostMicroUsd <= 0 || authorization.maxRunMs < 1_000 || authorization.maxToolCalls < 1) return;
    const claimId = crypto.randomUUID();
    const runId = 'mission-' + crypto.randomUUID();
    const attemptId = crypto.randomUUID();
    const claim = await project.claimMissionContinuation({
      projectId, missionId, authorizationId: authorization.authorizationId,
      planDigest: mission.planDigest, claimId,
      previousRunId: previous.runId, previousAttemptId: previous.attemptId,
      previousGeneration: previous.generation, runId, attemptId,
      budget: {
        remainingRunMs: authorization.maxRunMs,
        remainingToolCalls: authorization.maxToolCalls,
        remainingModelCostMicroUsd,
        requiresPaidModel: true
      },
      now
    });
    if (!claim?.claimed) return;
    const handoff = await project.issueMissionContinuationHandoff({
      projectId, missionId, authorizationId: authorization.authorizationId,
      planDigest: mission.planDigest, claimId, runId, attemptId,
      generation: claim.generation, now
    });
    if (!handoff?.issued) {
      await project.settleMissionRun({
        missionId, runId, attemptId, generation: claim.generation, status: 'unknown', now: Date.now()
      });
      return;
    }
    const events = await project.listMissionEvents({ projectId, missionId });
    const originalGoal = events.find(event =>
      event?.type === 'mission.accepted' && typeof event.payload?.goal === 'string'
    )?.payload.goal ?? mission.goal;
    if (typeof originalGoal !== 'string' || !originalGoal.trim() || originalGoal.length > 4000) {
      await project.revokeMissionContinuationHandoff({ projectId, claimId });
      await project.settleMissionRun({
        missionId, runId, attemptId, generation: claim.generation, status: 'unknown', now: Date.now()
      });
      return;
    }
    const continued = await this.fetch(new Request('https://live-run/continue', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        url: 'https://nyaninja.internal/api/chat',
        headers: { 'cf-connecting-ip': 'hosted-continuation' },
        body: {
          projectId, missionId, message: originalGoal,
          clientMessageId: 'mission-continuation-' + claimId
        },
        handoff: {
          projectId, missionId, token: handoff.token,
          authorizationId: authorization.authorizationId,
          planDigest: mission.planDigest, claimId, runId, attemptId,
          generation: claim.generation,
          previousRunId: previous.runId
        }
      })
    }));
    if (!continued.ok) {
      await project.revokeMissionContinuationHandoff({ projectId, claimId });
      await project.settleMissionRun({
        missionId, runId, attemptId, generation: claim.generation, status: 'unknown', now: Date.now()
      });
    }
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
          maxModelCostMicroUsd: authorization.maxModelCostMicroUsd,
          previousRunId: typeof grant.previousRunId === 'string' ? grant.previousRunId : null
        };
        const hostedContinuation = !input?.headers?.['x-nyaninja-project-key'];
        return this.host.start({
          url: input.url, headers: input.headers, body, continuation, hostedContinuation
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
