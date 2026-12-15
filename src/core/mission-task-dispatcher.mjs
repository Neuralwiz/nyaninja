import { createHash } from 'node:crypto';
import { canonicalJson } from './journal.mjs';
import { validateToolArguments } from './tool-registry.mjs';
import { runMissionTaskGraph } from './mission-task-scheduler.mjs';
import { normalizeBotProfiles, resolveBotProfile } from './bot-profiles.mjs';

const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const RISK = Object.freeze({ read: 0, write: 1, external: 2 });
const fail = code => { throw new Error(code); };
const digest = value => createHash('sha256').update(canonicalJson(value)).digest('hex');

function pointerSegments(pointer) {
  if (typeof pointer !== 'string' || !pointer.startsWith('/') || /~(?![01])/.test(pointer)) {
    fail('MISSION_TASK_INPUT_POINTER_INVALID');
  }
  const segments = pointer.slice(1).split('/').map(part => part.replace(/~1/g, '/').replace(/~0/g, '~'));
  if (segments.some(part => !part || ['__proto__', 'prototype', 'constructor'].includes(part))) {
    fail('MISSION_TASK_INPUT_POINTER_INVALID');
  }
  return segments;
}

function ownChild(value, segment) {
  if (Array.isArray(value)) {
    if (!/^(0|[1-9][0-9]*)$/.test(segment)) return undefined;
    const index = Number(segment);
    return index < value.length ? value[index] : undefined;
  }
  return isRecord(value) && Object.hasOwn(value, segment) ? value[segment] : undefined;
}

function readPointer(value, pointer) {
  let current = value;
  for (const segment of pointerSegments(pointer)) {
    current = ownChild(current, segment);
    if (current === undefined) fail('MISSION_TASK_INPUT_BINDING_SOURCE_MISSING');
  }
  return structuredClone(current);
}

function writePointer(value, pointer, replacement) {
  const segments = pointerSegments(pointer);
  let parent = value;
  for (const segment of segments.slice(0, -1)) {
    parent = ownChild(parent, segment);
    if (parent === undefined) fail('MISSION_TASK_INPUT_BINDING_TARGET_MISSING');
  }
  const leaf = segments.at(-1);
  if (Array.isArray(parent)) {
    if (!/^(0|[1-9][0-9]*)$/.test(leaf) || Number(leaf) >= parent.length) fail('MISSION_TASK_INPUT_BINDING_TARGET_MISSING');
    parent[Number(leaf)] = replacement;
  } else {
    if (!isRecord(parent) || !Object.hasOwn(parent, leaf)) fail('MISSION_TASK_INPUT_BINDING_TARGET_MISSING');
    parent[leaf] = replacement;
  }
}

