import { createHash, randomUUID } from 'node:crypto';
import { validateRequirementContract } from '../core/requirement-contract.mjs';
import { commitCommanderMissionPlan } from '../core/mission-commander-bridge.mjs';
import { assertStewardAction } from '../policy/steward-capability.mjs';
import { executeCommittedMissionWithoutChat, settleContinuationLease } from './mission-continuation-adapter.mjs';
import { observationVerificationStatus } from '../core/observation-verification-status.mjs';
import {
  currentStewardshipPolicyFromEnv, evaluateObservationAdmissionAuthority
} from '../core/observation-admission-authority.mjs';

const SHA1 = /^[a-f0-9]{40}$/;
const PROJECT_ID = /^[a-f0-9]{32}$/;

function observationPlan({ projectId, missionId, repository, revision }) {
  return {
    schema: 'nyaninja/mission-plan/v1',
    projectId, missionId, maxParallelism: 1,
    tasks: [{
      id: 'observe-revision',
      goal: 'Read the pinned repository revision and bind the observation digest.',
      capability: { id: 'repository.observe', version: '1.0.0' },
      risk: 'read',
      permissions: ['github.repositories.read'],
      dependsOn: [],
      requirementIds: ['observe-revision'],
      context: {
        toolArguments: {
          repository,
          ref: revision
        }
      },
      resultSchema: 'nyaninja/mission-task-result/v1'
    }]
  };
}

async function append(coordinator, { projectId, missionId, type, payload, idempotencyKey, runId }) {
  return coordinator.appendMissionEvent({
    projectId, missionId, type,
    actor: { kind: 'system', id: 'observation-admission' },
    correlationId: missionId, causationId: runId, idempotencyKey, payload
  });
}

/**
 * Turns an already-accepted observation Mission into a committed plan and
 * runs it through the existing Commander bridge. This is not a scheduler and
 * it does not simulate chat. Mutation stays unauthorized.
 */
export { observationVerificationStatus };

