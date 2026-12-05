import { verifyCompiledMissionPlan } from './mission-task-graph.mjs';
import { validateToolArguments } from './tool-registry.mjs';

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

  return async ({ task, result, resultDigest, missionId, projectId, planDigest, signal }) => {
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
      idempotencyKey: 'verify_' + resultDigest.slice(0, 40),
      missionId, projectId, planDigest,
      taskId: task.id,
      capability: structuredClone(task.capability)
    });
    if (!isRecord(output) || !['passed', 'failed', 'not_run'].includes(output.status) ||
        output.resultDigest !== resultDigest) return notRun('MISSION_VERIFIER_OUTPUT_INVALID');
    if (tool.outputSchema) {
      const outputValidation = validateToolArguments(tool.outputSchema, output);
      if (!outputValidation.ok) return notRun('MISSION_VERIFIER_OUTPUT_CONTRACT_INVALID');
    }
    return output;
  };
}

/**
 * Execute only the immutable plan already committed to the project Durable Object.
 * This is orchestration glue for the existing runtime, task store and dispatcher;
 * it deliberately does not create another scheduler or infer tool permissions.
 */
export function createCommanderMissionBridge({ coordinator, runtime, registry, bindings,
  authorizeTask, verifyTask, consumeApproval = null, ownerId = 'commander' } = {}) {
  if (typeof coordinator?.getMission !== 'function' ||
      typeof coordinator?.appendMissionEvent !== 'function') fail('COMMANDER_COORDINATOR_REQUIRED');
  if (typeof runtime?.runMissionTaskGraph !== 'function') fail('COMMANDER_RUNTIME_REQUIRED');
  if (typeof registry?.get !== 'function') fail('COMMANDER_TOOL_REGISTRY_REQUIRED');
  if (!Array.isArray(bindings) || bindings.length === 0) fail('COMMANDER_TOOL_BINDINGS_REQUIRED');
  if (typeof authorizeTask !== 'function' || typeof verifyTask !== 'function') fail('COMMANDER_TASK_ADAPTERS_REQUIRED');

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
      const mission = await coordinator.getMission({ projectId, missionId });
      if (!isRecord(mission) || mission.projectId !== projectId || mission.missionId !== missionId) {
        fail('COMMANDER_MISSION_NOT_FOUND');
      }
      const compiledPlan = mission.compiledPlan;
      if (!verifyCompiledMissionPlan(compiledPlan, { projectId, missionId }) ||
          mission.planDigest !== compiledPlan.planDigest) fail('COMMANDER_COMMITTED_PLAN_INVALID');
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

      const result = await runtime.runMissionTaskGraph({
        compiledPlan,
        projectId,
        missionId,
        planDigest: compiledPlan.planDigest,
        toolRegistry: registry,
        missionToolBindings: bindings,
        authorizeTask,
        verifyTask,
        consumeApproval,
        ownerId,
        signal,
        onEvent,
        ...(Number.isSafeInteger(maxRunMs) ? { maxRunMs } : {}),
        ...(Number.isSafeInteger(taskTimeoutMs) ? { taskTimeoutMs } : {})
      });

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
      return { ...result, missionId, projectId, planDigest: compiledPlan.planDigest };
    }
  });
}
