import { DurableObject } from 'cloudflare:workers';
import { createChatLiveRunHost } from '../core/chat-live-run.mjs';
import { handleXaiChat, publicRepairControlEnvironment } from './worker-api.mjs';
import {
  decideCommittedMissionAlarmWake,
  executeCommittedMissionWithoutChat,
  recordMissionAlarmWakeDecision,
  settleContinuationLease
} from './mission-continuation-adapter.mjs';
import {
  currentStewardshipPolicyFromEnv, evaluateObservationAdmissionAuthority, isStewardMissionId
} from '../core/observation-admission-authority.mjs';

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
      waitUntil: promise => ctx.waitUntil(promise),
      continueAuthorized: input => this.continueAuthorized(input)
    });
  }

  identity() {
    const name = this.ctx.id?.name;
    if (typeof name !== 'string') return null;
    const split = name.indexOf(':');
    if (split < 1) return null;
    const projectId = name.slice(0, split);
    const missionId = name.slice(split + 1);
    if (!/^[a-f0-9]{32}$/.test(projectId) || !missionId) return null;
    return { projectId, missionId };
  }

  async continueAuthorized({ record } = {}) {
    const idle = reason => ({ continued: false, reason });
    const identity = this.identity();
    if (!identity) return idle('MISSION_CONTINUATION_HOST_IDENTITY_UNAVAILABLE');
    const { projectId, missionId } = identity;
    const namespace = this.repairCoordinator;
    if (typeof namespace?.getByName !== 'function') return idle('MISSION_CONTINUATION_COORDINATOR_UNAVAILABLE');
    const project = namespace.getByName(projectId);
    const now = Date.now();
    const mission = await project.getMission({ projectId, missionId });
    if (!mission) return idle('MISSION_CONTINUATION_MISSION_UNAVAILABLE');
    if (isStewardMissionId(missionId)) {
      const authority = evaluateObservationAdmissionAuthority({
        policy: currentStewardshipPolicyFromEnv(this.env),
        budgetAvailable: typeof project.observationBudgetAvailable === 'function'
          ? await project.observationBudgetAvailable({ projectId, missionId })
          : true
      });
      if (!authority.authorized) return idle(authority.reason || 'STEWARDSHIP_ADMISSION_DISABLED');
    }
    const authorization = await project.getMissionContinuationAuthorization({ missionId, now });
    const ownerAuthorized = Boolean(authorization && authorization.enabled === true &&
      authorization.revokedAt == null && authorization.effectiveStatus === 'enabled' &&
      authorization.expiresAt > now && authorization.planDigest === mission.planDigest);
    if (!ownerAuthorized) {
      return this.recoverCommittedMissionAlarm({
        project, projectId, missionId, mission, record, idle
      });
    }
    let previous = await project.getMissionRunLease({ missionId });
    if (previous?.status === 'running') {
      const idleProof = await this.host.idleProof({ missionId });
      if (!idleProof?.idle || !idleProof.proof) return idle('MISSION_CONTINUATION_HOST_BUSY');
      const abandoned = await project.abandonInterruptedMissionRun({
        missionId, runId: previous.runId, attemptId: previous.attemptId,
        generation: previous.generation, now,
        terminationProof: {
          ...idleProof.proof,
          previousRunId: previous.runId,
          previousAttemptId: previous.attemptId
        }
      });
      if (!abandoned?.abandoned) return idle('MISSION_CONTINUATION_HOST_BUSY');
      previous = await project.getMissionRunLease({ missionId });
    }
    if (!previous || !(previous.status === 'completed' || (previous.status === 'unknown' && previous.interrupted === true)) ||
        !previous.runId || !previous.attemptId || !Number.isSafeInteger(previous.generation)) {
      return idle('MISSION_CONTINUATION_PREVIOUS_RUN_FENCE_MISMATCH');
    }
    const budgetSnapshot = await project.getMissionModelCostBudget({ missionId });
    const remainingModelCostMicroUsd = Math.min(
      authorization.maxModelCostMicroUsd,
      Number.isSafeInteger(budgetSnapshot?.remainingMicroUsd) ? budgetSnapshot.remainingMicroUsd : 0
    );
    if (authorization.maxToolCalls < 1) return idle('MISSION_CONTINUATION_BUDGET_EXHAUSTED');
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
        requiresPaidModel: false
      },
      now
    });
    if (!claim?.claimed) {
      return idle(claim?.reason || claim?.decision?.reason || 'MISSION_CONTINUATION_CLAIM_REJECTED');
    }
    if (!mission.compiledPlan || mission.compiledPlan.planDigest !== mission.planDigest) {
      await project.settleMissionRun({
        missionId, runId, attemptId, generation: claim.generation, status: 'unknown', now: Date.now()
      });
      return idle('MISSION_CONTINUATION_PLAN_NOT_CURRENT');
    }
    try {
      const executed = await executeCommittedMissionWithoutChat({
        env: publicRepairControlEnvironment(this.env),
        coordinator: project, projectId, missionId, runId, attemptId,
        generation: claim.generation, autonomyLevel: 2,
        maxRunMs: authorization.maxRunMs
      });
      await settleContinuationLease(project, {
        missionId, runId, attemptId, generation: claim.generation,
        status: executed?.status === 'completed' ? 'completed' : 'unknown'
      });
      if (executed?.status === 'blocked' && executed?.reason === 'MISSION_TASK_REQUIRES_VERIFICATION') {
        return idle('MISSION_TASK_REQUIRES_VERIFICATION');
      }
      return {
        continued: executed?.status !== 'blocked',
        reason: executed?.status === 'blocked'
          ? (executed.reason || 'MISSION_CONTINUATION_BLOCKED')
          : 'MISSION_CONTINUATION_STARTED',
        claimId, runId, attemptId, chatReplayed: false,
        executionStatus: executed?.status ?? 'unknown'
      };
    } catch (error) {
      await settleContinuationLease(project, {
        missionId, runId, attemptId, generation: claim.generation, status: 'unknown'
      });
      return idle(String(error?.message ?? 'MISSION_CONTINUATION_HOST_START_FAILED').slice(0, 120));
    }
  }

  async recoverCommittedMissionAlarm({ project, projectId, missionId, mission, record, idle }) {
    const decision = await decideCommittedMissionAlarmWake({ coordinator: project, projectId, missionId });
    await recordMissionAlarmWakeDecision(project, {
      projectId, missionId, runId: record?.epoch ?? null, decision
    });
    if (!decision.armed) return idle(decision.reason);
    const now = Date.now();
    let previous = await project.getMissionRunLease({ missionId });
    if (previous?.status === 'running') {
      const idleProof = await this.host.idleProof({ missionId });
      if (!idleProof?.idle || !idleProof.proof) return idle('MISSION_CONTINUATION_HOST_BUSY');
      const abandoned = await project.abandonInterruptedMissionRun({
        missionId, runId: previous.runId, attemptId: previous.attemptId,
        generation: previous.generation, now,
        terminationProof: {
          ...idleProof.proof,
          previousRunId: previous.runId,
          previousAttemptId: previous.attemptId
        }
      });
      if (!abandoned?.abandoned) return idle('MISSION_CONTINUATION_HOST_BUSY');
      previous = await project.getMissionRunLease({ missionId });
    }
    if (previous?.status === 'running') return idle('MISSION_CONTINUATION_HOST_BUSY');
    const runId = 'mission-' + crypto.randomUUID();
    const attemptId = crypto.randomUUID();
    const claim = await project.claimMissionRun({
      missionId, runId, attemptId, now
    });
    if (!claim?.claimed) return idle(claim?.reason || 'MISSION_CONTINUATION_CLAIM_REJECTED');
    const maxRunMs = 120_000;
    try {
      const executed = await executeCommittedMissionWithoutChat({
        env: publicRepairControlEnvironment(this.env),
        coordinator: project, projectId, missionId, runId, attemptId,
        generation: claim.generation, autonomyLevel: 2,
        maxRunMs
      });
      await settleContinuationLease(project, {
        missionId, runId, attemptId, generation: claim.generation,
        status: executed?.status === 'completed' ? 'completed' : 'unknown'
      });
      return {
        continued: executed?.status !== 'blocked',
        reason: executed?.status === 'blocked'
          ? (executed.reason || 'MISSION_CONTINUATION_BLOCKED')
          : 'COMMITTED_MISSION_ALARM_WAKE_STARTED',
        runId, attemptId, chatReplayed: false,
        executionStatus: executed?.status ?? 'unknown',
        planDigest: mission.planDigest
      };
    } catch (error) {
      await settleContinuationLease(project, {
        missionId, runId, attemptId, generation: claim.generation, status: 'unknown'
      });
      return idle(String(error?.message ?? 'MISSION_CONTINUATION_HOST_START_FAILED').slice(0, 120));
    }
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
    if (url.pathname === '/wake-continuation' && request.method === 'POST') {
      // Internal Durable Object wake only. The public Worker never forwards this path.
      // The host still rechecks owner authorization, plan identity and the run fence.
      const result = await this.continueAuthorized({});
      return new Response(JSON.stringify({ ok: true, ...result }), {
        status: 200,
        headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }
      });
    }
    if (url.pathname === '/state' && request.method === 'GET') {
      const snapshot = await this.host.snapshot();
      return new Response(JSON.stringify({ ok: true, ...snapshot }), {
        status: 200,
        headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }
      });
    }
    if (url.pathname === '/idle-proof' && request.method === 'GET') {
      const identity = this.identity();
      const idle = await this.host.idleProof({ missionId: identity?.missionId ?? null });
      return new Response(JSON.stringify({ ok: idle.idle === true, ...idle }), {
        status: idle.idle === true ? 200 : 409,
        headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }
      });
    }
    if (url.pathname === '/stop' && request.method === 'POST') return this.host.stop();
    if (url.pathname === '/forget' && request.method === 'POST') return this.host.forget();
    return new Response('{"ok":false,"error":"NOT_FOUND"}', { status: 404 });
  }

  async alarm() { await this.host.alarm(); }
}
