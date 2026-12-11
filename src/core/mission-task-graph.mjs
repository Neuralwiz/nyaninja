import { createHash } from 'node:crypto';
import { canonicalJson } from './journal.mjs';
import { normalizeBotProfiles, resolveBotProfile, resolveBotProfileLimits, selectBotProfileForTask } from './bot-profiles.mjs';

const MAX_TASKS = 24;
const MAX_PARALLELISM = 4;
const RISK = Object.freeze({ read: 0, write: 1, external: 2 });
const TASK_ID = /^[a-z][a-z0-9_-]{0,63}$/;
const CAPABILITY_ID = /^[a-z][a-z0-9._-]{1,63}$/;
const fail = code => { throw new Error(code); };
const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const digest = value => createHash('sha256').update(value).digest('hex');
const deepFreeze = value => {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    for (const child of Object.values(value)) deepFreeze(child);
    Object.freeze(value);
  }
  return value;
};

function boundedJson(value, maxBytes, code) {
  if (!isRecord(value) || (Object.getPrototypeOf(value) !== Object.prototype && Object.getPrototypeOf(value) !== null)) fail(code);
  let serialized;
  try { serialized = JSON.stringify(value); } catch { fail(code); }
  if (typeof serialized !== 'string' || new TextEncoder().encode(serialized).byteLength > maxBytes) fail(code);
  let copy;
  try { copy = JSON.parse(serialized); } catch { fail(code); }
  if (!isRecord(copy)) fail(code);
  return copy;
}

function assertString(value, code, max = 256) {
  if (typeof value !== 'string' || !value.trim() || value.length > max) fail(code);
  return value;
}

function validateInputBindings(value, { dependsOn, toolArguments }) {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > 16 || !isRecord(toolArguments)) fail('MISSION_TASK_INPUT_BINDINGS_INVALID');
  const destinations = [];
  return value.map(binding => {
    if (!isRecord(binding) ||
        typeof binding.fromTaskId !== 'string' || !dependsOn.includes(binding.fromTaskId) ||
        typeof binding.fromPath !== 'string' || binding.fromPath.length > 512 ||
        typeof binding.toPath !== 'string' || binding.toPath.length > 512) {
      fail('MISSION_TASK_INPUT_BINDING_INVALID');
    }
    const parsePointer = pointer => {
      if (!pointer.startsWith('/') || /~(?![01])/.test(pointer)) fail('MISSION_TASK_INPUT_POINTER_INVALID');
      const parts = pointer.slice(1).split('/').map(part => part.replace(/~1/g, '/').replace(/~0/g, '~'));
      if (parts.some(part => !part || ['__proto__', 'prototype', 'constructor'].includes(part))) {
        fail('MISSION_TASK_INPUT_POINTER_INVALID');
      }
      return parts;
    };
    parsePointer(binding.fromPath);
    const to = parsePointer(binding.toPath);
    let target = toolArguments;
    for (const segment of to) {
      if (Array.isArray(target)) {
        if (!/^(0|[1-9][0-9]*)$/.test(segment) || Number(segment) >= target.length) fail('MISSION_TASK_INPUT_BINDING_TARGET_MISSING');
        target = target[Number(segment)];
      } else {
        if (!isRecord(target) || !Object.hasOwn(target, segment)) fail('MISSION_TASK_INPUT_BINDING_TARGET_MISSING');
        target = target[segment];
      }
    }
    if (destinations.some(existing => existing.length <= to.length && existing.every((part, index) => part === to[index]) ||
        to.length <= existing.length && to.every((part, index) => part === existing[index]))) {
      fail('MISSION_TASK_INPUT_BINDING_TARGET_OVERLAP');
    }
    destinations.push(to);
    return { fromTaskId: binding.fromTaskId, fromPath: binding.fromPath, toPath: binding.toPath };
  });
}

