/**
 * Ordinary-chat Laboratory dispatch through the existing Mission plan,
 * scheduler claim and independent verifier. Direct chat calls never invent
 * taskId/claimId; the scheduler allocates the claim after a committed task exists.
 */
import { canonicalJson } from '../core/journal.mjs';
import { sanitizeObservedTaskError } from '../core/mission-task-scheduler.mjs';
import { LABORATORY_MISSION_TOOL_BINDINGS } from './mission-laboratory-bindings.mjs';

const TASK_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const LABORATORY_TOOLS = new Map(LABORATORY_MISSION_TOOL_BINDINGS.map(binding => [binding.toolName, binding]));

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

export function hasCommittedLaboratoryIdentity(context = {}) {
  return typeof context?.taskId === 'string' && TASK_ID.test(context.taskId) &&
    typeof context?.claimId === 'string' && TASK_ID.test(context.claimId);
}

export function wrapLaboratoryToolForChat(tool, getDispatch) {
  const original = tool.execute.bind(tool);
  return Object.freeze({
    ...tool,
    execute: async (args = {}, context = {}) => {
      if (hasCommittedLaboratoryIdentity(context)) return original(args, context);
      const dispatch = typeof getDispatch === 'function' ? getDispatch() : null;
      if (typeof dispatch !== 'function') throw new Error('LABORATORY_COMMITTED_TASK_IDENTITY_REQUIRED');
      return dispatch({ toolName: tool.name, args, context });
    }
  });
}

function laboratoryBinding(toolName) {
  return LABORATORY_TOOLS.get(toolName) ?? null;
}

function rawPlanFromCompiled(compiled) {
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
      ...(Array.isArray(task.requirementIds) && task.requirementIds.length
        ? { requirementIds: [...task.requirementIds] } : {})
    }))
  };
}

function matchingTask(compiled, toolName, args) {
  const binding = laboratoryBinding(toolName);
  if (!binding || !compiled) return null;
  const encoded = canonicalJson(args ?? {});
  return compiled.tasks.find(task =>
    task.capability?.id === binding.capabilityId &&
    task.capability?.version === binding.capabilityVersion &&
    canonicalJson(task.context?.toolArguments ?? {}) === encoded
  ) ?? null;
}

function nextTaskId(compiled, toolName) {
  const prefix = toolName.replace(/^mission_/, '').replace(/_/g, '-').slice(0, 40);
  const used = new Set((compiled?.tasks ?? []).map(task => task.id));
  for (let index = 1; index <= 24; index += 1) {
    const id = (prefix + '-' + index).slice(0, 64);
    if (!used.has(id) && /^[a-z][a-z0-9_-]{0,63}$/.test(id)) return id;
  }
  throw new Error('MISSION_PLAN_TASK_COUNT_INVALID');
}

function requirementIdsForNewLaboratoryPlan(mission) {
  // A brand-new Laboratory-only plan must map registered objectives or commit fails.
  // Extending an existing plan must not attach unrelated objectives to checkout.
  if (mission?.compiledPlan) return [];
  const objectives = mission?.requirementContract?.objectives;
  if (!Array.isArray(objectives) || objectives.length < 1) return [];
  return objectives.map(objective => objective?.id).filter(id => typeof id === 'string' && id.trim());
}

function makeLaboratoryTask({ compiled, toolName, args, tool, requirementIds = [] }) {
  const binding = laboratoryBinding(toolName);
  if (!binding) throw new Error('LABORATORY_TOOL_BINDING_UNAVAILABLE');
  const previous = compiled?.tasks?.at(-1)?.id ?? null;
  return {
    id: nextTaskId(compiled, toolName),
    goal: 'Execute ' + toolName + ' through the committed Mission scheduler.',
    capability: { id: binding.capabilityId, version: binding.capabilityVersion },
    risk: tool.risk === 'read' ? 'read' : 'write',
    permissions: [...binding.permissions],
    dependsOn: previous ? [previous] : [],
    context: { toolArguments: structuredClone(args ?? {}) },
    resultSchema: 'nyaninja/mission-task-result/v1',
    ...(requirementIds.length ? { requirementIds: [...requirementIds] } : {})
  };
}

