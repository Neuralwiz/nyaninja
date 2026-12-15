import { createHash } from 'node:crypto';
import { canonicalJson } from './journal.mjs';
import { verifyCompiledMissionPlan } from './mission-task-graph.mjs';

const MAX_WORLDS = 4;
const MAX_HYPOTHESIS = 1200;
const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const sha = value => createHash('sha256').update(canonicalJson(value)).digest('hex');
const fail = code => { throw new Error(code); };
const deepFreeze = value => {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    for (const child of Object.values(value)) deepFreeze(child);
    Object.freeze(value);
  }
  return value;
};

/**
 * Bind competing hypotheses to one already-compiled Mission DAG.
 *
 * A world is a logical isolation cohort, not a second agent runtime. Every task
 * belongs to exactly one world and dependencies cannot cross world boundaries.
 * World cohorts are currently read-only: the existing dispatcher integrates approved
 * write candidates into the shared workspace, so it must not be used for competing
 * writable worlds. This module does not dispatch, authorize, execute, promote or delete.
 */
export function compileWorldCohort({ compiledPlan, worlds } = {}) {
  if (!verifyCompiledMissionPlan(compiledPlan)) fail('WORLD_COHORT_PLAN_INVALID');
  if (!Array.isArray(worlds) || worlds.length < 2 || worlds.length > MAX_WORLDS) {
    fail('WORLD_COHORT_COUNT_INVALID');
  }

  const taskIds = new Set(compiledPlan.tasks.map(task => task.id));
  const ownerByTask = new Map();
  const normalized = worlds.map(world => {
    if (!isRecord(world) || typeof world.id !== 'string' ||
        !/^[a-z][a-z0-9_-]{0,47}$/.test(world.id) ||
        typeof world.hypothesis !== 'string' || !world.hypothesis.trim() ||
        world.hypothesis.length > MAX_HYPOTHESIS ||
        !Array.isArray(world.taskIds) || world.taskIds.length < 1 ||
        !/^[a-f0-9]{64}$/.test(world.strategyDigest ?? '')) {
      fail('WORLD_COHORT_WORLD_INVALID');
    }
    const uniqueTasks = [...new Set(world.taskIds)];
    if (uniqueTasks.length !== world.taskIds.length ||
        uniqueTasks.some(id => !taskIds.has(id))) fail('WORLD_COHORT_TASK_ASSIGNMENT_INVALID');
    for (const taskId of uniqueTasks) {
      if (ownerByTask.has(taskId)) fail('WORLD_COHORT_TASK_ASSIGNED_TWICE');
      ownerByTask.set(taskId, world.id);
    }
    return {
      id: world.id,
      hypothesis: world.hypothesis.trim(),
      strategyDigest: world.strategyDigest,
      taskIds: [...uniqueTasks].sort()
    };
  });

  if (new Set(normalized.map(world => world.id)).size !== normalized.length) {
    fail('WORLD_COHORT_ID_DUPLICATE');
  }
  if (new Set(normalized.map(world => world.strategyDigest)).size !== normalized.length) {
    fail('WORLD_COHORT_STRATEGY_NOT_DISTINCT');
  }
  if (ownerByTask.size !== taskIds.size) fail('WORLD_COHORT_TASK_COVERAGE_INCOMPLETE');

  for (const task of compiledPlan.tasks) {
    if (task.risk !== 'read' || task.permissions.some(permission =>
      ['workspace.write', 'workspace.delete', 'network.write', 'deploy'].includes(permission))) {
      fail('WORLD_COHORT_REQUIRES_READ_ONLY_TASKS');
    }
    const owner = ownerByTask.get(task.id);
    for (const dependency of task.dependsOn) {
      if (ownerByTask.get(dependency) !== owner) fail('WORLD_COHORT_CROSS_WORLD_DEPENDENCY');
    }
  }

  const payload = {
    schema: 'nyaninja/world-cohort/v1',
    missionId: compiledPlan.missionId,
    projectId: compiledPlan.projectId,
    planDigest: compiledPlan.planDigest,
    workspaceMode: 'read_only_mission_tasks',
    worlds: normalized.sort((a, b) => a.id.localeCompare(b.id)),
    boundary: {
      oneMission: true,
      policyRemainsSoleAuthority: true,
      executorRemainsExistingMissionExecutor: true,
      independentVerificationRequired: true,
      unknownNeverPromotedToSuccess: true,
      actionTaken: false,
      executionAuthority: 'none'
    }
  };
  return deepFreeze({ ...payload, digest: sha(payload) });
}

export function verifyWorldCohort(cohort, { compiledPlan } = {}) {
  if (!isRecord(cohort) || cohort.schema !== 'nyaninja/world-cohort/v1' ||
      !verifyCompiledMissionPlan(compiledPlan) ||
      cohort.missionId !== compiledPlan.missionId ||
      cohort.projectId !== compiledPlan.projectId ||
      cohort.planDigest !== compiledPlan.planDigest ||
      cohort.workspaceMode !== 'read_only_mission_tasks' ||
      cohort.boundary?.oneMission !== true ||
      cohort.boundary?.policyRemainsSoleAuthority !== true ||
      cohort.boundary?.executorRemainsExistingMissionExecutor !== true ||
      cohort.boundary?.independentVerificationRequired !== true ||
      cohort.boundary?.unknownNeverPromotedToSuccess !== true ||
      cohort.boundary?.actionTaken !== false ||
      cohort.boundary?.executionAuthority !== 'none' ||
      !Array.isArray(cohort.worlds) || cohort.worlds.length < 2 || cohort.worlds.length > MAX_WORLDS) return false;
  const { digest, ...payload } = cohort;
  return typeof digest === 'string' && /^[a-f0-9]{64}$/.test(digest) && sha(payload) === digest;
}
