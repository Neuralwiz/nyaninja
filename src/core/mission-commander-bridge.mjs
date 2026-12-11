import { verifyCompiledMissionPlan } from './mission-task-graph.mjs';
import { createHash } from 'node:crypto';
import { canonicalJson } from './journal.mjs';

import { validateToolArguments } from './tool-registry.mjs';
import { createEvidenceLedger } from './evidence-ledger.mjs';

const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const fail = code => { throw new Error(code); };

/** Commit a model-authored plan through the project's authoritative DO compiler. */
export async function commitCommanderMissionPlan({
  coordinator, projectId, missionId, plan, runId, actorId = 'studio-chat'
} = {}) {
  if (typeof coordinator?.appendMissionEvent !== 'function') fail('COMMANDER_COORDINATOR_REQUIRED');
  if (typeof projectId !== 'string' || !projectId.trim() ||
      typeof missionId !== 'string' || !missionId.trim() ||
      typeof runId !== 'string' || !runId.trim()) fail('COMMANDER_MISSION_IDENTITY_REQUIRED');
  if (!isRecord(plan) || plan.projectId !== projectId || plan.missionId !== missionId) {
    fail('COMMANDER_PLAN_IDENTITY_MISMATCH');
  }
  if (typeof coordinator.getMission === 'function') {
    const current = await coordinator.getMission({ projectId, missionId });
    const objectives = current?.requirementContract?.objectives;
    if (Array.isArray(objectives) && objectives.length > 0) {
      if (!Array.isArray(plan.tasks)) fail('COMMANDER_PLAN_REQUIREMENT_MAPPING_INCOMPLETE');
      const objectiveIds = new Set(objectives.map(objective => objective?.id).filter(id => typeof id === 'string'));
      const mapped = new Set();
      for (const task of plan.tasks) {
        const requirementIds = Array.isArray(task?.requirementIds) ? task.requirementIds : [];
        if (requirementIds.some(id => typeof id !== 'string' || !objectiveIds.has(id))) {
          fail('COMMANDER_PLAN_REQUIREMENT_MAPPING_UNKNOWN');
        }
        for (const id of requirementIds) mapped.add(id);
      }
      if (objectives.some(objective => !mapped.has(objective.id))) {
        fail('COMMANDER_PLAN_REQUIREMENT_MAPPING_INCOMPLETE');
      }
    }
  }
  const committed = await coordinator.appendMissionEvent({
    projectId, missionId, type: 'mission.plan_committed',
    actor: { kind: 'operator', id: actorId },
    correlationId: missionId, causationId: runId,
    idempotencyKey: 'chat-plan:' + runId,
    payload: { plan }
  });
  const mission = committed?.mission;
  if (!isRecord(mission) || !isRecord(mission.compiledPlan) ||
      typeof mission.planDigest !== 'string' ||
      mission.compiledPlan.planDigest !== mission.planDigest) {
    fail('COMMANDER_PLAN_COMMIT_NOT_CONFIRMED');
  }
  return {
    created: committed.created === true,
    missionId, projectId,
    planDigest: mission.planDigest,
    taskCount: mission.compiledPlan.tasks.length,
    state: mission.state
  };
}

/**
 * Build a fail-closed verifier adapter from separately configured, read-only tools.
 * Verifier tools are never selected by the model: the binding is operator-owned and
 * the verifier must be distinct from the task's executor.
 */
