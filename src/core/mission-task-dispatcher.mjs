import { validateToolArguments } from './tool-registry.mjs';
import { runMissionTaskGraph } from './mission-task-scheduler.mjs';

const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const RISK = Object.freeze({ read: 0, write: 1, external: 2 });
const fail = code => { throw new Error(code); };

function validateBindings(bindings) {
  if (!Array.isArray(bindings) || bindings.length === 0 || bindings.length > 64) {
    fail('MISSION_TOOL_BINDINGS_INVALID');
  }
  const resolved = new Map();
  for (const binding of bindings) {
    if (!isRecord(binding) ||
        typeof binding.capabilityId !== 'string' || !/^[a-z][a-z0-9._-]{1,63}$/.test(binding.capabilityId) ||
        typeof binding.capabilityVersion !== 'string' || !binding.capabilityVersion.trim() || binding.capabilityVersion.length > 64 ||
        typeof binding.toolName !== 'string' || !/^[a-z][a-z0-9_]{1,63}$/.test(binding.toolName) ||
        typeof binding.toolVersion !== 'string' || !binding.toolVersion.trim() || binding.toolVersion.length > 64 ||
        !Array.isArray(binding.permissions) || binding.permissions.length > 32 ||
        binding.permissions.some(permission => typeof permission !== 'string' || !/^[a-z][a-z0-9._:-]{1,95}$/.test(permission)) ||
        new Set(binding.permissions).size !== binding.permissions.length ||
        !Array.isArray(binding.toolCapabilities) || binding.toolCapabilities.length < 1 || binding.toolCapabilities.length > 24 ||
        binding.toolCapabilities.some(capability => typeof capability !== 'string' || !/^[a-z][a-z0-9._:-]{1,95}$/.test(capability)) ||
        new Set(binding.toolCapabilities).size !== binding.toolCapabilities.length) {
      fail('MISSION_TOOL_BINDING_INVALID');
    }
    const key = binding.capabilityId + '@' + binding.capabilityVersion;
    if (resolved.has(key)) fail('MISSION_TOOL_BINDING_DUPLICATE');
    resolved.set(key, Object.freeze({
      capabilityId: binding.capabilityId,
      capabilityVersion: binding.capabilityVersion,
      toolName: binding.toolName,
      toolVersion: binding.toolVersion,
      permissions: new Set(binding.permissions),
      toolCapabilities: new Set(binding.toolCapabilities)
    }));
  }
  return resolved;
}

/**
 * Trusted bridge from compiled mission capabilities to the existing ToolRegistry.
 * Bindings are operator-owned configuration; model-authored task context can only
 * supply schema-validated arguments, never a tool name or executable capability.
 */
export function createMissionTaskDispatcher({
  registry, bindings, authorizeTask, verifyTask, consumeApproval = null, now, ownerId = 'commander'
} = {}) {
  if (typeof registry?.get !== 'function') fail('MISSION_TOOL_REGISTRY_REQUIRED');
  if (typeof authorizeTask !== 'function' || typeof verifyTask !== 'function') {
    fail('MISSION_TASK_ADAPTERS_REQUIRED');
  }
  const bindingMap = validateBindings(bindings);

  const resolveTool = task => {
    const capability = task?.capability;
    const binding = bindingMap.get(capability?.id + '@' + capability?.version);
    if (!binding) fail('MISSION_CAPABILITY_NOT_BOUND');
    const tool = registry.get(binding.toolName);
    if (!tool || tool.availability !== true) fail('MISSION_BOUND_TOOL_UNAVAILABLE');
    if (tool.version !== binding.toolVersion) fail('MISSION_BOUND_TOOL_VERSION_MISMATCH');
    if (RISK[tool.risk] === undefined || RISK[task.risk] === undefined || RISK[tool.risk] > RISK[task.risk]) {
      fail('MISSION_BOUND_TOOL_RISK_EXCEEDS_TASK');
    }
    if (task.permissions.some(permission => !binding.permissions.has(permission))) {
      fail('MISSION_TOOL_PERMISSION_BINDING_MISMATCH');
    }
    if (tool.capabilities.length !== binding.toolCapabilities.size ||
        tool.capabilities.some(capability => !binding.toolCapabilities.has(capability))) {
      fail('MISSION_TOOL_CAPABILITY_BINDING_MISMATCH');
    }
    return { binding, tool };
  };

  const executeTask = async input => {
    const { task, signal, idempotencyKey } = input;
    const { tool } = resolveTool(task);
    const args = task.context?.toolArguments;
    if (!isRecord(args)) fail('MISSION_TOOL_ARGUMENTS_REQUIRED');
    const validation = validateToolArguments(tool.inputSchema, args);
    if (!validation.ok) fail('MISSION_TOOL_ARGUMENTS_INVALID:' + validation.code + ':' + validation.path);
    if (task.requiresApproval === true || tool.approvalPolicy === 'always' ||
        tool.risk === 'external' || tool.effects.includes('network.write') ||
        tool.effects.includes('workspace.delete')) {
      if (typeof consumeApproval !== 'function') fail('OWNER_APPROVAL_CONSUMER_UNAVAILABLE');
      await consumeApproval({
        task: structuredClone(task), toolName: tool.name, toolVersion: tool.version,
        arguments: structuredClone(args), missionId: input.missionId,
        projectId: input.projectId, planDigest: input.planDigest
      });
    }
    const output = await tool.execute(structuredClone(args), {
      signal,
      idempotencyKey,
      missionId: input.missionId,
      projectId: input.projectId,
      planDigest: input.planDigest,
      taskId: input.taskId,
      claimId: input.claimId,
      capability: structuredClone(task.capability)
    });
    if (!isRecord(output)) fail('MISSION_TOOL_OUTPUT_INVALID');
    if (tool.outputSchema) {
      const outputValidation = validateToolArguments(tool.outputSchema, output);
      if (!outputValidation.ok) fail('MISSION_TOOL_OUTPUT_SCHEMA_INVALID:' + outputValidation.code + ':' + outputValidation.path);
    }
    return output;
  };

  const authorize = async input => {
    let tool;
    try { ({ tool } = resolveTool(input.task)); }
    catch (error) {
      return { allowed: false, reason: /^[A-Z0-9_:-]{1,120}$/.test(String(error?.message ?? ''))
        ? String(error.message) : 'MISSION_TOOL_BINDING_UNAVAILABLE' };
    }
    const args = input.task.context?.toolArguments;
    if (!isRecord(args)) return { allowed: false, reason: 'MISSION_TOOL_ARGUMENTS_REQUIRED' };
    const validation = validateToolArguments(tool.inputSchema, args);
    if (!validation.ok) return { allowed: false, reason: 'MISSION_TOOL_ARGUMENTS_INVALID' };
    const decision = await authorizeTask(input);
    if (!decision?.allowed) return decision ?? { allowed: false, reason: 'TASK_POLICY_DENIED' };
    if ((tool.approvalPolicy === 'always' || input.task.requiresApproval) && decision.approved !== true) {
      return { ...decision, allowed: false, reason: 'OWNER_APPROVAL_REQUIRED' };
    }
    return decision;
  };

  return Object.freeze({
    run(input = {}) {
      return runMissionTaskGraph({
        ...input,
        store: input.store,
        executeTask,
        verifyTask,
        authorizeTask: authorize,
        ...(now ? { now } : {}),
        ownerId: input.ownerId ?? ownerId
      });
    }
  });
}