async function appendPlanCommitted({ coordinator, projectId, missionId, runId, plan, idempotencyKey }) {
  const committed = await coordinator.appendMissionEvent({
    projectId, missionId, type: 'mission.plan_committed',
    actor: { kind: 'operator', id: 'studio-chat' },
    correlationId: missionId, causationId: runId,
    idempotencyKey,
    payload: { plan }
  });
  const mission = committed?.mission;
  if (!isRecord(mission) || !isRecord(mission.compiledPlan) || mission.compiledPlan.planDigest !== mission.planDigest) {
    throw new Error('COMMANDER_PLAN_COMMIT_NOT_CONFIRMED');
  }
  return mission;
}

async function appendPlanExtended({ coordinator, projectId, missionId, runId, plan, previousPlanDigest, idempotencyKey }) {
  const extended = await coordinator.appendMissionEvent({
    projectId, missionId, type: 'mission.plan_extended',
    actor: { kind: 'operator', id: 'studio-chat' },
    correlationId: missionId, causationId: runId,
    idempotencyKey,
    payload: { plan, previousPlanDigest }
  });
  const mission = extended?.mission;
  if (!isRecord(mission) || !isRecord(mission.compiledPlan) || mission.compiledPlan.planDigest !== mission.planDigest) {
    throw new Error('COMMANDER_PLAN_EXTEND_NOT_CONFIRMED');
  }
  if (typeof coordinator.migrateMissionTaskPlanDigest === 'function') {
    await coordinator.migrateMissionTaskPlanDigest({
      projectId, missionId, fromPlanDigest: previousPlanDigest, toPlanDigest: mission.planDigest
    });
  }
  return mission;
}

