import { projectRunnerJobToMissionTaskState } from './runner-bridge.mjs';
import { isDeferredTaskFenceRejection } from './mission-fence.mjs';
import { persistRunnerSettlementCursor } from './runner-settlement-cursor.mjs';

/**
 * Reconcile one stable page of terminal Runner jobs into Mission task state
 * and its append-only evidence journal. Cursor advancement is the final commit:
 * any unresolved write keeps the page available for an at-least-once retry.
 */
export async function reconcileRunnerTaskSettlements({
  storage,
  bridge,
  missionRunLeaseStore,
  missionTaskStore,
  appendEvidence,
  now = () => Date.now(),
  limit = 1000
} = {}) {
  if (!storage || typeof storage.get !== 'function' ||
      !bridge || typeof bridge.listMissionTaskSettlementsPage !== 'function' ||
      !missionRunLeaseStore || typeof missionRunLeaseStore.assertDeferredTaskFence !== 'function' ||
      !missionTaskStore || typeof missionTaskStore.getTaskStates !== 'function' ||
      typeof missionTaskStore.settleTask !== 'function' ||
      typeof appendEvidence !== 'function' ||
      !Number.isSafeInteger(limit) || limit < 1 || limit > 1000) {
    throw new Error('RUNNER_MISSION_SETTLEMENT_DEPENDENCIES_INVALID');
  }

  const cursorKey = 'nyaninja:runner-task-settlement-cursor';
  const afterJobId = await storage.get(cursorKey) ?? null;
  const page = await bridge.listMissionTaskSettlementsPage({ afterJobId, limit });
  if (!page || !Array.isArray(page.items) ||
      (page.nextCursor !== null && typeof page.nextCursor !== 'string')) {
    throw new Error('RUNNER_MISSION_SETTLEMENT_PAGE_INVALID');
  }

  let settled = 0;
  let pending = 0;
  let projected = 0;
  const missions = [];
  const rememberMission = job => {
    if (typeof job?.projectId === 'string' && job.projectId &&
        typeof job?.missionId === 'string' && job.missionId) {
      missions.push({ projectId: job.projectId, missionId: job.missionId });
    }
  };
  const projectEvidence = async (job, link, state, taskState) => {
    try {
      if (await appendEvidence(job, link, state, taskState)) projected++;
      else pending++;
    } catch {
      pending++;
    }
  };

  for (const job of page.items) {
    // Production Runner jobs with Mission task links are created with a
    // generation fence. Preserve legacy/unbound records without mutating them.
    if (!job.missionFence) continue;
    try {
      await missionRunLeaseStore.assertDeferredTaskFence({
        ...job.missionFence, now: now()
      });
    } catch (error) {
      // Only a positively identified stale generation is terminal. A failed
      // read or unexpected error is retried rather than silently skipped.
      if (isDeferredTaskFenceRejection(error)) continue;
      pending++;
      continue;
    }

    const link = job.missionTask;
    const identity = {
      projectId: job.projectId,
      missionId: job.missionId,
      planDigest: link.planDigest,
      taskId: link.taskId
    };
    const states = await missionTaskStore.getTaskStates(identity);
    const current = states?.[link.taskId];
    const state = projectRunnerJobToMissionTaskState(job);

    // Re-project even when task settlement committed before a previous alarm
    // crashed. Mission event idempotency closes the state/evidence write gap.
    if (current?.status === 'completed' && current.claimId === link.claimId &&
        current.result?.runnerJobId === job.jobId) {
      rememberMission(job);
      await projectEvidence(job, link, state, current);
      continue;
    }

    // Other terminal claims are not replayed, but a missing receipt must still
    // be recovered. Unknown stays unknown and never becomes completed.
    if (current?.claimId === link.claimId &&
        ['failed', 'unknown', 'blocked', 'cancelled'].includes(current.status)) {
      rememberMission(job);
      await projectEvidence(job, link, state, current);
      continue;
    }

    // Expired, erased, superseded or otherwise terminal claims are not replayed.
    if (!current || current.status !== 'running' || current.claimId !== link.claimId) continue;

    try {
      const result = await missionTaskStore.settleTask({
        ...identity, claimId: link.claimId, state, now: now(), missionFence: job.missionFence
      });
      if (result?.settled) {
        settled++;
        rememberMission(job);
      }
      const after = await missionTaskStore.getTaskStates(identity);
      await projectEvidence(job, link, state, after?.[link.taskId]);
    } catch {
      // Retry only while the same claim is still live. The store's claim/fence
      // checks prevent replay after expiry or a competing terminal transition.
      const after = await missionTaskStore.getTaskStates(identity);
      if (after?.[link.taskId]?.status === 'running' &&
          after[link.taskId]?.claimId === link.claimId) pending++;
      else await projectEvidence(job, link, state, after?.[link.taskId]);
    }
  }

  const cursor = await persistRunnerSettlementCursor(storage, {
    cursorKey, afterJobId, nextCursor: page.nextCursor, pending
  });
  const uniqueMissions = [];
  const seen = new Set();
  for (const mission of missions) {
    const key = mission.projectId + ':' + mission.missionId;
    if (seen.has(key)) continue;
    seen.add(key);
    uniqueMissions.push(mission);
  }
  return {
    settled, pending, projected, missions: uniqueMissions,
    nextCursor: cursor.status === 'held_for_retry' ? page.nextCursor : cursor.cursor
  };
}
