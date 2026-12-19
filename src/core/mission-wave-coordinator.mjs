import { createHash } from 'node:crypto';
import { canonicalJson } from './journal.mjs';
import { deriveTaskReadiness } from './mission-task-graph.mjs';

const fail = code => { throw new Error(code); };
const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const hash = value => createHash('sha256').update(canonicalJson(value)).digest('hex');
const AUTH_ID = /^[A-Za-z0-9_-]{16,160}$/;

/**
 * Joins the existing event-sourced Mission projection to the existing per-plan
 * durable task store. A new wave is only committed after every task in the
 * previous plan is independently verified and an owner approval callback
 * authorizes the new plan. Task rows remain keyed by their own planDigest;
 * the Mission projection supplies the stable cross-wave lineage.
 */
export function createMissionWaveCoordinator({
  missionStore, taskStore, authorizeWave, now = () => Date.now()
} = {}) {
  if (typeof missionStore?.getMission !== 'function' ||
      typeof missionStore?.append !== 'function' ||
      typeof taskStore?.getTaskStates !== 'function' ||
      typeof authorizeWave !== 'function' || typeof now !== 'function') {
    fail('MISSION_WAVE_COORDINATOR_ADAPTERS_REQUIRED');
  }

  const inspectPreviousWave = async ({ projectId, missionId } = {}) => {
    const mission = await missionStore.getMission({ projectId, missionId });
    if (!mission) return { ready: false, reason: 'MISSION_NOT_FOUND' };
    const waveIndex = Number.isSafeInteger(mission.waveIndex) ? mission.waveIndex : (mission.planDigest ? 1 : 0);
    if (mission.state !== 'completed' || !mission.planDigest || !mission.compiledPlan ||
        waveIndex < 1 || waveIndex >= Number.MAX_SAFE_INTEGER) {
      return { ready: false, reason: 'MISSION_NOT_READY_FOR_NEXT_WAVE' };
    }
    const taskStates = await taskStore.getTaskStates({ projectId, missionId, planDigest: mission.planDigest });
    if (!isRecord(taskStates)) fail('MISSION_WAVE_TASK_STATES_INVALID');
    const readiness = deriveTaskReadiness(mission.compiledPlan, taskStates);
    const unverified = readiness.filter(item => item.status !== 'verified');
    const taskStatesDigest = hash(taskStates);
    const previousWaveEvidenceDigest = hash({
      schema: 'nyaninja/mission-wave-evidence/v1',
      projectId, missionId, waveIndex,
      planDigest: mission.planDigest, taskStatesDigest,
      readiness: readiness.map(item => ({ taskId: item.taskId, status: item.status })).sort((a, b) => a.taskId.localeCompare(b.taskId))
    });
    return {
      ready: unverified.length === 0,
      reason: unverified.length ? 'MISSION_PREVIOUS_WAVE_NOT_FULLY_VERIFIED' : null,
      mission, waveIndex, taskStatesDigest, previousWaveEvidenceDigest,
      readiness: unverified.length
        ? unverified.map(item => ({ taskId: item.taskId, status: item.status, reason: item.reason ?? null }))
        : readiness.map(item => ({ taskId: item.taskId, status: item.status }))
    };
  };

  return Object.freeze({
    async prepareNextWave(input = {}) {
      const prepared = await inspectPreviousWave(input);
      if (!prepared.ready) return prepared;
      return {
        ready: true, missionId: prepared.mission.missionId, projectId: prepared.mission.projectId,
        nextWaveIndex: prepared.waveIndex + 1,
        previousPlanDigest: prepared.mission.planDigest,
        previousWaveEvidenceDigest: prepared.previousWaveEvidenceDigest,
        readiness: prepared.readiness
      };
    },
    async startNextWave({ projectId, missionId, plan, correlationId, authorization = null } = {}) {
      if (!isRecord(plan) || plan.projectId !== projectId || plan.missionId !== missionId ||
          typeof correlationId !== 'string' || !correlationId.trim() || correlationId.length > 160) {
        fail('MISSION_WAVE_INPUT_INVALID');
      }
      const prepared = await inspectPreviousWave({ projectId, missionId });
      if (!prepared.ready) return { started: false, reason: prepared.reason, readiness: prepared.readiness };
      const mission = prepared.mission;
      const previousWaveEvidenceDigest = prepared.previousWaveEvidenceDigest;
      const approval = await authorizeWave({
        projectId, missionId, nextWaveIndex: prepared.waveIndex + 1,
        previousPlanDigest: mission.planDigest, previousWaveEvidenceDigest,
        plan, authorization
      });
      if (!isRecord(approval) || approval.approved !== true ||
          typeof approval.ownerId !== 'string' || !approval.ownerId.trim() || approval.ownerId.length > 160 ||
          !AUTH_ID.test(approval.authorizationId ?? '')) {
        return { started: false, reason: 'MISSION_WAVE_OWNER_APPROVAL_REQUIRED' };
      }

      const timestamp = new Date(now()).toISOString();
      if (!Number.isFinite(Date.parse(timestamp))) fail('MISSION_WAVE_CLOCK_INVALID');
      const result = await missionStore.append({
        projectId, missionId, type: 'mission.wave_started',
        actor: { kind: 'owner', id: approval.ownerId },
        correlationId,
        causationId: null,
        idempotencyKey: 'wave_' + (prepared.waveIndex + 1) + '_' + approval.authorizationId,
        occurredAt: timestamp,
        payload: {
          plan,
          previousWaveIndex: prepared.waveIndex,
          previousPlanDigest: mission.planDigest,
          previousWaveEvidenceDigest,
          authorizationId: approval.authorizationId
        }
      });
      return {
        started: true,
        reused: !result.created,
        mission: result.mission,
        previousWave: {
          waveIndex: prepared.waveIndex, planDigest: mission.planDigest,
          taskStatesDigest: prepared.taskStatesDigest, evidenceDigest: previousWaveEvidenceDigest
        },
        nextWave: {
          waveIndex: result.mission.waveIndex,
          planDigest: result.mission.planDigest,
          state: result.mission.state
        }
      };
    }
  });
}