export function createChatLaboratoryDispatch({
  coordinator,
  runtime,
  registry,
  bindings,
  authorizeTask,
  verifyTask,
  consumeApproval = null,
  projectId,
  missionId,
  runId,
  ownerId,
  getMissionFence,
  assertMissionFence = null
} = {}) {
  if (!coordinator || !runtime || !registry || !Array.isArray(bindings) ||
      typeof authorizeTask !== 'function' || typeof verifyTask !== 'function' ||
      typeof projectId !== 'string' || typeof missionId !== 'string' || typeof runId !== 'string') {
    throw new Error('CHAT_LABORATORY_DISPATCH_CONFIGURATION_INVALID');
  }

  return async function dispatchChatLaboratory({ toolName, args }) {
    const tool = registry.get(toolName);
    const binding = laboratoryBinding(toolName);
    if (!tool || !binding) throw new Error('LABORATORY_TOOL_BINDING_UNAVAILABLE');
    if (typeof coordinator.getMission !== 'function') throw new Error('COMMANDER_COORDINATOR_REQUIRED');

    let mission = await coordinator.getMission({ projectId, missionId });
    if (!mission) throw new Error('COMMANDER_MISSION_NOT_FOUND');

    let task = matchingTask(mission.compiledPlan, toolName, args);
    if (!task) {
      const requirementIds = requirementIdsForNewLaboratoryPlan(mission);
      const nextTask = makeLaboratoryTask({
        compiled: mission.compiledPlan, toolName, args, tool, requirementIds
      });
      if (!mission.compiledPlan) {
        if (mission.state !== 'understanding') throw new Error('LABORATORY_COMMITTED_TASK_IDENTITY_REQUIRED');
        mission = await appendPlanCommitted({
          coordinator, projectId, missionId, runId,
          plan: {
            schema: 'nyaninja/mission-plan/v1',
            projectId, missionId, maxParallelism: 1,
            tasks: [nextTask]
          },
          idempotencyKey: 'chat-lab-plan:' + runId + ':' + nextTask.id
        });
      } else if (['planned', 'executing'].includes(mission.state)) {
        const previousPlanDigest = mission.planDigest;
        const plan = rawPlanFromCompiled(mission.compiledPlan);
        plan.tasks.push(nextTask);
        mission = await appendPlanExtended({
          coordinator, projectId, missionId, runId, plan, previousPlanDigest,
          idempotencyKey: 'chat-lab-extend:' + runId + ':' + nextTask.id
        });
      } else {
        throw new Error('LABORATORY_COMMITTED_TASK_IDENTITY_REQUIRED');
      }
      task = matchingTask(mission.compiledPlan, toolName, args);
    }
    if (!task) throw new Error('LABORATORY_COMMITTED_TASK_IDENTITY_REQUIRED');

    if (mission.state === 'planned') {
      await coordinator.appendMissionEvent({
        projectId, missionId, type: 'mission.execution_started',
        actor: { kind: 'operator', id: 'studio-chat' },
        correlationId: missionId, causationId: runId,
        idempotencyKey: 'chat-lab-exec:' + mission.planDigest,
        payload: { planDigest: mission.planDigest }
      });
      mission = await coordinator.getMission({ projectId, missionId });
    }

    const fence = typeof getMissionFence === 'function' ? getMissionFence() : null;
    const result = await runtime.runMissionTaskGraph({
      compiledPlan: mission.compiledPlan,
      projectId,
      missionId,
      planDigest: mission.planDigest,
      toolRegistry: registry,
      missionToolBindings: bindings,
      authorizeTask,
      verifyTask,
      consumeApproval,
      ownerId: ownerId ?? projectId,
      ...(fence ? { missionFence: fence } : {}),
      ...(typeof assertMissionFence === 'function' ? { assertMissionRunFence: assertMissionFence } : {})
    });

    const taskStates = isRecord(result?.taskStates) ? result.taskStates : {};
    const diagnostics = Object.entries(taskStates).map(([taskId, item]) => ({
      taskId,
      status: typeof item?.status === 'string' ? item.status : 'unknown',
      reason: typeof item?.reason === 'string' ? item.reason : null,
      observedError: typeof item?.observedError === 'string'
        ? sanitizeObservedTaskError(item.observedError)
        : null,
      verification: item?.verification?.status ?? null
    }));
    const failed = diagnostics.find(item =>
      ['unknown', 'failed', 'blocked', 'cancelled', 'verification_failed'].includes(item.status)
    ) ?? null;
    const state = taskStates[task.id];
    // A settled execution is not a verified repair. Never hand its output back
    // to ordinary chat as success until the independent verifier binds the
    // result digest. The scheduler may still be awaiting a verifier retry.
    const verification = state?.verification;
    const verified = state?.status === 'completed' && verification?.status === 'passed' &&
      typeof state.resultDigest === 'string' && verification.resultDigest === state.resultDigest;
    const verificationReason = state?.status === 'completed' && !verified
      ? verification?.status === 'failed' ? 'LABORATORY_VERIFICATION_FAILED'
        : verification?.status === 'passed' ? 'LABORATORY_VERIFICATION_BINDING_INVALID'
        : 'LABORATORY_VERIFICATION_PENDING'
      : null;
    if (failed || !state || state.status !== 'completed' || !isRecord(state.result) || !verified) {
      const reason = typeof failed?.reason === 'string' ? failed.reason
        : verificationReason
        ?? (typeof state?.reason === 'string' ? state.reason
          : typeof result?.reason === 'string' ? result.reason
          : 'LABORATORY_EXECUTION_FAILED');
      return {
        status: failed?.status === 'unknown' || state?.status === 'unknown' ? 'unknown'
          : verificationReason === 'LABORATORY_VERIFICATION_PENDING' ? 'blocked' : 'failed',
        reason: /^[A-Z0-9_:-]{1,120}$/.test(reason) ? reason : 'LABORATORY_EXECUTION_FAILED',
        toolName,
        taskId: failed?.taskId ?? task.id,
        requestedTaskId: task.id,
        observedError: failed?.observedError
          ?? (typeof state?.observedError === 'string' ? sanitizeObservedTaskError(state.observedError) : null)
          ?? (/^[A-Z0-9_:-]{1,120}$/.test(reason) ? reason : sanitizeObservedTaskError(reason)),
        tasks: diagnostics
      };
    }
    return {
      ...state.result,
      taskId: task.id,
      claimId: state.claimId ?? null,
      verification: state.verification?.status ?? 'not_run',
      resultDigest: state.resultDigest ?? null
    };
  };
}