export async function commitAndExecuteObservationMission({
  env, coordinator, projectId, missionId, goal, repository, revision, admissionId
} = {}) {
  assertStewardAction('mission.admit.observe');
  if (!PROJECT_ID.test(projectId ?? '') || typeof missionId !== 'string' || !missionId ||
      typeof goal !== 'string' || !goal.trim() || typeof repository !== 'string' ||
      !SHA1.test(revision ?? '') || typeof admissionId !== 'string') {
    return { committed: false, reason: 'OBSERVATION_MISSION_IDENTITY_INVALID' };
  }

  const existing = await coordinator.getMission({ projectId, missionId });
  if (!existing) return { committed: false, reason: 'OBSERVATION_MISSION_MISSING' };
  const authority = evaluateObservationAdmissionAuthority({
    policy: currentStewardshipPolicyFromEnv(env),
    repository,
    // Observed missions may propose work, never inherit mutation privileges.
    mutation: false,
    budgetAvailable: typeof coordinator.observationBudgetAvailable === 'function'
      ? await coordinator.observationBudgetAvailable({ projectId, missionId })
      : false
  });
  if (!authority.authorized) {
    return {
      committed: Boolean(existing.compiledPlan),
      suspended: true,
      reason: authority.reason,
      missionId,
      planDigest: existing.planDigest ?? null,
      verification: 'not_run'
    };
  }
  if (existing.compiledPlan && existing.planDigest === existing.compiledPlan.planDigest) {
    const taskStates = typeof coordinator.getMissionTaskStates === 'function'
      ? await coordinator.getMissionTaskStates({
        projectId, missionId, planDigest: existing.planDigest
      }) : {};
    return {
      committed: true, reused: true, missionId, planDigest: existing.planDigest,
      executionStatus: existing.state === 'completed' ? 'completed' : 'unknown',
      verification: observationVerificationStatus({
        executed: { status: existing.state === 'completed' ? 'completed' : 'unknown', taskStates },
        taskStates
      })
    };
  }

  const runId = 'mission-' + randomUUID();
  const attemptId = randomUUID();
  const lease = await coordinator.claimMissionRun({
    missionId, runId, attemptId, now: Date.now()
  });
  if (!lease?.claimed) {
    return { committed: false, reason: lease?.reason || 'MISSION_RUN_LEASE_UNAVAILABLE' };
  }

  try {
    await append(coordinator, {
      projectId, missionId, runId, type: 'mission.agent_run_started',
      idempotencyKey: 'observation-run:' + admissionId,
      payload: { runId, attemptId, generation: lease.generation }
    });
    const sourceText = goal.includes(revision) ? revision : goal.slice(0, 80);
    const contract = validateRequirementContract({
      objectives: [{
        id: 'observe-revision',
        sourceText,
        outcome: 'The pinned revision is independently re-read and digest-bound.',
        importance: 1
      }]
    }, goal);
    await append(coordinator, {
      projectId, missionId, runId, type: 'mission.agent_activity',
      idempotencyKey: 'observation-requirements:' + admissionId,
      payload: {
        runId, attemptId, firstActivityIndex: 1, lastActivityIndex: 1,
        items: [{
          index: 1,
          activityType: 'project.requirements_contract_registered',
          label: 'Observation requirements registered',
          tone: 'working',
          details: { requirementContract: contract }
        }]
      }
    });
    await append(coordinator, {
      projectId, missionId, runId, type: 'mission.understanding_started',
      idempotencyKey: 'observation-understanding:' + admissionId,
      payload: {}
    });
    const committed = await commitCommanderMissionPlan({
      coordinator, projectId, missionId, runId, actorId: 'observation-admission',
      plan: observationPlan({ projectId, missionId, repository, revision })
    });
    const executed = await executeCommittedMissionWithoutChat({
      env, coordinator, projectId, missionId, runId, attemptId,
      generation: lease.generation, autonomyLevel: 1
    });
    const executionStatus = executed?.status ?? 'unknown';
    await settleContinuationLease(coordinator, {
      missionId, runId, attemptId, generation: lease.generation,
      status: executionStatus === 'completed' ? 'completed'
        : executionStatus === 'failed' ? 'failed' : 'unknown'
    });
    const now = Date.now();
    await coordinator.authorizeMissionContinuation({
      missionId, projectId, ownerId: projectId,
      authorizationId: 'obscont' + createHash('sha256').update(admissionId).digest('hex').slice(0, 24),
      planDigest: committed.planDigest, enabled: true,
      expiresAt: now + 7 * 24 * 60 * 60_000,
      maxWakeups: 14, maxRunMs: 120_000, maxToolCalls: 20,
      maxModelCostMicroUsd: 0, now
    });
    if (executionStatus !== 'completed' && typeof coordinator.enqueueMissionContinuationWake === 'function') {
      await coordinator.enqueueMissionContinuationWake({ projectId, missionId });
    }
    const taskStates = typeof coordinator.getMissionTaskStates === 'function'
      ? await coordinator.getMissionTaskStates({
        projectId, missionId, planDigest: committed.planDigest
      }) : (executed?.taskStates ?? {});
    return {
      committed: true,
      missionId,
      planDigest: committed.planDigest,
      executionStatus,
      verification: observationVerificationStatus({ executed, taskStates })
    };
  } catch (error) {
    const current = await coordinator.getMission({ projectId, missionId }).catch(() => null);
    await settleContinuationLease(coordinator, {
      missionId, runId, attemptId, generation: lease.generation,
      status: 'unknown'
    });
    if (current?.planDigest && typeof coordinator.enqueueMissionContinuationWake === 'function') {
      try { await coordinator.enqueueMissionContinuationWake({ projectId, missionId }); } catch {}
    }
    return {
      committed: Boolean(current?.planDigest),
      reason: String(error?.message ?? 'OBSERVATION_MISSION_COMMIT_FAILED').slice(0, 120),
      missionId,
      planDigest: current?.planDigest ?? null,
      verification: 'not_run'
    };
  }
}