function resolveTaskArguments(task, dependencyResults) {
  if (!isRecord(task?.context?.toolArguments)) fail('MISSION_TOOL_ARGUMENTS_REQUIRED');
  const args = structuredClone(task.context.toolArguments);
  for (const binding of task.context.inputBindings ?? []) {
    if (!task.dependsOn.includes(binding.fromTaskId)) fail('MISSION_TASK_INPUT_BINDING_NOT_A_DEPENDENCY');
    const dependency = dependencyResults?.[binding.fromTaskId];
    if (!isRecord(dependency) || !isRecord(dependency.result) ||
        typeof dependency.resultDigest !== 'string' || digest(dependency.result) !== dependency.resultDigest) {
      fail('MISSION_TASK_INPUT_DEPENDENCY_RESULT_INVALID');
    }
    writePointer(args, binding.toPath, readPointer(dependency.result, binding.fromPath));
  }
  return args;
}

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
    const fallbacks = binding.fallbacks ?? [];
    if (!Array.isArray(fallbacks) || fallbacks.length > 8 ||
        fallbacks.some(item => !isRecord(item) ||
          typeof item.toolName !== 'string' || !/^[a-z][a-z0-9_]{1,63}$/.test(item.toolName) ||
          typeof item.toolVersion !== 'string' || !item.toolVersion.trim() || item.toolVersion.length > 64)) {
      fail('MISSION_TOOL_FALLBACK_BINDINGS_INVALID');
    }
    const providers = [
      { toolName: binding.toolName, toolVersion: binding.toolVersion, role: 'primary' },
      ...fallbacks.map(item => ({ toolName: item.toolName, toolVersion: item.toolVersion, role: 'fallback' }))
    ];
    if (new Set(providers.map(item => item.toolName)).size !== providers.length) {
      fail('MISSION_TOOL_PROVIDER_DUPLICATE');
    }
    const key = binding.capabilityId + '@' + binding.capabilityVersion;
    if (resolved.has(key)) fail('MISSION_TOOL_BINDING_DUPLICATE');
    resolved.set(key, Object.freeze({
      capabilityId: binding.capabilityId,
      capabilityVersion: binding.capabilityVersion,
      toolName: binding.toolName,
      toolVersion: binding.toolVersion,
      providers: Object.freeze(providers.map(item => Object.freeze(item))),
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
  registry, bindings, botProfiles = [], authorizeTask, verifyTask, consumeApproval = null, now, ownerId = 'commander', executeWorkspaceTask = null, createTaskWorkspace = null, integrateTaskWorkspaceResult = null, runnerExecutor = null, runnerCapabilityBindings = [], missionAgentMessaging = null, onProviderSelected = null
} = {}) {
  if (typeof registry?.get !== 'function') fail('MISSION_TOOL_REGISTRY_REQUIRED');
  if (typeof authorizeTask !== 'function' || typeof verifyTask !== 'function') {
    fail('MISSION_TASK_ADAPTERS_REQUIRED');
  }
  if (missionAgentMessaging !== null && (typeof missionAgentMessaging?.send !== 'function' || typeof missionAgentMessaging?.list !== 'function')) {
    fail('MISSION_AGENT_MESSAGING_ADAPTER_INVALID');
  }
  if (onProviderSelected !== null && typeof onProviderSelected !== 'function') {
    fail('MISSION_TOOL_PROVIDER_OBSERVER_INVALID');
  }
  const bindingMap = validateBindings(bindings);
  const selectedProviders = new Map();
  const providerClaimKey = input => {
    // The scheduler authorizes before it creates a task claim. Bind the chosen
    // provider to the committed Mission/task identity, then carry that choice
    // unchanged into the subsequently claimed execution.
    const values = [input?.missionId, input?.planDigest, input?.taskId ?? input?.task?.id];
    if (!values.every(value => typeof value === 'string' && value.length > 0 && value.length <= 256)) {
      fail('MISSION_TOOL_PROVIDER_CLAIM_IDENTITY_INVALID');
    }
    return JSON.stringify(values);
  };
  const toolContractDigest = tool => digest({
    risk: tool.risk, effects: tool.effects, capabilities: tool.capabilities,
    inputSchema: tool.inputSchema, outputSchema: tool.outputSchema ?? null,
    approvalPolicy: tool.approvalPolicy, idempotency: tool.idempotency,
    concurrency: tool.concurrency, pauseRunBudget: tool.pauseRunBudget
  });
  const trustedBotProfiles = normalizeBotProfiles(botProfiles);
  if (!Array.isArray(runnerCapabilityBindings) || runnerCapabilityBindings.length > 32) fail('MISSION_RUNNER_CAPABILITY_BINDINGS_INVALID');
  if (runnerCapabilityBindings.length && typeof runnerExecutor?.executeTask !== 'function') fail('MISSION_RUNNER_EXECUTOR_REQUIRED');
  const runnerCapabilities = new Set();
  for (const item of runnerCapabilityBindings) {
    if (!isRecord(item) || typeof item.capabilityId !== 'string' || !/^[a-z][a-z0-9._-]{1,63}$/.test(item.capabilityId) ||
        typeof item.capabilityVersion !== 'string' || !/^[A-Za-z0-9._+-]{1,64}$/.test(item.capabilityVersion)) fail('MISSION_RUNNER_CAPABILITY_BINDING_INVALID');
    const key = item.capabilityId + '@' + item.capabilityVersion;
    if (runnerCapabilities.has(key)) fail('MISSION_RUNNER_CAPABILITY_BINDING_DUPLICATE');
    runnerCapabilities.add(key);
  }

  const resolveTool = task => {
    const capability = task?.capability;
    const binding = bindingMap.get(capability?.id + '@' + capability?.version);
    if (!binding) fail('MISSION_CAPABILITY_NOT_BOUND');
    const providers = binding.providers ?? [{ toolName: binding.toolName, toolVersion: binding.toolVersion, role: 'primary' }];
    const resolvedProviders = providers.map(provider => {
      const tool = registry.get(provider.toolName);
      if (!tool) fail(provider.role === 'primary'
        ? 'MISSION_BOUND_TOOL_UNAVAILABLE' : 'MISSION_BOUND_TOOL_PROVIDER_NOT_REGISTERED');
      if (tool.version !== provider.toolVersion) fail(provider.role === 'primary'
        ? 'MISSION_BOUND_TOOL_VERSION_MISMATCH' : 'MISSION_BOUND_TOOL_PROVIDER_VERSION_MISMATCH');
      return { ...provider, tool };
    });
    const contractDigest = toolContractDigest(resolvedProviders[0].tool);
    if (resolvedProviders.some(provider => toolContractDigest(provider.tool) !== contractDigest)) {
      fail('MISSION_TOOL_PROVIDER_CONTRACT_MISMATCH');
    }
    const selectedIndex = resolvedProviders.findIndex(provider => provider.tool.availability === true);
    if (selectedIndex < 0) fail('MISSION_BOUND_TOOL_UNAVAILABLE');
    const selectedProvider = resolvedProviders[selectedIndex];
    const tool = selectedProvider.tool;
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
    const worker = task.worker ? resolveBotProfile(trustedBotProfiles, task.worker, task) : null;
    const writesWorkspace = tool.effects.includes('workspace.write') ||
      tool.effects.includes('workspace.delete') || tool.capabilities.includes('workspace.write');
    if (worker && task.risk === 'write' && !writesWorkspace) {
      fail('MISSION_BOT_WRITE_TOOL_REQUIRES_TASK_SNAPSHOT');
    }
    const runnerBound = runnerCapabilities.has(capability?.id + '@' + capability?.version);
    if (runnerBound && (task.risk !== 'write' || tool.risk !== 'write' ||
        !task.permissions.includes('workspace.write') ||
        !(tool.effects.includes('workspace.write') || tool.capabilities.includes('workspace.write')))) {
      fail('MISSION_RUNNER_TASK_SCOPE_MISMATCH');
    }
    const providerSelection = Object.freeze({
      toolName: tool.name, toolVersion: tool.version,
      mode: selectedProvider.role,
      contractSha256: contractDigest,
      candidates: Object.freeze(resolvedProviders.map((provider, index) => Object.freeze({
        toolName: provider.tool.name, toolVersion: provider.tool.version,
        status: provider.tool.availability === true ? 'available' : 'unavailable',
        selected: index === selectedIndex
      })))
    });
    return { binding, tool, worker, runnerBound, providerSelection };
  };

  const refreshSelectedProvider = selection => {
    const current = registry.get(selection?.tool?.name);
    if (!current || current.version !== selection.tool.version || current.availability !== true) {
      fail('MISSION_SELECTED_TOOL_PROVIDER_BECAME_UNAVAILABLE');
    }
    if (toolContractDigest(current) !== selection.providerSelection.contractSha256) {
      fail('MISSION_SELECTED_TOOL_PROVIDER_CONTRACT_CHANGED');
    }
    return { ...selection, tool: current };
  };

  const executeTask = async input => {
    const { task, signal, idempotencyKey, dependencyResults } = input;
    const claimKey = providerClaimKey(input);
    const cached = selectedProviders.get(claimKey);
    if (!cached) fail('MISSION_TOOL_PROVIDER_NOT_AUTHORIZED');
    const selected = refreshSelectedProvider(cached);
    let { tool, worker, runnerBound, providerSelection } = selected;
    const args = resolveTaskArguments(task, dependencyResults);
    const taskWithResolvedArguments = { ...task, context: { ...task.context, toolArguments: args } };
    const validation = validateToolArguments(tool.inputSchema, args);
    if (!validation.ok) fail('MISSION_TOOL_ARGUMENTS_INVALID:' + validation.code + ':' + validation.path);
    if (typeof input.assertMissionRunFence === 'function') await input.assertMissionRunFence();
    if (task.requiresApproval === true || tool.approvalPolicy === 'always' ||
        tool.risk === 'external' || tool.effects.includes('network.write') ||
        tool.effects.includes('workspace.delete') || tool.effects.includes('project.asset.delete')) {
      if (typeof consumeApproval !== 'function') fail('OWNER_APPROVAL_CONSUMER_UNAVAILABLE');
      await consumeApproval({
        task: structuredClone(taskWithResolvedArguments), toolName: tool.name, toolVersion: tool.version,
        arguments: structuredClone(args), missionId: input.missionId,
        projectId: input.projectId, planDigest: input.planDigest,
        ...(input.missionFence ? { missionFence: structuredClone(input.missionFence) } : {})
      });
    }
    const agentMessaging = worker && missionAgentMessaging ? Object.freeze({
      send: message => {
        if (!isRecord(message) || typeof message.messageId !== 'string' ||
            typeof message.toAgentId !== 'string' || typeof message.type !== 'string' ||
            !isRecord(message.payload)) fail('MISSION_AGENT_MESSAGE_INPUT_INVALID');
        return missionAgentMessaging.send({
          projectId: input.projectId, missionId: input.missionId,
          planDigest: input.planDigest, taskId: input.taskId, claimId: input.claimId,
          missionFence: structuredClone(input.missionFence), fromAgentId: worker.id,
          messageId: message.messageId, toAgentId: message.toAgentId,
          type: message.type, payload: structuredClone(message.payload),
          ...(message.correlationId !== undefined ? { correlationId: message.correlationId } : {}),
          ...(message.causationId !== undefined ? { causationId: message.causationId } : {})
        });
      },
      list: ({ after = null, limit = 50 } = {}) => missionAgentMessaging.list({
        projectId: input.projectId, missionId: input.missionId,
        planDigest: input.planDigest, taskId: input.taskId, claimId: input.claimId,
        missionFence: structuredClone(input.missionFence), agentId: worker.id, after, limit
      })
    }) : null;
    const executionContext = {
      signal,
      idempotencyKey,
      missionId: input.missionId,
      projectId: input.projectId,
      planDigest: input.planDigest,
      taskId: input.taskId,
      claimId: input.claimId,
      ...(input.missionFence ? { missionFence: structuredClone(input.missionFence) } : {}),
      ...(typeof input.assertMissionRunFence === 'function' ? { assertMissionRunFence: input.assertMissionRunFence } : {}),
      capability: structuredClone(task.capability),
      toolProvider: structuredClone(providerSelection),
      ...(agentMessaging ? { agentMessaging } : {}),
      ...(worker ? { workerProfile: {
        id: worker.id, version: worker.version, role: worker.role,
        mode: worker.mode, maxRisk: worker.maxRisk,
        workspaceScope: worker.workspaceScope,
        independentReviewRequired: worker.independentReviewRequired
      } } : {})
    };
    if (typeof input.assertMissionRunFence === 'function') await input.assertMissionRunFence();
    if (onProviderSelected) {
      await onProviderSelected({
        missionId: input.missionId, projectId: input.projectId, planDigest: input.planDigest,
        taskId: input.taskId, claimId: input.claimId,
        capability: structuredClone(task.capability), selection: structuredClone(providerSelection)
      });
    }
    // Approval and journal writes are awaited; recheck the same provider immediately
    // before dispatch, never switching providers after the approval boundary.
    tool = refreshSelectedProvider(selected).tool;
    const writesWorkspace = tool.effects.includes('workspace.write') ||
      tool.effects.includes('workspace.delete') || tool.capabilities.includes('workspace.write');
    if (worker && task.risk === 'write' && !writesWorkspace) {
      fail('MISSION_BOT_WRITE_TOOL_REQUIRES_TASK_SNAPSHOT');
    }
    let output;
    if (runnerBound) {
      // Runner is an operator-configured execution capability. It receives the
      // scheduler's claim/fence unchanged and owns the deferred job receipt;
      // model-authored context cannot select or configure the resolver.
      output = await runnerExecutor.executeTask({
        task: structuredClone(taskWithResolvedArguments),
        signal, idempotencyKey, missionId: input.missionId, projectId: input.projectId,
        planDigest: input.planDigest, taskId: input.taskId, claimId: input.claimId,
        ...(input.missionFence ? { missionFence: structuredClone(input.missionFence) } : {}),
        ...(typeof input.assertMissionRunFence === 'function' ? { assertMissionRunFence: input.assertMissionRunFence } : {}),
        dependencyResults: structuredClone(dependencyResults ?? {}),
        toolProvider: structuredClone(providerSelection),
        ...(agentMessaging ? { agentMessaging } : {}),
        ...(worker ? { workerProfile: { id: worker.id, version: worker.version, role: worker.role } } : {})
      });
    } else if (writesWorkspace) {
      // Never let a Mission write tool fall through to a shared project coordinator.
      // The isolated adapter must execute against a private materialization and return
      // its exact candidate diff for review + revision-CAS integration.
      if (typeof executeWorkspaceTask !== 'function' ||
          typeof createTaskWorkspace !== 'function' ||
          typeof integrateTaskWorkspaceResult !== 'function') fail('MISSION_ISOLATED_WORKSPACE_EXECUTOR_UNAVAILABLE');
      const taskWorkspace = await createTaskWorkspace({
        missionId: input.missionId, taskId: input.taskId, planDigest: input.planDigest,
        ...(input.missionFence ? { missionFence: structuredClone(input.missionFence) } : {})
      });
      if (typeof input.assertMissionRunFence === 'function') await input.assertMissionRunFence();
      const isolated = await executeWorkspaceTask({
        task: structuredClone(taskWithResolvedArguments),
        tool: { name: tool.name, version: tool.version, risk: tool.risk, effects: [...tool.effects] },
        toolProvider: structuredClone(providerSelection),
        arguments: structuredClone(args),
        context: executionContext,
        taskWorkspace,
        executeTool: async (isolatedArgs, isolatedContext) => {
          if (typeof input.assertMissionRunFence === 'function') await input.assertMissionRunFence();
          const current = refreshSelectedProvider(selected).tool;
          return current.execute(
            structuredClone(isolatedArgs),
            { ...executionContext, ...isolatedContext, isolatedWorkspace: true, taskWorkspace }
          );
        }
      });
      if (!isRecord(isolated) || !isRecord(isolated.output) ||
          !Array.isArray(isolated.edits) || typeof isolated.reviewCandidate !== 'function') {
        fail('MISSION_ISOLATED_WORKSPACE_RESULT_INVALID');
      }
      if (typeof input.assertMissionRunFence === 'function') await input.assertMissionRunFence();
      const integration = await integrateTaskWorkspaceResult({
        taskWorkspace, edits: isolated.edits, reviewCandidate: isolated.reviewCandidate,
        ...(input.missionFence ? { missionFence: structuredClone(input.missionFence) } : {})
      });
      if (!isRecord(integration) || integration.status !== 'integrated') {
        fail(integration?.reason ?? 'MISSION_ISOLATED_WORKSPACE_INTEGRATION_REQUIRED');
      }
      output = isolated.output;
    } else {
      output = await tool.execute(structuredClone(args), executionContext);
    }
    if (runnerBound) {
      // Deferred Runner handoff is a scheduler protocol result, not the bound
      // ToolRegistry tool's domain output. Validate it here and let the scheduler
      // retain the claim without attempting local verification.
      if (!isRecord(output) || output.deferred !== true ||
          typeof output.runnerJobId !== 'string' || !/^[a-f0-9]{32}$/.test(output.runnerJobId) ||
          (output.leaseMs !== undefined && (!Number.isSafeInteger(output.leaseMs) ||
            output.leaseMs < 30_000 || output.leaseMs > 15 * 60_000))) {
        fail('MISSION_RUNNER_DEFERRED_RESULT_INVALID');
      }
      return output;
    }
    if (!isRecord(output)) fail('MISSION_TOOL_OUTPUT_INVALID');
    if (tool.outputSchema) {
      const outputValidation = validateToolArguments(tool.outputSchema, output);
      if (!outputValidation.ok) fail('MISSION_TOOL_OUTPUT_SCHEMA_INVALID:' + outputValidation.code + ':' + outputValidation.path);
    }
    return output;
  };

  const authorize = async input => {
    let tool, resolved, claimKey;
    try {
      claimKey = providerClaimKey(input);
      const cached = selectedProviders.get(claimKey);
      resolved = cached ? refreshSelectedProvider(cached) : resolveTool(input.task);
      tool = resolved.tool;
    } catch (error) {
      return { allowed: false, reason: /^[A-Z0-9_:-]{1,120}$/.test(String(error?.message ?? ''))
        ? String(error.message) : 'MISSION_TOOL_BINDING_UNAVAILABLE' };
    }
    let args;
    try { args = resolveTaskArguments(input.task, input.dependencyResults); }
    catch (error) { return { allowed: false, reason: /^[A-Z0-9_:-]{1,120}$/.test(String(error?.message ?? '')) ? String(error.message) : 'MISSION_TASK_INPUT_BINDING_INVALID' }; }
    const taskWithResolvedArguments = { ...input.task, context: { ...input.task.context, toolArguments: args } };
    const validation = validateToolArguments(tool.inputSchema, args);
    if (!validation.ok) return { allowed: false, reason: 'MISSION_TOOL_ARGUMENTS_INVALID' };
    const decision = await authorizeTask({
      ...input, task: taskWithResolvedArguments,
      toolName: tool.name, toolVersion: tool.version,
      providerSelection: structuredClone(resolved.providerSelection)
    });
    if (!decision?.allowed) return decision ?? { allowed: false, reason: 'TASK_POLICY_DENIED' };
    if ((tool.approvalPolicy === 'always' || input.task.requiresApproval) && decision.approved !== true) {
      return { ...decision, allowed: false, reason: 'OWNER_APPROVAL_REQUIRED' };
    }
    if (!selectedProviders.has(claimKey) && selectedProviders.size >= 512) {
      return { allowed: false, reason: 'MISSION_TOOL_PROVIDER_SELECTION_BUDGET_EXHAUSTED' };
    }
    if (!selectedProviders.has(claimKey)) selectedProviders.set(claimKey, resolved);
    return decision;
  };

  return Object.freeze({
    run(input = {}) {
      return runMissionTaskGraph({
        ...input,
        store: input.store,
        getConcurrencyBudget: input.getConcurrencyBudget,
        executeTask,
        verifyTask,
        authorizeTask: authorize,
        ...(now ? { now } : {}),
        ownerId: input.ownerId ?? ownerId
      });
    }
  });
}