export function createRegistryMissionVerifier({ registry, verifierBindings, executionBindings } = {}) {
  if (typeof registry?.get !== 'function') fail('MISSION_VERIFIER_REGISTRY_REQUIRED');
  if (!Array.isArray(verifierBindings) || verifierBindings.length === 0 || verifierBindings.length > 64) {
    fail('MISSION_VERIFIER_BINDINGS_REQUIRED');
  }
  const executors = new Map((Array.isArray(executionBindings) ? executionBindings : []).map(binding => [
    binding.capabilityId + '@' + binding.capabilityVersion, binding.toolName
  ]));
  const verifiers = new Map();
  for (const binding of verifierBindings) {
    if (!isRecord(binding) ||
        typeof binding.capabilityId !== 'string' || !/^[a-z][a-z0-9._-]{1,63}$/.test(binding.capabilityId) ||
        typeof binding.capabilityVersion !== 'string' || !binding.capabilityVersion.trim() ||
        typeof binding.toolName !== 'string' || !/^[a-z][a-z0-9_]{1,63}$/.test(binding.toolName) ||
        typeof binding.toolVersion !== 'string' || !binding.toolVersion.trim() ||
        !Array.isArray(binding.toolCapabilities) || binding.toolCapabilities.length < 1 ||
        binding.toolCapabilities.some(value => typeof value !== 'string' || !/^[a-z][a-z0-9._:-]{1,95}$/.test(value)) ||
        new Set(binding.toolCapabilities).size !== binding.toolCapabilities.length) {
      fail('MISSION_VERIFIER_BINDING_INVALID');
    }
    const key = binding.capabilityId + '@' + binding.capabilityVersion;
    if (verifiers.has(key)) fail('MISSION_VERIFIER_BINDING_DUPLICATE');
    verifiers.set(key, Object.freeze({
      toolName: binding.toolName,
      toolVersion: binding.toolVersion,
      toolCapabilities: new Set(binding.toolCapabilities)
    }));
  }

  const evaluatorDigestFor = binding => {
    const tool = registry.get(binding.toolName);
    return createHash('sha256').update(canonicalJson({
      toolName: binding.toolName, toolVersion: binding.toolVersion,
      toolCapabilities: [...binding.toolCapabilities].sort(),
      inputSchema: tool?.inputSchema ?? null, outputSchema: tool?.outputSchema ?? null,
      risk: tool?.risk ?? null, effects: [...(tool?.effects ?? [])].sort()
    })).digest('hex');
  };
  const bindingFor = task => {
    const key = task?.capability?.id + '@' + task?.capability?.version;
    const binding = verifiers.get(key);
    if (!binding || executors.get(key) === binding.toolName) return null;
    const tool = registry.get(binding.toolName);
    if (!tool || tool.availability !== true || tool.version !== binding.toolVersion ||
        tool.risk !== 'read' || tool.approvalPolicy === 'always' ||
        tool.capabilities.length !== binding.toolCapabilities.size ||
        tool.capabilities.some(capability => !binding.toolCapabilities.has(capability))) return null;
    return { id: binding.toolName, version: binding.toolVersion, evaluatorDigest: evaluatorDigestFor(binding) };
  };
  const verifyTask = async ({ task, result, resultDigest, missionId, projectId, planDigest, recoveryEnvelope, signal }) => {
    const key = task?.capability?.id + '@' + task?.capability?.version;
    const binding = verifiers.get(key);
    const notRun = reason => ({ status: 'not_run', resultDigest, reason });
    if (!binding) return notRun('MISSION_VERIFIER_NOT_BOUND');
    if (executors.get(key) === binding.toolName) return notRun('MISSION_VERIFIER_NOT_INDEPENDENT');
    const tool = registry.get(binding.toolName);
    if (!tool || tool.availability !== true) return notRun('MISSION_VERIFIER_UNAVAILABLE');
    if (tool.version !== binding.toolVersion) return notRun('MISSION_VERIFIER_VERSION_MISMATCH');
    if (tool.risk !== 'read' || tool.approvalPolicy === 'always') return notRun('MISSION_VERIFIER_RISK_INVALID');
    if (tool.capabilities.length !== binding.toolCapabilities.size ||
        tool.capabilities.some(capability => !binding.toolCapabilities.has(capability))) {
      return notRun('MISSION_VERIFIER_CAPABILITY_MISMATCH');
    }
    if (recoveryEnvelope) {
      const expected = recoveryEnvelope.executionBinding?.verifierBinding ?? null;
      const actual = bindingFor(task);
      if (!actual || canonicalJson(expected) !== canonicalJson(actual)) return notRun('MISSION_VERIFIER_BINDING_MISMATCH');
    }
    const input = {
      task: structuredClone(task),
      result: structuredClone(result),
      resultDigest,
      missionId, projectId, planDigest
    };
    const validation = validateToolArguments(tool.inputSchema, input);
    if (!validation.ok) return notRun('MISSION_VERIFIER_INPUT_CONTRACT_INVALID');
    const output = await tool.execute(input, {
      signal,
      idempotencyKey: 'verify_' + createHash('sha256').update(canonicalJson({ resultDigest, recoveryEnvelopeDigest: recoveryEnvelope?.digest ?? null })).digest('hex').slice(0, 40),
      missionId, projectId, planDigest, recoveryEnvelope: recoveryEnvelope ? structuredClone(recoveryEnvelope) : null,
      taskId: task.id,
      capability: structuredClone(task.capability)
    });
    if (!isRecord(output) || !['passed', 'failed', 'not_run'].includes(output.status) ||
        output.resultDigest !== resultDigest) return notRun('MISSION_VERIFIER_OUTPUT_INVALID');
    if (tool.outputSchema) {
      const outputValidation = validateToolArguments(tool.outputSchema, output);
      if (!outputValidation.ok) return notRun('MISSION_VERIFIER_OUTPUT_CONTRACT_INVALID');
    }
    return { ...output, evaluatorDigest: evaluatorDigestFor(binding) };
  };
  verifyTask.bindingFor = bindingFor;
  verifyTask.reconcile = async ({ task, missionId, projectId, planDigest, recoveryEnvelope, idempotencyKey, signal }) => {
    const expected = recoveryEnvelope?.executionBinding?.verifierBinding ?? null;
    const actual = bindingFor(task);
    if (!actual || !expected || canonicalJson(expected) !== canonicalJson(actual)) return null;
    const key = task?.capability?.id + '@' + task?.capability?.version;
    const binding = verifiers.get(key);
    const tool = registry.get(binding.toolName);
    if (!tool || tool.availability !== true || tool.version !== binding.toolVersion ||
        tool.risk !== 'read' || tool.approvalPolicy === 'always' ||
        typeof tool.reconcile !== 'function' ||
        tool.capabilities.length !== binding.toolCapabilities.size ||
        tool.capabilities.some(capability => !binding.toolCapabilities.has(capability))) return null;
    const output = await tool.reconcile({
      task: structuredClone(task), missionId, projectId, planDigest,
      recoveryEnvelope: structuredClone(recoveryEnvelope), idempotencyKey
    }, {
      signal,
      idempotencyKey: 'reconcile_' + createHash('sha256')
        .update(canonicalJson({ recoveryEnvelopeDigest: recoveryEnvelope?.digest ?? null }))
        .digest('hex').slice(0, 40),
      missionId, projectId, planDigest, recoveryEnvelope: structuredClone(recoveryEnvelope),
      taskId: task.id, capability: structuredClone(task.capability)
    });
    if (!isRecord(output) || !['completed', 'not_executed', 'unknown'].includes(output.outcome) ||
        !isRecord(output.evidence)) return null;
    return {
      outcome: output.outcome,
      evidence: structuredClone(output.evidence),
      ...(output.result !== undefined ? { result: structuredClone(output.result) } : {}),
      verifier: actual
    };
  };
  return verifyTask;
}

