import { compileMissionPlan } from './mission-task-graph.mjs';
import { verifyMissionEvolutionCycle } from './mission-evolution-cycle.mjs';

const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const fail = code => { throw new Error(code); };
const CAPABILITY_ID = /^[a-z][a-z0-9._-]{1,63}$/;

function normalizeCapability(profile, taskPermissions, expectedRisk, code) {
  if (!isRecord(profile) || !CAPABILITY_ID.test(profile.id ?? '') ||
      typeof profile.version !== 'string' || !profile.version.trim() || profile.version.length > 64 ||
      !Array.isArray(profile.permissions) || !Array.isArray(taskPermissions) ||
      !['read', 'write', 'external'].includes(profile.maxRisk) ||
      (expectedRisk === 'write' && profile.maxRisk !== 'write') ||
      (expectedRisk === 'read' && profile.maxRisk !== 'read')) fail(code);
  const permissions = [...new Set(taskPermissions)];
  if (permissions.some(permission => typeof permission !== 'string' ||
      !permission.trim() || permission.length > 128 ||
      !profile.permissions.includes(permission))) fail('MISSION_EVOLUTION_TASK_PERMISSION_ESCALATION');
  return {
    profile: {
      id: profile.id, version: profile.version,
      permissions: [...new Set(profile.permissions)],
      maxRisk: profile.maxRisk,
      approvalRequired: profile.approvalRequired === true
    },
    taskPermissions: permissions.sort()
  };
}

/**
 * Compile a generation into the existing bounded Mission DAG. Child runs are
 * parallel write-scoped tasks; the evaluator is a read-scoped join task that
 * depends on every candidate result. No runtime, credentials or workers are
 * created here: trusted adapters still own execution and authorization.
 */
export function createMissionEvolutionTaskPlan({
  cycle, candidateCapability, candidatePermissions = [],
  evaluatorCapability, evaluatorPermissions = []
} = {}) {
  if (!verifyMissionEvolutionCycle(cycle)) fail('MISSION_EVOLUTION_CYCLE_NOT_VERIFIED');
  if (isRecord(candidateCapability) && isRecord(evaluatorCapability) &&
      candidateCapability.id === evaluatorCapability.id &&
      candidateCapability.version === evaluatorCapability.version) {
    fail('MISSION_EVOLUTION_CAPABILITY_PROFILES_MUST_BE_DISTINCT');
  }
  const candidate = normalizeCapability(
    candidateCapability, candidatePermissions, 'write', 'MISSION_EVOLUTION_CANDIDATE_CAPABILITY_INVALID'
  );
  const evaluator = normalizeCapability(
    evaluatorCapability, evaluatorPermissions, 'read', 'MISSION_EVOLUTION_EVALUATOR_CAPABILITY_INVALID'
  );
  if (candidate.profile.id + '@' + candidate.profile.version ===
      evaluator.profile.id + '@' + evaluator.profile.version) {
    fail('MISSION_EVOLUTION_CAPABILITY_PROFILES_MUST_BE_DISTINCT');
  }
  const taskIds = cycle.candidates.map((_, index) => 'candidate_' + String(index + 1).padStart(3, '0'));
  const candidateTasks = cycle.candidates.map((entry, index) => ({
    id: taskIds[index],
    goal: 'Run isolated NyaNinja candidate ' + entry.candidateId + ' against the pinned evolution objective.',
    capability: { id: candidate.profile.id, version: candidate.profile.version },
    risk: 'write',
    permissions: candidate.taskPermissions,
    dependsOn: [],
    context: {
      evolution: {
        cycleDigest: cycle.cycleDigest, candidateId: entry.candidateId,
        instanceId: entry.instanceId, hypothesis: entry.hypothesis,
        variant: entry.variant, baseSha: cycle.baseSha
      }
    },
    resultSchema: 'nyaninja/evolution-candidate-result/v1'
  }));
  const evaluatorTask = {
    id: 'evaluate_generation',
    goal: 'Independently evaluate all candidate reports against the pre-registered baseline and acceptance checks.',
    capability: { id: evaluator.profile.id, version: evaluator.profile.version },
    risk: 'read',
    permissions: evaluator.taskPermissions,
    dependsOn: taskIds,
    context: {
      evolution: {
        cycleDigest: cycle.cycleDigest,
        objective: cycle.objective,
        baseline: cycle.baseline,
        acceptance: cycle.acceptance,
        budget: cycle.budget
      },
      toolArguments: { candidateReports: cycle.candidates.map(() => ({})) },
      inputBindings: taskIds.map((fromTaskId, index) => ({
        fromTaskId, fromPath: '/report', toPath: '/candidateReports/' + index
      }))
    },
    resultSchema: 'nyaninja/evolution-decision/v1'
  };
  const capabilityProfiles = [candidate.profile, evaluator.profile];
  const plan = compileMissionPlan({
    plan: {
      schema: 'nyaninja/mission-plan/v1',
      missionId: cycle.missionId,
      projectId: cycle.projectId,
      maxParallelism: Math.min(cycle.budget.maxParallelism, cycle.candidates.length),
      tasks: [...candidateTasks, evaluatorTask]
    },
    capabilityProfiles
  });
  const frozenProfiles = capabilityProfiles.map(profile => Object.freeze({
    ...profile, permissions: Object.freeze([...profile.permissions])
  }));
  return Object.freeze({ plan, capabilityProfiles: Object.freeze(frozenProfiles) });
}