function assertStringList(value, code, maxItems = 16) {
  if (!Array.isArray(value) || value.length > maxItems) fail(code);
  const seen = new Set();
  for (const item of value) {
    assertString(item, code, 128);
    if (seen.has(item)) fail(code);
    seen.add(item);
  }
  return [...value].sort();
}

/**
 * Compile an untrusted Commander plan into a bounded, deterministic DAG.
 * Capability profiles are trusted runtime configuration; the plan cannot grant itself permissions.
 */
export function compileMissionPlan({ plan, capabilityProfiles, botProfiles = [], maxTasks = MAX_TASKS } = {}) {
  if (!isRecord(plan) || plan.schema !== 'nyaninja/mission-plan/v1') fail('MISSION_PLAN_SCHEMA_INVALID');
  assertString(plan.missionId, 'MISSION_PLAN_ID_INVALID', 128);
  assertString(plan.projectId, 'MISSION_PLAN_PROJECT_INVALID', 128);
  if (!Number.isInteger(maxTasks) || maxTasks < 1 || maxTasks > MAX_TASKS) fail('MISSION_PLAN_LIMIT_INVALID');
  if (!Number.isInteger(plan.maxParallelism) || plan.maxParallelism < 1 || plan.maxParallelism > MAX_PARALLELISM) {
    fail('MISSION_PLAN_PARALLELISM_INVALID');
  }
  if (!Array.isArray(plan.tasks) || plan.tasks.length < 1 || plan.tasks.length > maxTasks) fail('MISSION_PLAN_TASK_COUNT_INVALID');
  if (!Array.isArray(capabilityProfiles) || capabilityProfiles.length < 1) fail('MISSION_CAPABILITY_PROFILES_REQUIRED');

  const trustedBotProfiles = normalizeBotProfiles(botProfiles);
  const profiles = new Map();
  for (const profile of capabilityProfiles) {
    if (!isRecord(profile) || !CAPABILITY_ID.test(profile.id || '') ||
        typeof profile.version !== 'string' || !profile.version.trim() || profile.version.length > 64 ||
        !Array.isArray(profile.permissions) || !Object.hasOwn(RISK, profile.maxRisk)) {
      fail('MISSION_CAPABILITY_PROFILE_INVALID');
    }
    const key = profile.id + '@' + profile.version;
    if (profiles.has(key)) fail('MISSION_CAPABILITY_PROFILE_DUPLICATE');
    profiles.set(key, {
      id: profile.id,
      version: profile.version,
      permissions: new Set(assertStringList(profile.permissions, 'MISSION_CAPABILITY_PERMISSIONS_INVALID', 32)),
      maxRisk: profile.maxRisk,
      approvalRequired: profile.approvalRequired === true
    });
  }

  const ids = new Set();
  const normalized = plan.tasks.map(task => {
    if (!isRecord(task) || !TASK_ID.test(task.id || '')) fail('MISSION_TASK_ID_INVALID');
    if (ids.has(task.id)) fail('MISSION_TASK_DUPLICATE');
    ids.add(task.id);
    assertString(task.goal, 'MISSION_TASK_GOAL_INVALID', 4000);
    if (!isRecord(task.capability)) fail('MISSION_TASK_CAPABILITY_INVALID');
    const capabilityId = assertString(task.capability.id, 'MISSION_TASK_CAPABILITY_INVALID', 64);
    const capabilityVersion = assertString(task.capability.version, 'MISSION_TASK_CAPABILITY_INVALID', 64);
    const profile = profiles.get(capabilityId + '@' + capabilityVersion);
    if (!profile) fail('MISSION_CAPABILITY_VERSION_NOT_REGISTERED');
    if (!Object.hasOwn(RISK, task.risk) || RISK[task.risk] > RISK[profile.maxRisk]) fail('MISSION_TASK_RISK_EXCEEDS_PROFILE');
    const permissions = assertStringList(task.permissions ?? [], 'MISSION_TASK_PERMISSIONS_INVALID', 32);
    if (permissions.some(permission => !profile.permissions.has(permission))) fail('MISSION_TASK_PERMISSION_ESCALATION');
    const workerTask = { capability: { id: capabilityId, version: capabilityVersion }, risk: task.risk, permissions };
    const worker = task.worker === null ? null
      : task.worker === undefined || task.worker === 'auto'
        ? selectBotProfileForTask(trustedBotProfiles, workerTask)
        : resolveBotProfile(trustedBotProfiles, task.worker, workerTask);
    const workerLimits = worker ? resolveBotProfileLimits(worker) : null;
    const dependsOn = assertStringList(task.dependsOn ?? [], 'MISSION_TASK_DEPENDENCIES_INVALID', 8);
    if (dependsOn.includes(task.id)) fail('MISSION_TASK_SELF_DEPENDENCY');
    const context = boundedJson(task.context ?? {}, 8192, 'MISSION_TASK_CONTEXT_INVALID');
    const inputBindings = validateInputBindings(context.inputBindings, { dependsOn, toolArguments: context.toolArguments });
    if (inputBindings.length) context.inputBindings = inputBindings;
    else delete context.inputBindings;
    assertString(task.resultSchema, 'MISSION_TASK_RESULT_SCHEMA_INVALID', 160);
    const requirementIds = task.requirementIds === undefined ? [] : assertStringList(task.requirementIds, 'MISSION_TASK_REQUIREMENTS_INVALID', 24);
    if (requirementIds.some(id => !/^[a-z][a-z0-9._-]{1,63}$/.test(id))) fail('MISSION_TASK_REQUIREMENTS_INVALID');
    const normalizedTask = {
      id: task.id,
      goal: task.goal,
      requirementIds,
      capability: { id: capabilityId, version: capabilityVersion },
      risk: task.risk,
      permissions,
      requiresApproval: profile.approvalRequired || task.risk === 'external',
      dependsOn,
      context,
      resultSchema: task.resultSchema
    };
    if (worker) {
      normalizedTask.worker = { id: worker.id, version: worker.version };
      normalizedTask.workerLimits = { ...workerLimits };
    }
    return normalizedTask;
  });

  for (const task of normalized) {
    for (const dependency of task.dependsOn) {
      if (!ids.has(dependency)) fail('MISSION_TASK_DEPENDENCY_UNKNOWN');
    }
  }

  // Stable Kahn topological sort. The original task order never changes the graph's meaning.
  const byId = new Map(normalized.map(task => [task.id, task]));
  const indegree = new Map(normalized.map(task => [task.id, task.dependsOn.length]));
  const dependents = new Map(normalized.map(task => [task.id, []]));
  for (const task of normalized) for (const dependency of task.dependsOn) dependents.get(dependency).push(task.id);
  const ready = [...indegree].filter(([, degree]) => degree === 0).map(([id]) => id).sort();
  const order = [];
  while (ready.length) {
    const id = ready.shift();
    order.push(id);
    for (const dependent of dependents.get(id).sort()) {
      const next = indegree.get(dependent) - 1;
      indegree.set(dependent, next);
      if (next === 0) {
        ready.push(dependent);
        ready.sort();
      }
    }
  }
  if (order.length !== normalized.length) fail('MISSION_TASK_GRAPH_CYCLE');

  const tasks = order.map(id => byId.get(id));
  const canonicalPlan = {
    schema: plan.schema,
    missionId: plan.missionId,
    projectId: plan.projectId,
    maxParallelism: plan.maxParallelism,
    tasks
  };
  const planDigest = digest(canonicalJson(canonicalPlan));
  return Object.freeze({
    ...canonicalPlan,
    tasks: Object.freeze(tasks.map(task => Object.freeze({
      ...task,
      capability: Object.freeze(task.capability),
      ...(task.worker ? { worker: Object.freeze({ ...task.worker }), workerLimits: Object.freeze({ ...task.workerLimits }) } : {}),
      permissions: Object.freeze(task.permissions),
      dependsOn: Object.freeze(task.dependsOn),
      context: deepFreeze(task.context)
    }))),
    topologicalOrder: Object.freeze(order),
    planDigest
  });
}