function commanderApprovalAction({ task, toolName, toolVersion, arguments: args, missionId, projectId, planDigest } = {}) {
  if (!isRecord(task) || typeof task.id !== 'string' || !task.id.trim() ||
      typeof toolName !== 'string' || !toolName.trim() ||
      typeof toolVersion !== 'string' || !toolVersion.trim() ||
      typeof missionId !== 'string' || !missionId.trim() ||
      typeof projectId !== 'string' || !projectId.trim() ||
      typeof planDigest !== 'string' || !/^[a-f0-9]{64}$/.test(planDigest) ||
      !isRecord(task.capability) || !isRecord(args)) fail('COMMANDER_APPROVAL_ACTION_INVALID');
  return {
    kind: 'mission.tool.execute', toolName, toolVersion,
    arguments: structuredClone(args), projectId, missionId, planDigest,
    taskId: task.id, capability: structuredClone(task.capability)
  };
}

function commanderPermitId({ projectId, missionId, ownerId, action }) {
  return 'p_' + createHash('sha256')
    .update(canonicalJson({ projectId, missionId, ownerId, action }))
    .digest('hex').slice(0, 48);
}

/**
 * Shared authorization/permit adapters for Mission task dispatch.
 * The exact same canonical action is used when the permit is created and consumed.
 */
export function createCommanderMissionTaskAdapters({
  coordinator, registry, bindings, authorizeTool, ownerId = null, onApprovalRequest = null
} = {}) {
  if (typeof coordinator?.createOwnerPermit !== 'function' ||
      typeof coordinator?.consumeOwnerPermit !== 'function') fail('COMMANDER_PERMIT_COORDINATOR_REQUIRED');
  if (typeof registry?.get !== 'function') fail('COMMANDER_TOOL_REGISTRY_REQUIRED');
  if (!Array.isArray(bindings) || bindings.length === 0 || bindings.length > 64) fail('COMMANDER_TOOL_BINDINGS_REQUIRED');
  if (typeof authorizeTool !== 'function') fail('COMMANDER_TOOL_AUTHORIZER_REQUIRED');
  if (onApprovalRequest != null && typeof onApprovalRequest !== 'function') fail('COMMANDER_APPROVAL_CALLBACK_INVALID');

  const resolve = task => {
    const binding = bindings.find(item =>
      item?.capabilityId === task?.capability?.id &&
      item?.capabilityVersion === task?.capability?.version
    );
    const tool = binding ? registry.get(binding.toolName) : null;
    if (!tool || tool.availability !== true) return null;
    return tool;
  };

  const authorizeTask = async ({ task, missionId, projectId, planDigest } = {}) => {
    const tool = resolve(task);
    if (!tool) return { allowed: false, approved: false, reason: 'MISSION_TOOL_BINDING_UNAVAILABLE' };
    const args = task.context?.toolArguments ?? {};
    const decision = await authorizeTool({
      tool, arguments: structuredClone(args), task: structuredClone(task),
      missionId, projectId, planDigest
    });
    if (!decision?.allowed) return decision ?? { allowed: false, approved: false, reason: 'TASK_POLICY_DENIED' };
    const requiresOwnerApproval = task.requiresApproval === true ||
      tool.approvalPolicy === 'always' || tool.risk === 'external' ||
      tool.effects?.includes('network.write') || tool.effects?.includes('workspace.delete');
    if (!requiresOwnerApproval) return { allowed: true, approved: true };

    const permitOwnerId = ownerId ?? projectId;
    const action = commanderApprovalAction({
      task, toolName: tool.name, toolVersion: tool.version,
      arguments: args, missionId, projectId, planDigest
    });
    const permitId = commanderPermitId({ projectId, missionId, ownerId: permitOwnerId, action });
    const permit = await coordinator.createOwnerPermit({
      permitId, projectId, missionId, ownerId: permitOwnerId, action
    });
    if (permit?.status === 'approved') return { allowed: true, approved: true, permitId };
    if (!['pending', 'approved'].includes(permit?.status)) {
      return { allowed: false, approved: false, reason: 'OWNER_PERMIT_NOT_PENDING', permitId };
    }
    const approvalRequest = {
      taskId: task.id, permitId, actionDigest: permit.actionDigest,
      toolName: tool.name, expiresAt: permit.expiresAt, status: permit.status
    };
    try { onApprovalRequest?.(approvalRequest); } catch {}
    return { allowed: false, approved: false, reason: 'OWNER_APPROVAL_REQUIRED', permitId };
  };

  const consumeApproval = async ({
    task, toolName, toolVersion, arguments: args, missionId, projectId, planDigest
  } = {}) => {
    const permitOwnerId = ownerId ?? projectId;
    const action = commanderApprovalAction({
      task, toolName, toolVersion, arguments: args, missionId, projectId, planDigest
    });
    const permitId = commanderPermitId({ projectId, missionId, ownerId: permitOwnerId, action });
    await coordinator.consumeOwnerPermit({
      permitId, projectId, missionId, ownerId: permitOwnerId, action,
      actionDigest: createHash('sha256').update(canonicalJson(action)).digest('hex')
    });
  };

  return Object.freeze({ authorizeTask, consumeApproval });
}

