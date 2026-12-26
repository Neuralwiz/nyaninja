import { validateRequirementContract } from '../core/requirement-contract.mjs';

const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);

export function deriveOwnerRequirementContract(ownerGoal) {
  const intent = typeof ownerGoal === 'string' ? ownerGoal.slice(0, 12000) : '';
  if (intent.trim().length < 4) throw new Error('REQUIREMENT_OWNER_GOAL_REQUIRED');
  const sourceText = intent.length <= 500 ? intent : intent.slice(0, 500);
  if (sourceText.length < 4 || !intent.includes(sourceText)) {
    throw new Error('REQUIREMENT_OBJECTIVE_INVALID');
  }
  return validateRequirementContract({
    objectives: [{
      id: 'owner-request',
      sourceText,
      outcome: intent.trim().slice(0, 600),
      importance: 1
    }]
  }, intent);
}

export function planOmitsAllRequirementIds(plan) {
  return isRecord(plan) && Array.isArray(plan.tasks) && plan.tasks.length > 0 &&
    plan.tasks.every(task => !Array.isArray(task?.requirementIds) || task.requirementIds.length === 0);
}

function taskCapabilityId(task) {
  if (typeof task?.capability === 'string') {
    const value = task.capability.trim();
    const separator = value.lastIndexOf('@');
    return separator > 0 ? value.slice(0, separator) : value;
  }
  return typeof task?.capability?.id === 'string' ? task.capability.id : '';
}

/** Laboratory setup/construct/verify receipts do not carry artifactDigest or sha256. */
export function taskCanBindRequirementArtifact(task) {
  const capabilityId = taskCapabilityId(task);
  if (capabilityId === 'laboratory.inspect' || capabilityId === 'laboratory.export') return true;
  if (capabilityId.startsWith('laboratory.')) return false;
  return capabilityId.length > 0;
}

export const FALLBACK_OWNER_REQUIREMENT_ID = 'owner-request';

function mappedRequirementIds(plan) {
  return (plan?.tasks ?? []).flatMap(task => Array.isArray(task?.requirementIds) ? task.requirementIds : []);
}

export function compiledPlanUsesOnlyFallbackRequirement(compiledPlan) {
  const ids = mappedRequirementIds(compiledPlan);
  return ids.length > 0 && ids.every(id => id === FALLBACK_OWNER_REQUIREMENT_ID);
}

export function contractContainsFallbackRequirement(contract) {
  return (contract?.objectives ?? []).some(objective => objective?.id === FALLBACK_OWNER_REQUIREMENT_ID);
}

function mapRequirementIdsOntoPlan(plan, objectiveIds) {
  const artifactTasks = plan.tasks.filter(taskCanBindRequirementArtifact);
  const mappedIds = new Set((artifactTasks.length ? artifactTasks : [plan.tasks.at(-1)]).map(task => task.id));
  return {
    ...plan,
    tasks: plan.tasks.map(task => {
      if (!mappedIds.has(task.id)) {
        const { requirementIds, ...rest } = task;
        return rest;
      }
      return { ...task, requirementIds: [...objectiveIds] };
    })
  };
}

export function populateOmittedRequirementIds(plan, contract) {
  if (!planOmitsAllRequirementIds(plan)) return plan;
  const objectiveIds = (contract?.objectives ?? [])
    .map(objective => objective?.id)
    .filter(id => typeof id === 'string' && id.trim());
  if (objectiveIds.length < 1) return plan;
  return mapRequirementIdsOntoPlan(plan, objectiveIds);
}

export function remapFallbackRequirementIds(plan, contract) {
  if (!compiledPlanUsesOnlyFallbackRequirement(plan) || contractContainsFallbackRequirement(contract)) return plan;
  const objectiveIds = (contract?.objectives ?? [])
    .map(objective => objective?.id)
    .filter(id => typeof id === 'string' && id.trim());
  if (objectiveIds.length < 1) return plan;
  return mapRequirementIdsOntoPlan(plan, objectiveIds);
}

export function normalizePlanCapabilities(plan, capabilityProfiles) {
  if (!isRecord(plan) || !Array.isArray(plan.tasks) || !Array.isArray(capabilityProfiles)) return plan;
  return {
    ...plan,
    tasks: plan.tasks.map(task => {
      if (!isRecord(task) || typeof task.capability !== 'string') return task;
      const normalized = normalizeRegisteredCapability(task.capability, capabilityProfiles);
      return normalized ? { ...task, capability: normalized } : task;
    })
  };
}

export function normalizeRegisteredCapability(capability, capabilityProfiles) {
  if (typeof capability !== 'string' || !capability.trim() || !Array.isArray(capabilityProfiles)) return null;
  const value = capability.trim();
  const separator = value.lastIndexOf('@');
  if (separator > 0) {
    const id = value.slice(0, separator);
    const version = value.slice(separator + 1);
    const exact = capabilityProfiles.filter(profile => profile?.id === id && profile?.version === version);
    return exact.length === 1 ? { id, version } : null;
  }
  const matches = capabilityProfiles.filter(profile => profile?.id === value);
  return matches.length === 1 ? { id: matches[0].id, version: matches[0].version } : null;
}

export function rawPlanFromCompiled(compiled) {
  return {
    schema: 'nyaninja/mission-plan/v1',
    missionId: compiled.missionId,
    projectId: compiled.projectId,
    maxParallelism: compiled.maxParallelism,
    tasks: compiled.tasks.map(task => ({
      id: task.id,
      goal: task.goal,
      capability: { id: task.capability.id, version: task.capability.version },
      risk: task.risk,
      permissions: [...task.permissions],
      dependsOn: [...task.dependsOn],
      context: structuredClone(task.context ?? {}),
      resultSchema: task.resultSchema,
      ...(task.worker ? { worker: { id: task.worker.id, version: task.worker.version } } : {}),
      ...(Array.isArray(task.requirementIds) && task.requirementIds.length
        ? { requirementIds: [...task.requirementIds] } : {})
    }))
  };
}

export function compiledPlanOmitsAllRequirementIds(compiledPlan) {
  return isRecord(compiledPlan) && Array.isArray(compiledPlan.tasks) && compiledPlan.tasks.length > 0 &&
    compiledPlan.tasks.every(task => !Array.isArray(task?.requirementIds) || task.requirementIds.length === 0);
}