/**
 * Verify the self-contained integrity and identity of a compiled plan.
 * This does not replace compilation against trusted capability profiles; it lets
 * the reducer reject mutated or mismatched compiled-plan payloads on every transition.
 */
export function verifyCompiledMissionPlan(compiledPlan, { missionId, projectId } = {}) {
  if (!isRecord(compiledPlan) ||
      compiledPlan.schema !== 'nyaninja/mission-plan/v1' ||
      typeof compiledPlan.missionId !== 'string' ||
      typeof compiledPlan.projectId !== 'string' ||
      (missionId !== undefined && compiledPlan.missionId !== missionId) ||
      (projectId !== undefined && compiledPlan.projectId !== projectId) ||
      !Number.isInteger(compiledPlan.maxParallelism) ||
      !Array.isArray(compiledPlan.tasks) ||
      !Array.isArray(compiledPlan.topologicalOrder) ||
      compiledPlan.topologicalOrder.length !== compiledPlan.tasks.length ||
      !/^[a-f0-9]{64}$/.test(compiledPlan.planDigest || '')) return false;
  for (const task of compiledPlan.tasks) {
    if (task?.worker && task.workerLimits !== undefined) {
      const limits = task.workerLimits;
      if (!isRecord(limits) || !Number.isInteger(limits.maxParallelTasks) || limits.maxParallelTasks < 1 || limits.maxParallelTasks > 4 ||
          !Number.isSafeInteger(limits.maxModelCostMicroUsd) || limits.maxModelCostMicroUsd < 1 || limits.maxModelCostMicroUsd > 5_000_000 ||
          !Number.isInteger(limits.maxExecutionMs) || limits.maxExecutionMs < 1_000 || limits.maxExecutionMs > 900_000 ||
          !Number.isInteger(limits.maxSteps) || limits.maxSteps < 1 || limits.maxSteps > 64 ||
          !Number.isInteger(limits.maxOutputBytes) || limits.maxOutputBytes < 1_024 || limits.maxOutputBytes > 64 * 1024) return false;
    } else if (!task?.worker && task?.workerLimits !== undefined) return false;
  }
  const taskIds = compiledPlan.tasks.map(task => task?.id);
  if (taskIds.some(id => typeof id !== 'string') ||
      new Set(taskIds).size !== taskIds.length ||
      taskIds.some((id, index) => compiledPlan.topologicalOrder[index] !== id)) return false;
  const canonicalPlan = {
    schema: compiledPlan.schema,
    missionId: compiledPlan.missionId,
    projectId: compiledPlan.projectId,
    maxParallelism: compiledPlan.maxParallelism,
    tasks: compiledPlan.tasks
  };
  return digest(canonicalJson(canonicalPlan)) === compiledPlan.planDigest;
}