/**
 * Execute only the immutable plan already committed to the project Durable Object.
 * This is orchestration glue for the existing runtime, task store and dispatcher;
 * it deliberately does not create another scheduler or infer tool permissions.
 */
export function createCommanderMissionBridge({ coordinator, runtime, registry = null, bindings = [],
  authorizeTask = null, verifyTask, consumeApproval = null, ownerId = 'commander',
  missionRunnerExecutor = null, missionRunnerBindings = [], authorizeRunnerTask = null } = {}) {
  if (typeof coordinator?.getMission !== 'function' ||
      typeof coordinator?.appendMissionEvent !== 'function') fail('COMMANDER_COORDINATOR_REQUIRED');
  if (typeof runtime?.runMissionTaskGraph !== 'function') fail('COMMANDER_RUNTIME_REQUIRED');
  if (!Array.isArray(bindings) || bindings.length > 64) fail('COMMANDER_TOOL_BINDINGS_INVALID');
  if (bindings.length > 0 && typeof registry?.get !== 'function') fail('COMMANDER_TOOL_REGISTRY_REQUIRED');
  if (missionRunnerExecutor !== null && typeof missionRunnerExecutor !== 'function') fail('COMMANDER_RUNNER_EXECUTOR_INVALID');
  if (!Array.isArray(missionRunnerBindings) || missionRunnerBindings.length > 64 ||
      (missionRunnerBindings.length > 0 && (typeof missionRunnerExecutor !== 'function' || typeof authorizeRunnerTask !== 'function'))) {
    fail('COMMANDER_RUNNER_BINDINGS_INVALID');
  }
  if ((bindings.length > 0 && typeof authorizeTask !== 'function') ||
      (bindings.length === 0 && missionRunnerBindings.length === 0) ||
      typeof verifyTask !== 'function') fail('COMMANDER_TASK_ADAPTERS_REQUIRED');
  const runnerBindingMap = new Map();
  for (const binding of missionRunnerBindings) {
    if (!isRecord(binding) ||
        typeof binding.capabilityId !== 'string' || !/^[a-z][a-z0-9._-]{1,63}$/.test(binding.capabilityId) ||
        typeof binding.capabilityVersion !== 'string' || !binding.capabilityVersion.trim() || binding.capabilityVersion.length > 64 ||
        typeof binding.id !== 'string' || !binding.id.trim() || binding.id.length > 120 ||
        typeof binding.version !== 'string' || !binding.version.trim() || binding.version.length > 64 ||
        !Array.isArray(binding.permissions) || binding.permissions.length > 32 ||
        binding.permissions.some(permission => typeof permission !== 'string' || !/^[a-z][a-z0-9._:-]{1,95}$/.test(permission)) ||
        new Set(binding.permissions).size !== binding.permissions.length ||
        (binding.maxRisk ?? 'read') !== 'read' ||
        binding.requireApproval !== false) fail('COMMANDER_RUNNER_BINDING_INVALID');
    const key = binding.capabilityId + '@' + binding.capabilityVersion;
    if (runnerBindingMap.has(key) || bindings.some(item => item?.capabilityId + '@' + item?.capabilityVersion === key)) {
      fail('COMMANDER_EXECUTOR_BINDING_DUPLICATE');
    }
    runnerBindingMap.set(key, Object.freeze({
      id: binding.id, version: binding.version,
      capabilityId: binding.capabilityId, capabilityVersion: binding.capabilityVersion,
      permissions: new Set(binding.permissions), maxRisk: binding.maxRisk ?? 'read',
      requireApproval: binding.requireApproval
    }));
  }
  const authorizeCommittedTask = async input => {
    const key = input?.task?.capability?.id + '@' + input?.task?.capability?.version;
    const runnerBinding = runnerBindingMap.get(key);
    if (!runnerBinding) {
      if (typeof authorizeTask !== 'function') return { allowed: false, reason: 'MISSION_TOOL_AUTHORIZER_UNAVAILABLE' };
      return authorizeTask(input);
    }
    if (input.task?.requiresApproval === true || input.task?.risk !== 'read') {
      return { allowed: false, reason: 'COMMANDER_RUNNER_APPROVAL_ADAPTER_UNAVAILABLE' };
    }
    const decision = await authorizeRunnerTask({
      ...input,
      runnerBinding: {
        id: runnerBinding.id, version: runnerBinding.version,
        capabilityId: runnerBinding.capabilityId, capabilityVersion: runnerBinding.capabilityVersion,
        permissions: [...runnerBinding.permissions], maxRisk: runnerBinding.maxRisk,
        requireApproval: runnerBinding.requireApproval
      }
    });
    if (decision?.reason === 'OWNER_APPROVAL_REQUIRED' || decision?.approved === false) {
      return { allowed: false, reason: 'COMMANDER_RUNNER_APPROVAL_ADAPTER_UNAVAILABLE' };
    }
    return decision;
  };

  const append = ({ projectId, missionId, type, payload, idempotencyKey, causationId }) =>
    coordinator.appendMissionEvent({
      projectId, missionId, type,
      actor: { kind: 'operator', id: ownerId },
      correlationId: missionId,
      causationId: causationId ?? missionId,
      idempotencyKey,
      payload
    });

  return Object.freeze({
    async executeCommitted({ projectId, missionId, signal = null, onEvent = null,
      maxRunMs, taskTimeoutMs } = {}) {
      if (typeof projectId !== 'string' || !projectId.trim() ||
          typeof missionId !== 'string' || !missionId.trim()) fail('COMMANDER_MISSION_IDENTITY_REQUIRED');
      let mission = await coordinator.getMission({ projectId, missionId });
      if (!isRecord(mission) || mission.projectId !== projectId || mission.missionId !== missionId) {
        fail('COMMANDER_MISSION_NOT_FOUND');
      }
      const compiledPlan = mission.compiledPlan;
      if (!verifyCompiledMissionPlan(compiledPlan, { projectId, missionId }) ||
          mission.planDigest !== compiledPlan.planDigest) fail('COMMANDER_COMMITTED_PLAN_INVALID');

      const botAssignments = compiledPlan.tasks.filter(task => task.worker).map(task => task.worker);
      if (botAssignments.length) {
        if (!/^[a-f0-9]{64}$/.test(mission.botProfileDigest ?? '')) {
          return { status: 'blocked', reason: 'COMMANDER_BOT_PROFILE_DIGEST_MISSING', missionId, projectId, planDigest: compiledPlan.planDigest };
        }
        if (!/^[a-f0-9]{64}$/.test(mission.capabilityProfileDigest ?? '')) {
          return { status: 'blocked', reason: 'COMMANDER_CAPABILITY_PROFILE_DIGEST_MISSING', missionId, projectId, planDigest: compiledPlan.planDigest };
        }
        if (!/^[a-f0-9]{64}$/.test(mission.missionExecutionBindingDigest ?? '')) {
          return { status: 'blocked', reason: 'COMMANDER_EXECUTION_BINDING_DIGEST_MISSING', missionId, projectId, planDigest: compiledPlan.planDigest };
        }
        let currentProfileDigests = null;
        try {
          currentProfileDigests = await coordinator.getMissionExecutionProfileDigests?.({
            workerAssignments: botAssignments,
            compiledPlan
          }) ?? null;
        } catch {}
        if (!/^[a-f0-9]{64}$/.test(currentProfileDigests?.botProfileDigest ?? '') ||
            !/^[a-f0-9]{64}$/.test(currentProfileDigests?.capabilityProfileDigest ?? '') ||
            !/^[a-f0-9]{64}$/.test(currentProfileDigests?.missionExecutionBindingDigest ?? '')) {
          return { status: 'blocked', reason: 'COMMANDER_PROFILE_DIGEST_CHECK_UNAVAILABLE', missionId, projectId, planDigest: compiledPlan.planDigest };
        }
        if (currentProfileDigests.capabilityProfileDigest !== mission.capabilityProfileDigest) {
          return { status: 'blocked', reason: 'COMMANDER_CAPABILITY_PROFILE_CONFIG_CHANGED', missionId, projectId, planDigest: compiledPlan.planDigest };
        }
        if (currentProfileDigests.botProfileDigest !== mission.botProfileDigest) {
          return { status: 'blocked', reason: 'COMMANDER_BOT_PROFILE_CONFIG_CHANGED', missionId, projectId, planDigest: compiledPlan.planDigest };
        }
        if (currentProfileDigests.missionExecutionBindingDigest !== mission.missionExecutionBindingDigest) {
          return { status: 'blocked', reason: 'COMMANDER_EXECUTION_BINDINGS_CHANGED', missionId, projectId, planDigest: compiledPlan.planDigest };
        }
      }

      // Runner bindings are a separate execution plane from ToolRegistry bindings.
      // If they were configured at commit time, they must still match before any task dispatch.
      if (missionRunnerBindings.length > 0 || mission.missionRunnerBindingDigest != null) {
        if (!/^[a-f0-9]{64}$/.test(mission.missionRunnerBindingDigest)) {
          return { status: 'blocked', reason: 'COMMANDER_RUNNER_BINDING_DIGEST_MISSING', missionId, projectId, planDigest: compiledPlan.planDigest };
        }
        let currentRunnerProfile = null;
        try {
          currentRunnerProfile = await coordinator.getMissionExecutionProfileDigests?.({ compiledPlan });
        } catch {}
        const currentRunnerDigest = currentRunnerProfile?.missionRunnerBindingDigest ?? null;
        if (!isRecord(currentRunnerProfile) ||
            (currentRunnerDigest !== null && !/^[a-f0-9]{64}$/.test(currentRunnerDigest))) {
          return { status: 'blocked', reason: 'COMMANDER_RUNNER_BINDING_DIGEST_CHECK_UNAVAILABLE', missionId, projectId, planDigest: compiledPlan.planDigest };
        }
        if (currentRunnerDigest !== (mission.missionRunnerBindingDigest ?? null)) {
          return { status: 'blocked', reason: 'COMMANDER_RUNNER_BINDINGS_CHANGED', missionId, projectId, planDigest: compiledPlan.planDigest };
        }
      }

      // Approval is a Mission state transition, not merely a transient chat card.
      // Re-entry reads the exact permit recorded for this immutable plan before
      // allowing the same task graph to continue.
      if (mission.state === 'waiting_for_approval') {
        if (typeof coordinator.getOwnerPermit !== 'function') {
          return { status: 'blocked', reason: 'COMMANDER_APPROVAL_RECOVERY_UNAVAILABLE', missionId, projectId, planDigest: compiledPlan.planDigest };
        }
        // The current Mission projection is authoritative and survives long event
        // histories. Fall back to the event log only for missions created before
        // pendingApproval became a projected field.
        let approval = mission.pendingApproval ?? null;
        if (!approval && typeof coordinator.listMissionEvents === 'function') {
          const events = await coordinator.listMissionEvents({ projectId, missionId, limit: 1000 });
          const approvalEvent = [...events].reverse().find(event =>
            event?.type === 'mission.approval_required' &&
            event.payload?.planDigest === compiledPlan.planDigest &&
            typeof event.payload?.permitId === 'string'
          );
          approval = approvalEvent?.payload ?? null;
        }
        if (!approval || approval.planDigest !== compiledPlan.planDigest ||
            typeof approval.permitId !== 'string' || typeof approval.actionDigest !== 'string' ||
            typeof approval.taskId !== 'string') {
          return { status: 'blocked', reason: 'COMMANDER_APPROVAL_EVENT_MISSING', missionId, projectId, planDigest: compiledPlan.planDigest };
        }
        let permit = await coordinator.getOwnerPermit({
          permitId: approval.permitId, projectId, ownerId: projectId
        });
        if (!permit || permit.missionId !== missionId || permit.actionDigest !== approval.actionDigest) {
          return { status: 'blocked', reason: 'COMMANDER_APPROVAL_BINDING_MISMATCH', missionId, projectId, planDigest: compiledPlan.planDigest };
        }
        if (permit.status === 'expired') {
          const task = compiledPlan.tasks.find(item => item.id === approval.taskId);
          if (!task) return { status: 'blocked', reason: 'COMMANDER_APPROVAL_TASK_MISSING', missionId, projectId, planDigest: compiledPlan.planDigest };
          const renewed = await authorizeTask({
            task: clone(task), missionId, projectId, planDigest: compiledPlan.planDigest
          });
          if (renewed?.reason !== 'OWNER_APPROVAL_REQUIRED') {
            return { status: 'blocked', reason: 'COMMANDER_APPROVAL_RENEWAL_FAILED', missionId, projectId, planDigest: compiledPlan.planDigest };
          }
          permit = await coordinator.getOwnerPermit({
            permitId: approval.permitId, projectId, ownerId: projectId
          });
        }
        if (permit?.status === 'pending') {
          try {
            onEvent?.({
              type: 'mission.approval_required', missionId, taskId: approval.taskId,
              permitId: approval.permitId, actionDigest: approval.actionDigest,
              toolName: approval.toolName ?? null, expiresAt: permit.expiresAt, status: 'pending'
            });
          } catch {}
          return {
            status: 'awaiting_approval', taskId: approval.taskId,
            permitId: approval.permitId, actionDigest: approval.actionDigest,
            expiresAt: permit.expiresAt, reason: 'OWNER_APPROVAL_REQUIRED',
            missionId, projectId, planDigest: compiledPlan.planDigest
          };
        }
        if (permit?.status !== 'approved') {
          const reason = permit?.status === 'denied' ? 'OWNER_APPROVAL_DENIED'
            : permit?.status === 'expired' ? 'OWNER_PERMIT_EXPIRED' : 'OWNER_PERMIT_NOT_APPROVED';
          await append({
            projectId, missionId, type: 'mission.approval_denied',
            payload: { permitId: approval.permitId, reason },
            idempotencyKey: 'mission-approval-denied:' + compiledPlan.planDigest + ':' + approval.permitId
          });
          return { status: 'blocked', reason, missionId, projectId, planDigest: compiledPlan.planDigest };
        }
        await append({
          projectId, missionId, type: 'mission.approval_granted',
          payload: { permitId: approval.permitId },
          idempotencyKey: 'mission-approval-granted:' + compiledPlan.planDigest + ':' + approval.permitId
        });
        mission = await coordinator.getMission({ projectId, missionId });
      }

      if (!['planned', 'executing'].includes(mission.state)) {
        return { status: 'blocked', reason: 'COMMANDER_MISSION_STATE_NOT_EXECUTABLE', missionState: mission.state };
      }

      if (mission.state === 'planned') {
        await append({
          projectId, missionId, type: 'mission.execution_started',
          payload: { planDigest: compiledPlan.planDigest },
          idempotencyKey: 'mission-execution-started:' + compiledPlan.planDigest
        });
      }

      const approvalDecisions = new Map();
      const authorizeAndCaptureApproval = async input => {
        const decision = await authorizeCommittedTask(input);
        if (decision?.reason === 'OWNER_APPROVAL_REQUIRED' && typeof decision.permitId === 'string') {
          approvalDecisions.set(input.task.id, decision);
        }
        return decision;
      };
      const taskActivityTypes = new Map([
        ['mission.task_started', 'task_started'],
        ['mission.task_deferred', 'task_deferred'],
        ['mission.task_completed', 'task_completed'],
        ['mission.task_unknown', 'task_unknown'],
        ['mission.task_blocked', 'task_blocked'],
        ['mission.task_approval_required', 'task_approval_required'],
        ['mission.task_authorization_blocked', 'task_authorization_blocked'],
        ['mission.task_claim_unavailable', 'task_claim_unavailable'],
        ['mission.task_handoff', 'task_handoff'],
        ['mission.task_reconciled', 'task_reconciled'],
        ['mission.task_reconciliation_unresolved', 'task_reconciliation_unresolved']
      ]);
      const forwardTaskEvent = async event => {
        const activity = taskActivityTypes.get(event?.type);
        if (activity) {
          const payload = {
            taskId: event.taskId,
            activity,
            planDigest: compiledPlan.planDigest,
            ...(event.claimId ? { claimId: event.claimId } : {}),
            ...(event.runnerJobId ? { runnerJobId: event.runnerJobId } : {}),
            ...(event.resultDigest ? { resultDigest: event.resultDigest } : {}),
            ...(event.recoveryEnvelopeDigest ? { recoveryEnvelopeDigest: event.recoveryEnvelopeDigest } : {}),
            ...(event.idempotencyKey ? { idempotencyKey: event.idempotencyKey } : {}),
            ...(event.verification ? { verificationStatus: event.verification } : {}),
            ...(event.reconciliationOutcome ? { reconciliationOutcome: event.reconciliationOutcome } : {}),
            ...(event.reconciliationEvidenceDigest ? { reconciliationEvidenceDigest: event.reconciliationEvidenceDigest } : {}),
            ...(event.verifier?.id ? { reconciliationVerifierId: event.verifier.id, reconciliationVerifierVersion: event.verifier.version } : {}),
            ...(event.reason ? { reason: String(event.reason).slice(0, 240) } : {}),
            ...(event.worker?.id ? { workerProfileId: event.worker.id, workerProfileVersion: event.worker.version } : {}),
            ...(event.capability?.id ? { capabilityId: event.capability.id, capabilityVersion: event.capability.version } : {}),
            ...(Array.isArray(event.handoffs) ? { handoffs: event.handoffs.map(item => ({
              taskId: item.taskId,
              ...(item.worker?.id ? { workerProfileId: item.worker.id, workerProfileVersion: item.worker.version } : {}),
              ...(item.capability?.id ? { capabilityId: item.capability.id, capabilityVersion: item.capability.version } : {}),
              resultDigest: item.resultDigest,
              verificationDigest: item.verificationDigest,
              verificationStatus: item.verificationStatus,
              sourceEvidenceDigest: item.sourceEvidenceDigest,
              ...(item.sourceReceiptHash ? { sourceReceiptHash: item.sourceReceiptHash } : {})
            })) } : {})
          };
          const claimKey = payload.claimId ?? 'unclaimed';
          const detailKey = payload.handoffs ? createHash('sha256').update(canonicalJson(payload.handoffs)).digest('hex') : payload.reconciliationEvidenceDigest ?? payload.recoveryEnvelopeDigest ?? payload.idempotencyKey ?? payload.reason ?? payload.runnerJobId ?? payload.resultDigest ?? 'state';
          await append({
            projectId, missionId, type: 'mission.task_activity', payload,
            idempotencyKey: 'mission-task:' + createHash('sha256')
              .update(canonicalJson({
                planDigest: compiledPlan.planDigest,
                taskId: event.taskId,
                claimId: claimKey,
                activity,
                detail: detailKey
              })).digest('hex')
          });
        }
        try { await onEvent?.(event); } catch {}
      };
      const result = await runtime.runMissionTaskGraph({
        compiledPlan,
        projectId,
        missionId,
        planDigest: compiledPlan.planDigest,
        toolRegistry: registry,
        missionToolBindings: bindings,
        missionRunnerExecutor,
        missionRunnerBindings,
        authorizeTask: authorizeAndCaptureApproval,
        verifyTask,
        consumeApproval,
        ownerId,
        signal,
        onEvent: forwardTaskEvent,
        ...(Number.isSafeInteger(maxRunMs) ? { maxRunMs } : {}),
        ...(Number.isSafeInteger(taskTimeoutMs) ? { taskTimeoutMs } : {})
      });

      let requirementEvidenceRecorded = 0;
      if (result?.status === 'completed' && mission.requirementContract != null) {
        const blockedForEvidence = reason => ({
          ...result, status: 'blocked', reason, missionId, projectId,
          planDigest: compiledPlan.planDigest, requirementEvidenceRecorded
        });
        const contract = mission.requirementContract;
        if (!Array.isArray(contract.objectives) || contract.objectives.length < 1 ||
            contract.objectives.length > 24 ||
            !/^[a-f0-9]{64}$/.test(contract.sourceDigest ?? '') ||
            !/^[a-f0-9]{64}$/.test(contract.digest ?? '') ||
            !['nyaninja/game-requirement-contract/v1', 'nyaninja/requirement-contract/v1'].includes(contract.schema) ||
            typeof contract.intent !== 'string' ||
            createHash('sha256').update(contract.intent).digest('hex') !== contract.sourceDigest ||
            createHash('sha256').update(JSON.stringify({
              schema: contract.schema, intent: contract.intent,
              objectives: contract.objectives, sourceDigest: contract.sourceDigest
            })).digest('hex') !== contract.digest) {
          return blockedForEvidence('MISSION_REQUIREMENT_CONTRACT_INVALID');
        }
        if (!runtime.journal || typeof runtime.journal.append !== 'function' ||
            !Array.isArray(runtime.journal.entries) ||
            typeof runtime.runId !== 'string' || !runtime.runId.trim()) {
          return blockedForEvidence('MISSION_REQUIREMENT_EVIDENCE_CONTEXT_UNAVAILABLE');
        }
        const objectiveIds = contract.objectives.map(objective => objective?.id);
        if (objectiveIds.some(id => typeof id !== 'string' || !id.trim()) ||
            new Set(objectiveIds).size !== objectiveIds.length) {
          return blockedForEvidence('MISSION_REQUIREMENT_CONTRACT_INVALID');
        }
        const mappedIds = new Set(compiledPlan.tasks.flatMap(task =>
          Array.isArray(task.requirementIds) ? task.requirementIds : []));
        if (objectiveIds.some(id => !mappedIds.has(id)) ||
            [...mappedIds].some(id => !objectiveIds.includes(id))) {
          return blockedForEvidence('MISSION_REQUIREMENT_MAPPING_INCOMPLETE');
        }
        try {
          const ledger = createEvidenceLedger({ journal: runtime.journal });
          for (const task of compiledPlan.tasks) {
            const requirementIds = task.requirementIds ?? [];
            if (requirementIds.length === 0) continue;
            const state = result.taskStates?.[task.id];
            const artifactDigest = state?.result?.artifactDigest;
            const evaluatorDigest = state?.verification?.evaluatorDigest;
            if (state?.status !== 'completed' || state.verification?.status !== 'passed' ||
                !/^[a-f0-9]{64}$/.test(state.resultDigest ?? '') ||
                !/^[a-f0-9]{64}$/.test(artifactDigest ?? '') ||
                !/^[a-f0-9]{64}$/.test(evaluatorDigest ?? '')) {
              return blockedForEvidence('MISSION_REQUIREMENT_TASK_EVIDENCE_INCOMPLETE');
            }
            for (const requirementId of requirementIds) {
              const evidenceId = 'ev_' + createHash('sha256').update(canonicalJson({
                projectId, missionId, planDigest: compiledPlan.planDigest, taskId: task.id,
                requirementId, sourceDigest: contract.sourceDigest, resultDigest: state.resultDigest,
                artifactDigest, evaluatorDigest
              })).digest('hex').slice(0, 48);
              let entry = runtime.journal.entries.find(candidate =>
                candidate?.kind === 'evidence' &&
                candidate.input?.evidence?.evidenceId === evidenceId);
              if (!entry) {
                await ledger.append({
                  evidenceId, runId: runtime.runId, projectId, missionId,
                  kind: 'test', status: 'passed',
                  subjectType: 'requirement', subjectId: requirementId,
                  sourceDigest: contract.sourceDigest, artifactDigest, evaluatorDigest,
                  references: [
                    { kind: 'mission_plan', id: compiledPlan.planDigest, digest: compiledPlan.planDigest },
                    { kind: 'mission_task', id: task.id, digest: state.resultDigest }
                  ]
                });
                requirementEvidenceRecorded += 1;
                entry = runtime.journal.entries.find(candidate =>
                  candidate?.kind === 'evidence' &&
                  candidate.input?.evidence?.evidenceId === evidenceId);
              }
              const evidence = entry?.input?.evidence;
              const refs = evidence?.references ?? [];
              if (!evidence || evidence.status !== 'passed' ||
                  evidence.runId !== runtime.runId || evidence.projectId !== projectId ||
                  evidence.missionId !== missionId ||
                  evidence.subject?.type !== 'requirement' || evidence.subject?.id !== requirementId ||
                  evidence.digests?.source !== contract.sourceDigest ||
                  evidence.digests?.artifact !== artifactDigest ||
                  evidence.digests?.evaluator !== evaluatorDigest ||
                  !refs.some(ref => ref.kind === 'mission_plan' && ref.id === compiledPlan.planDigest && ref.digest === compiledPlan.planDigest) ||
                  !refs.some(ref => ref.kind === 'mission_task' && ref.id === task.id && ref.digest === state.resultDigest)) {
                return blockedForEvidence('MISSION_REQUIREMENT_EVIDENCE_BINDING_INVALID');
              }
            }
          }
        } catch {
          return blockedForEvidence('MISSION_REQUIREMENT_EVIDENCE_PERSISTENCE_FAILED');
        }
      }

      if (result?.status === 'awaiting_approval') {
        const decision = approvalDecisions.get(result.taskId);
        if (decision) {
          if (typeof coordinator.getOwnerPermit !== 'function') {
            return { ...result, status: 'blocked', reason: 'COMMANDER_APPROVAL_STORE_UNAVAILABLE', missionId, projectId, planDigest: compiledPlan.planDigest };
          }
          const permit = await coordinator.getOwnerPermit({
            permitId: decision.permitId, projectId, ownerId: projectId
          });
          if (!permit || permit.missionId !== missionId || permit.status !== 'pending') {
            return { ...result, status: 'blocked', reason: 'COMMANDER_APPROVAL_PERMIT_NOT_PENDING', missionId, projectId, planDigest: compiledPlan.planDigest };
          }
          await append({
            projectId, missionId, type: 'mission.approval_required',
            payload: {
              reason: 'OWNER_APPROVAL_REQUIRED',
              taskId: result.taskId,
              permitId: permit.permitId,
              actionDigest: permit.actionDigest,
              toolName: permit.action?.toolName ?? null,
              expiresAt: permit.expiresAt,
              planDigest: compiledPlan.planDigest
            },
            idempotencyKey: 'mission-approval-required:' + compiledPlan.planDigest + ':' + permit.permitId
          });
        }
      }

      if (result?.status === 'completed') {
        const current = await coordinator.getMission({ projectId, missionId });
        if (current?.state === 'executing') {
          await append({
            projectId, missionId, type: 'mission.verification_started',
            payload: { planDigest: compiledPlan.planDigest },
            idempotencyKey: 'mission-verification-started:' + compiledPlan.planDigest
          });
        }
        const verifying = await coordinator.getMission({ projectId, missionId });
        if (verifying?.state === 'verifying') {
          await append({
            projectId, missionId, type: 'mission.completed',
            payload: { planDigest: compiledPlan.planDigest },
            idempotencyKey: 'mission-completed:' + compiledPlan.planDigest
          });
        }
      }
      return { ...result, missionId, projectId, planDigest: compiledPlan.planDigest,
        ...(requirementEvidenceRecorded ? { requirementEvidenceRecorded } : {}) };
    }
  });
}
