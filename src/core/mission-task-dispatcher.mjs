import { createHash } from 'node:crypto';
import { canonicalJson } from './journal.mjs';
import { validateToolArguments } from './tool-registry.mjs';
import { runMissionTaskGraph } from './mission-task-scheduler.mjs';
import { normalizeBotProfiles, resolveBotProfile } from './bot-profiles.mjs';

const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const RISK = Object.freeze({ read: 0, write: 1, external: 2 });
const fail = code => { throw new Error(code); };
const digest = value => createHash('sha256').update(canonicalJson(value)).digest('hex');

function argumentNamesFromValidation(schema, args, validation) {
  const names = [];
  const path = typeof validation?.path === 'string' ? validation.path : '';
  const leaf = path.startsWith('$.') ? path.slice(2).split(/[.\[]/)[0] : null;
  if (leaf) names.push(leaf);
  if (Array.isArray(schema?.required)) {
    for (const key of schema.required) {
      if (typeof key === 'string' && (args == null || !Object.hasOwn(args, key))) names.push(key);
    }
  }
  return [...new Set(names)].slice(0, 16);
}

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

/** True only when the bound executor is an unattended, side-effect-free read. */
export function createReobservableTaskCheck({ registry, bindings } = {}) {
  return task => {
    if (task?.risk !== 'read' || task.worker || task.requiresApproval === true) return false;
    const binding = (Array.isArray(bindings) ? bindings : []).find(item =>
      item?.capabilityId === task.capability?.id && item?.capabilityVersion === task.capability?.version);
    const tool = binding ? registry?.get?.(binding.toolName) : null;
    if (!tool || tool.availability !== true || tool.version !== binding.toolVersion || tool.risk !== 'read' ||
        tool.approvalPolicy === 'always') return false;
    return Array.isArray(tool.effects) && tool.effects.every(effect => effect.endsWith('.read')) &&
      Array.isArray(binding.permissions) && binding.permissions.every(permission => permission.endsWith('.read'));
  };
}

/**
 * Trusted bridge from compiled mission capabilities to the existing ToolRegistry.
 * Bindings are operator-owned configuration; model-authored task context can only
 * supply schema-validated arguments, never a tool name or executable capability.
 */
export function createMissionTaskDispatcher({
  registry, bindings, botProfiles = [], authorizeTask, verifyTask, consumeApproval = null, now, ownerId = 'commander', executeWorkspaceTask = null, createTaskWorkspace = null, integrateTaskWorkspaceResult = null, runnerExecutor = null, runnerCapabilityBindings = [], executeMissionWorkerTask = null
} = {}) {
  if (typeof registry?.get !== 'function') fail('MISSION_TOOL_REGISTRY_REQUIRED');
  if (typeof authorizeTask !== 'function' || typeof verifyTask !== 'function') {
    fail('MISSION_TASK_ADAPTERS_REQUIRED');
  }
  const bindingMap = validateBindings(bindings);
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
    const worker = task.worker ? resolveBotProfile(trustedBotProfiles, task.worker, task) : null;
    const writesWorkspace = tool.effects.includes('workspace.write') ||
      tool.effects.includes('workspace.delete') || tool.capabilities.includes('workspace.write');
    const runnerBound = runnerCapabilities.has(capability?.id + '@' + capability?.version);
    if (runnerBound && (task.risk !== 'write' || tool.risk !== 'write' ||
        !task.permissions.includes('workspace.write') ||
        !(tool.effects.includes('workspace.write') || tool.capabilities.includes('workspace.write')))) {
      fail('MISSION_RUNNER_TASK_SCOPE_MISMATCH');
    }
    return { binding, tool, worker, runnerBound };
  };

  const executeTask = async input => {
    const { task, signal, idempotencyKey, dependencyResults } = input;
    const { tool, worker, runnerBound } = resolveTool(task);
    const args = resolveTaskArguments(task, dependencyResults);
    const taskWithResolvedArguments = { ...task, context: { ...task.context, toolArguments: args } };
    const writesWorkspace = tool.effects.includes('workspace.write') ||
      tool.effects.includes('workspace.delete') || tool.capabilities.includes('workspace.write');
    const workerProposesWorkspaceEdits = Boolean(worker && task.risk === 'write' &&
      writesWorkspace && tool.name === 'workspace_apply_edits' &&
      Array.isArray(task.context?.workspaceFiles) && task.context.workspaceFiles.length > 0 &&
      typeof executeMissionWorkerTask === 'function');
    if (!workerProposesWorkspaceEdits) {
      const validation = validateToolArguments(tool.inputSchema, args);
      if (!validation.ok) fail('MISSION_TOOL_ARGUMENTS_INVALID:' + validation.code + ':' + validation.path);
    }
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
      ...(worker ? { workerProfile: {
        id: worker.id, version: worker.version, role: worker.role,
        mode: worker.mode, maxRisk: worker.maxRisk,
        workspaceScope: worker.workspaceScope,
        independentReviewRequired: worker.independentReviewRequired
      } } : {})
    };
    if (typeof input.assertMissionRunFence === 'function') await input.assertMissionRunFence();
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
        dependencyResults: structuredClone(dependencyResults ?? {})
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
      const isolated = workerProposesWorkspaceEdits
        ? await executeMissionWorkerTask({
            task: structuredClone(taskWithResolvedArguments), tool, args,
            executionContext, signal, idempotencyKey, missionId: input.missionId,
            projectId: input.projectId, planDigest: input.planDigest, taskId: input.taskId,
            claimId: input.claimId, missionFence: input.missionFence,
            taskWorkspace, executeWorkspaceTask, workerProfile: worker
          })
        : await executeWorkspaceTask({
            task: structuredClone(taskWithResolvedArguments),
            tool: { name: tool.name, version: tool.version, risk: tool.risk, effects: [...tool.effects] },
            arguments: structuredClone(args),
            context: executionContext,
            taskWorkspace,
            executeTool: async (isolatedArgs, isolatedContext) => {
              if (typeof input.assertMissionRunFence === 'function') await input.assertMissionRunFence();
              return tool.execute(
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
      output = {
        ...isolated.output,
        ...(Number.isSafeInteger(integration.revision) ? {
          workspaceRevision: integration.revision,
          revision: integration.revision
        } : {})
      };
    } else if (worker && task.risk === 'read' && typeof executeMissionWorkerTask === 'function') {
      output = await executeMissionWorkerTask({
        task: structuredClone(taskWithResolvedArguments), tool, args: structuredClone(args),
        executionContext, signal, idempotencyKey, missionId: input.missionId,
        projectId: input.projectId, planDigest: input.planDigest, taskId: input.taskId,
        claimId: input.claimId, missionFence: input.missionFence, workerProfile: worker
      });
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
    let tool, worker;
    try { ({ tool, worker } = resolveTool(input.task)); }
    catch (error) {
      return { allowed: false, reason: /^[A-Z0-9_:-]{1,120}$/.test(String(error?.message ?? ''))
        ? String(error.message) : 'MISSION_TOOL_BINDING_UNAVAILABLE' };
    }
    let args;
    try { args = resolveTaskArguments(input.task, input.dependencyResults); }
    catch (error) { return { allowed: false, reason: /^[A-Z0-9_:-]{1,120}$/.test(String(error?.message ?? '')) ? String(error.message) : 'MISSION_TASK_INPUT_BINDING_INVALID' }; }
    const taskWithResolvedArguments = { ...input.task, context: { ...input.task.context, toolArguments: args } };
    const writesWorkspace = tool.effects.includes('workspace.write') ||
      tool.effects.includes('workspace.delete') || tool.capabilities.includes('workspace.write');
    const workerProposesWorkspaceEdits = Boolean(worker && input.task.risk === 'write' &&
      writesWorkspace && tool.name === 'workspace_apply_edits' &&
      Array.isArray(input.task.context?.workspaceFiles) && input.task.context.workspaceFiles.length > 0 &&
      typeof executeMissionWorkerTask === 'function');
    // Reject unsupported specialist writes during authorization, so the task is
    // recorded as blocked rather than entering execution and becoming unknown.
    if (worker && input.task.risk === 'write' && !writesWorkspace) {
      return { allowed: false, reason: 'MISSION_BOT_WRITE_TOOL_REQUIRES_TASK_SNAPSHOT' };
    }
    if (!workerProposesWorkspaceEdits) {
      const validation = validateToolArguments(tool.inputSchema, args);
      if (!validation.ok) {
        const argumentNames = argumentNamesFromValidation(tool.inputSchema, args, validation);
        return {
          allowed: false,
          reason: 'MISSION_TOOL_ARGUMENTS_INVALID',
          argumentNames,
          validationCode: typeof validation.code === 'string' ? validation.code : null,
          validationPath: typeof validation.path === 'string' ? validation.path : null
        };
      }
    }
    const decision = await authorizeTask({ ...input, task: taskWithResolvedArguments });
    if (!decision?.allowed) return decision ?? { allowed: false, reason: 'TASK_POLICY_DENIED' };
    if ((tool.approvalPolicy === 'always' || input.task.requiresApproval) && decision.approved !== true) {
      return { ...decision, allowed: false, reason: 'OWNER_APPROVAL_REQUIRED' };
    }
    return decision;
  };

  const verify = async input => {
    let task = input.task;
    try {
      if ((task?.context?.inputBindings ?? []).length) {
        const args = resolveTaskArguments(task, input.dependencyResults);
        task = { ...task, context: { ...task.context, toolArguments: args } };
      }
    } catch (error) {
      return {
        status: 'not_run',
        resultDigest: input.resultDigest,
        reason: /^[A-Z0-9_:-]{1,120}$/.test(String(error?.message ?? ''))
          ? String(error.message) : 'MISSION_TASK_INPUT_BINDING_INVALID'
      };
    }
    return verifyTask({ ...input, task });
  };

  return Object.freeze({
    run(input = {}) {
      return runMissionTaskGraph({
        ...input,
        store: input.store,
        getConcurrencyBudget: input.getConcurrencyBudget,
        executeTask,
        verifyTask: verify,
        authorizeTask: authorize,
        isReobservableTask: createReobservableTaskCheck({ registry, bindings }),
        ...(now ? { now } : {}),
        ownerId: input.ownerId ?? ownerId
      });
    }
  });
}