/**
 * Derive dispatch eligibility from observed task states.
 * A dependency unlocks work only after its result has an independent passed verification.
 */
export function deriveTaskReadiness(compiledPlan, taskStates = {}) {
  if (!compiledPlan || !Array.isArray(compiledPlan.tasks) || !isRecord(taskStates)) fail('MISSION_TASK_STATE_INPUT_INVALID');
  const known = new Set(compiledPlan.tasks.map(task => task.id));
  for (const [id, state] of Object.entries(taskStates)) {
    if (!known.has(id)) fail('MISSION_TASK_STATE_UNKNOWN');
    if (!isRecord(state) || !['pending', 'running', 'completed', 'failed', 'cancelled', 'blocked', 'unknown'].includes(state.status)) fail('MISSION_TASK_STATE_INVALID');
    if (state.verification !== undefined && (!isRecord(state.verification) || !['passed', 'failed', 'not_run'].includes(state.verification.status))) fail('MISSION_TASK_VERIFICATION_STATE_INVALID');
  }
  const terminalFailure = new Set(['failed', 'cancelled', 'blocked', 'unknown']);
  return compiledPlan.tasks.map(task => {
    const observed = taskStates[task.id] ?? { status: 'pending' };
    if (!isRecord(observed) || !['pending', 'running', 'completed', 'failed', 'cancelled', 'blocked', 'unknown'].includes(observed.status)) {
      fail('MISSION_TASK_STATE_INVALID');
    }
    if (observed.status === 'running') return { taskId: task.id, status: 'running', reason: null };
    if (observed.status === 'failed' || observed.status === 'cancelled' || observed.status === 'blocked' || observed.status === 'unknown') {
      return { taskId: task.id, status: observed.status, reason: observed.reason ?? null };
    }
    if (observed.status === 'completed') {
      if (observed.verification?.status === 'passed') return { taskId: task.id, status: 'verified', reason: null };
      if (observed.verification?.status === 'failed') return { taskId: task.id, status: 'verification_failed', reason: 'INDEPENDENT_VERIFICATION_FAILED' };
      return { taskId: task.id, status: 'needs_verification', reason: 'RESULT_NOT_INDEPENDENTLY_VERIFIED' };
    }
    const dependencies = task.dependsOn.map(id => ({ id, state: taskStates[id] ?? { status: 'pending' } }));
    const failed = dependencies.find(item => terminalFailure.has(item.state.status) || (item.state.status === 'completed' && item.state.verification?.status === 'failed'));
    if (failed) return { taskId: task.id, status: 'blocked', reason: 'DEPENDENCY_FAILED:' + failed.id };
    const unverified = dependencies.find(item => item.state.status === 'completed' && item.state.verification?.status !== 'passed');
    if (unverified) return { taskId: task.id, status: 'blocked', reason: 'DEPENDENCY_NOT_VERIFIED:' + unverified.id };
    const waiting = dependencies.find(item => item.state.status !== 'completed' || item.state.verification?.status !== 'passed');
    return waiting
      ? { taskId: task.id, status: 'waiting', reason: 'DEPENDENCIES_PENDING' }
      : { taskId: task.id, status: 'ready', reason: null };
  });
}

/** Return a stable, bounded dispatch batch; this function never executes tasks. */
export function selectReadyTasks(compiledPlan, taskStates = {}, activeCount = 0) {
  if (!Number.isInteger(activeCount) || activeCount < 0) fail('MISSION_ACTIVE_COUNT_INVALID');
  const readiness = deriveTaskReadiness(compiledPlan, taskStates);
  const slots = Math.max(0, compiledPlan.maxParallelism - activeCount);
  if (!slots) return [];
  const tasks = new Map(compiledPlan.tasks.map(task => [task.id, task]));
  const activeByWorker = new Map();
  for (const [taskId, state] of Object.entries(taskStates)) {
    if (state?.status !== 'running') continue;
    const worker = tasks.get(taskId)?.worker;
    if (!worker) continue;
    const key = worker.id + '@' + worker.version;
    activeByWorker.set(key, (activeByWorker.get(key) ?? 0) + 1);
  }
  const selected = [];
  for (const item of readiness) {
    if (item.status !== 'ready' || selected.length >= slots) continue;
    const task = tasks.get(item.taskId);
    if (!task?.worker) { selected.push(item.taskId); continue; }
    const key = task.worker.id + '@' + task.worker.version;
    const limit = task.workerLimits?.maxParallelTasks ?? 1;
    const active = activeByWorker.get(key) ?? 0;
    if (active >= limit) continue;
    selected.push(item.taskId);
    activeByWorker.set(key, active + 1);
  }
  return selected;
}
