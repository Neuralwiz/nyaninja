import { createHash } from 'node:crypto';
import { canonicalJson } from './journal.mjs';
import { validateToolArguments } from './tool-registry.mjs';
import { runMissionTaskGraph, verifyMissionRecoveryEnvelope } from './mission-task-scheduler.mjs';
import { normalizeBotProfiles, resolveBotProfile, resolveBotProfileLimits } from './bot-profiles.mjs';

const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const RISK = Object.freeze({ read: 0, write: 1, external: 2 });
const fail = code => { throw new Error(code); };
const digest = value => createHash('sha256').update(canonicalJson(value)).digest('hex');

/** Recompute result and source-evidence digests before any dependency crosses a worker boundary. */
export function verifyKnowledgeHandoffProvenance({ missionId, projectId, planDigest, sourceTaskId, dependencyResult } = {}) {
  const item = dependencyResult;
  const provenance = item?.provenance;
  const validWorker = provenance?.worker === null || (isRecord(provenance?.worker) &&
    typeof provenance.worker.id === 'string' && /^[a-z][a-z0-9_-]{1,63}$/.test(provenance.worker.id) &&
    typeof provenance.worker.version === 'string' && provenance.worker.version.trim() && provenance.worker.version.length <= 64);
  const validCapability = isRecord(provenance?.capability) &&
    typeof provenance.capability.id === 'string' && /^[a-z][a-z0-9._-]{1,63}$/.test(provenance.capability.id) &&
    typeof provenance.capability.version === 'string' && provenance.capability.version.trim() && provenance.capability.version.length <= 64;
  if (!isRecord(item?.result) || !isRecord(provenance) ||
      provenance.schema !== 'nyaninja/knowledge-handoff/v1' ||
      provenance.missionId !== missionId || provenance.projectId !== projectId || provenance.planDigest !== planDigest ||
      provenance.taskId !== sourceTaskId || !validWorker || !validCapability ||
      provenance.verificationStatus !== 'passed' ||
      !/^[a-f0-9]{64}$/.test(item.resultDigest || '') ||
      item.resultDigest !== digest(item.result) || provenance.resultDigest !== item.resultDigest ||
      !/^[a-f0-9]{64}$/.test(provenance.verificationDigest || '') ||
      !/^[a-f0-9]{64}$/.test(provenance.sourceEvidenceDigest || '') ||
      (provenance.sourceReceiptHash != null && !/^[a-f0-9]{64}$/.test(provenance.sourceReceiptHash)) ||
      (provenance.completedAt != null && !Number.isFinite(Date.parse(provenance.completedAt)))) {
    fail('MISSION_KNOWLEDGE_HANDOFF_PROVENANCE_INVALID');
  }
  const sourceEvidence = {
    schema: 'nyaninja/task-completion-evidence/v1',
    missionId, projectId, planDigest, taskId: sourceTaskId,
    worker: provenance.worker, capability: provenance.capability,
    resultDigest: item.resultDigest, verificationDigest: provenance.verificationDigest,
    completedAt: provenance.completedAt ?? null
  };
  if (digest(sourceEvidence) !== provenance.sourceEvidenceDigest) fail('MISSION_KNOWLEDGE_HANDOFF_PROVENANCE_INVALID');
  return { sourceTaskId, resultDigest: item.resultDigest, provenance: structuredClone(provenance) };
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

/**
 * Trusted bridge from compiled mission capabilities to the existing ToolRegistry.
 * Bindings are operator-owned configuration; model-authored task context can only
 * supply schema-validated arguments, never a tool name or executable capability.
 */
export function createMissionTaskDispatcher({
  registry, bindings, botProfiles = [], authorizeTask, verifyTask, consumeApproval = null, costBudget = null, now, ownerId = 'commander', executeWorkspaceTask = null, createTaskWorkspace = null, integrateTaskWorkspaceResult = null,
  runnerExecutor = null, runnerBindings = []
} = {}) {
  if (typeof registry?.get !== 'function' && typeof runnerExecutor !== 'function') fail('MISSION_TOOL_REGISTRY_REQUIRED');
  if (runnerExecutor !== null && typeof runnerExecutor !== 'function') fail('MISSION_RUNNER_EXECUTOR_INVALID');
  if (!Array.isArray(runnerBindings) || runnerBindings.length > 64 ||
      (runnerBindings.length > 0 && typeof runnerExecutor !== 'function')) fail('MISSION_RUNNER_BINDINGS_INVALID');
  if (typeof authorizeTask !== 'function' || typeof verifyTask !== 'function') {
    fail('MISSION_TASK_ADAPTERS_REQUIRED');
  }
  const bindingMap = Array.isArray(bindings) && bindings.length ? validateBindings(bindings) : new Map();
  const runnerBindingMap = new Map();
  for (const binding of runnerBindings) {
    if (!isRecord(binding) ||
        typeof binding.capabilityId !== 'string' || !/^[a-z][a-z0-9._-]{1,63}$/.test(binding.capabilityId) ||
        typeof binding.capabilityVersion !== 'string' || !binding.capabilityVersion.trim() || binding.capabilityVersion.length > 64 ||
        typeof binding.id !== 'string' || !binding.id.trim() || binding.id.length > 120 ||
        typeof binding.version !== 'string' || !binding.version.trim() || binding.version.length > 64 ||
        !Array.isArray(binding.permissions) || binding.permissions.length > 32 ||
        binding.permissions.some(permission => typeof permission !== 'string' || !/^[a-z][a-z0-9._:-]{1,95}$/.test(permission)) ||
        new Set(binding.permissions).size !== binding.permissions.length ||
        !['read', 'write', 'external'].includes(binding.maxRisk ?? 'read') ||
        typeof binding.requireApproval !== 'boolean') fail('MISSION_RUNNER_BINDING_INVALID');
    const key = binding.capabilityId + '@' + binding.capabilityVersion;
    if (runnerBindingMap.has(key) || bindingMap.has(key)) fail('MISSION_EXECUTOR_BINDING_DUPLICATE');
    runnerBindingMap.set(key, Object.freeze({ ...binding, permissions: new Set(binding.permissions) }));
  }
  const trustedBotProfiles = normalizeBotProfiles(botProfiles);

  const resolveRunner = task => {
    const capability = task?.capability;
    const binding = runnerBindingMap.get(capability?.id + '@' + capability?.version);
    if (!binding) return null;
    if (RISK[task.risk] === undefined || RISK[task.risk] > RISK[binding.maxRisk]) fail('MISSION_RUNNER_RISK_EXCEEDS_BINDING');
    if ((task.permissions ?? []).some(permission => !binding.permissions.has(permission))) fail('MISSION_RUNNER_PERMISSION_BINDING_MISMATCH');
    const worker = task.worker ? resolveBotProfile(trustedBotProfiles, task.worker, task) : null;
    return { binding, worker };
  };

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
    const workerLimits = worker ? resolveBotProfileLimits(worker) : null;
    if (worker && task.workerLimits && canonicalJson(task.workerLimits) !== canonicalJson(workerLimits)) fail('MISSION_BOT_LIMITS_CHANGED');
    const writesWorkspace = tool.effects.includes('workspace.write') ||
      tool.effects.includes('workspace.delete') || tool.capabilities.includes('workspace.write');
    if (worker && task.risk === 'write' && !writesWorkspace) {
      fail('MISSION_BOT_WRITE_TOOL_REQUIRES_TASK_SNAPSHOT');
    }
    return { binding, tool, worker, workerLimits };
  };

  const executeTask = async input => {
    const { task, signal, idempotencyKey, dependencyResults } = input;
    const runner = resolveRunner(task);
    if (runner) {
      const result = await runnerExecutor({
        ...input,
        runnerBinding: {
          id: runner.binding.id, version: runner.binding.version,
          capability: { id: runner.binding.capabilityId, version: runner.binding.capabilityVersion },
          worker: runner.worker ? { id: runner.worker.id, version: runner.worker.version } : null
        }
      });
      if (!isRecord(result)) fail('MISSION_RUNNER_EXECUTOR_RESULT_INVALID');
      return result;
    }
    const { tool, worker, workerLimits } = resolveTool(task);
    const args = resolveTaskArguments(task, dependencyResults);
    const taskWithResolvedArguments = { ...task, context: { ...task.context, toolArguments: args } };
    const validation = validateToolArguments(tool.inputSchema, args);
    if (!validation.ok) fail('MISSION_TOOL_ARGUMENTS_INVALID:' + validation.code + ':' + validation.path);
    if (task.requiresApproval === true || tool.approvalPolicy === 'always' ||
        tool.risk === 'external' || tool.effects.includes('network.write') ||
        tool.effects.includes('workspace.delete')) {
      if (typeof consumeApproval !== 'function') fail('OWNER_APPROVAL_CONSUMER_UNAVAILABLE');
      await consumeApproval({
        task: structuredClone(taskWithResolvedArguments), toolName: tool.name, toolVersion: tool.version,
        arguments: structuredClone(args), missionId: input.missionId,
        projectId: input.projectId, planDigest: input.planDigest
      });
    }
    let workerSteps = 0;
    const workerCostBudget = worker
      ? typeof costBudget?.reserve === 'function' && typeof costBudget?.settle === 'function'
        ? Object.freeze({
            reserve: input => costBudget.reserve({ ...input, workerId: worker.id, workerVersion: worker.version, workerBudgetMicroUsd: workerLimits.maxModelCostMicroUsd }),
            settle: input => costBudget.settle({ ...input, workerId: worker.id, workerVersion: worker.version, workerBudgetMicroUsd: workerLimits.maxModelCostMicroUsd }),
            get: () => costBudget.get?.({ missionId: input.missionId, workerId: worker.id, workerVersion: worker.version, workerBudgetMicroUsd: workerLimits.maxModelCostMicroUsd }) ?? null
          })
        : Object.freeze({
            reserve: async () => fail('MISSION_BOT_COST_BUDGET_UNAVAILABLE'),
            settle: async () => fail('MISSION_BOT_COST_BUDGET_UNAVAILABLE'),
            get: () => null
          })
      : null;
    const missionCostBudget = !worker && typeof costBudget?.reserve === 'function' && typeof costBudget?.settle === 'function'
      ? Object.freeze({
          reserve: input => costBudget.reserve(input),
          settle: input => costBudget.settle(input),
          get: () => costBudget.get?.({ missionId: input.missionId }) ?? null
        })
      : null;
    const modelCostBudget = workerCostBudget ?? missionCostBudget;
    const knowledgeHandoffs = Object.entries(dependencyResults ?? {}).map(([sourceTaskId, item]) => ({
      ...verifyKnowledgeHandoffProvenance({
        missionId: input.missionId, projectId: input.projectId, planDigest: input.planDigest,
        sourceTaskId, dependencyResult: item
      }),
      mappedFields: (task.context?.inputBindings ?? []).filter(binding => binding.fromTaskId === sourceTaskId)
        .map(binding => ({ fromPath: binding.fromPath, toPath: binding.toPath }))
    }));
    const executionContext = {
      signal,
      modelCostBudget,
      idempotencyKey,
      missionId: input.missionId,
      projectId: input.projectId,
      planDigest: input.planDigest,
      taskId: input.taskId,
      claimId: input.claimId,
      recoveryEnvelope: structuredClone(input.recoveryEnvelope),
      capability: structuredClone(task.capability),
      ...(worker ? { workerProfile: {
        id: worker.id, version: worker.version, role: worker.role, description: worker.description,
        mode: worker.mode, maxRisk: worker.maxRisk, workspaceScope: worker.workspaceScope,
        limits: { ...workerLimits }, independentReviewRequired: worker.independentReviewRequired
      }, workerCostBudget, knowledgeHandoffs, maxSteps: workerLimits.maxSteps,
      consumeWorkerStep: () => {
        if (workerSteps >= workerLimits.maxSteps) fail('MISSION_BOT_STEP_BUDGET_EXCEEDED');
        workerSteps += 1;
        return { used: workerSteps, remaining: workerLimits.maxSteps - workerSteps };
      } } : {})
    };
    const writesWorkspace = tool.effects.includes('workspace.write') ||
      tool.effects.includes('workspace.delete') || tool.capabilities.includes('workspace.write');
    if (worker && task.risk === 'write' && !writesWorkspace) {
      fail('MISSION_BOT_WRITE_TOOL_REQUIRES_TASK_SNAPSHOT');
    }
    let output;
    if (writesWorkspace) {
      // Never let a Mission write tool fall through to a shared project coordinator.
      // The isolated adapter must execute against a private materialization and return
      // its exact candidate diff for review + revision-CAS integration.
      if (typeof executeWorkspaceTask !== 'function' ||
          typeof createTaskWorkspace !== 'function' ||
          typeof integrateTaskWorkspaceResult !== 'function') fail('MISSION_ISOLATED_WORKSPACE_EXECUTOR_UNAVAILABLE');
      const taskWorkspace = await createTaskWorkspace({
        missionId: input.missionId, taskId: input.taskId, planDigest: input.planDigest
      });
      const isolated = await executeWorkspaceTask({
        task: structuredClone(taskWithResolvedArguments),
        tool: { name: tool.name, version: tool.version, risk: tool.risk, effects: [...tool.effects] },
        arguments: structuredClone(args),
        context: executionContext,
        taskWorkspace,
        executeTool: async (isolatedArgs, isolatedContext) => tool.execute(
          structuredClone(isolatedArgs),
          { ...executionContext, ...isolatedContext, isolatedWorkspace: true, taskWorkspace }
        )
      });
      if (!isRecord(isolated) || !isRecord(isolated.output) ||
          !Array.isArray(isolated.edits) || typeof isolated.reviewCandidate !== 'function') {
        fail('MISSION_ISOLATED_WORKSPACE_RESULT_INVALID');
      }
      const integration = await integrateTaskWorkspaceResult({
        taskWorkspace, edits: isolated.edits, reviewCandidate: isolated.reviewCandidate
      });
      if (!isRecord(integration) || integration.status !== 'integrated') {
        fail(integration?.reason ?? 'MISSION_ISOLATED_WORKSPACE_INTEGRATION_REQUIRED');
      }
      output = isolated.output;
    } else {
      output = await tool.execute(structuredClone(args), executionContext);
    }
    if (!isRecord(output)) fail('MISSION_TOOL_OUTPUT_INVALID');
    if (tool.outputSchema) {
      const outputValidation = validateToolArguments(tool.outputSchema, output);
      if (!outputValidation.ok) fail('MISSION_TOOL_OUTPUT_SCHEMA_INVALID:' + outputValidation.code + ':' + outputValidation.path);
    }
    return output;
  };

  const authorize = async input => {
    const runner = (() => { try { return resolveRunner(input.task); } catch (error) { return { error }; } })();
    if (runner?.error) return { allowed: false, reason: /^[A-Z0-9_:-]{1,120}$/.test(String(runner.error?.message ?? '')) ? String(runner.error.message) : 'MISSION_RUNNER_BINDING_UNAVAILABLE' };
    if (runner) {
      const decision = await authorizeTask(input);
      if (!decision?.allowed) return decision ?? { allowed: false, reason: 'TASK_POLICY_DENIED' };
      if ((runner.binding.requireApproval || input.task.requiresApproval === true || input.task.risk === 'external') && decision.approved !== true) {
        return { ...decision, allowed: false, reason: 'OWNER_APPROVAL_REQUIRED' };
      }
      return decision;
    }
    let tool;
    try { ({ tool } = resolveTool(input.task)); }
    catch (error) {
      return { allowed: false, reason: /^[A-Z0-9_:-]{1,120}$/.test(String(error?.message ?? ''))
        ? String(error.message) : 'MISSION_TOOL_BINDING_UNAVAILABLE' };
    }
    let args;
    try { args = resolveTaskArguments(input.task, input.dependencyResults); }
    catch (error) { return { allowed: false, reason: /^[A-Z0-9_:-]{1,120}$/.test(String(error?.message ?? '')) ? String(error.message) : 'MISSION_TASK_INPUT_BINDING_INVALID' }; }
    const taskWithResolvedArguments = { ...input.task, context: { ...input.task.context, toolArguments: args } };
    const validation = validateToolArguments(tool.inputSchema, args);
    if (!validation.ok) return { allowed: false, reason: 'MISSION_TOOL_ARGUMENTS_INVALID' };
    const decision = await authorizeTask({ ...input, task: taskWithResolvedArguments });
    if (!decision?.allowed) return decision ?? { allowed: false, reason: 'TASK_POLICY_DENIED' };
    if ((tool.approvalPolicy === 'always' || input.task.requiresApproval) && decision.approved !== true) {
      return { ...decision, allowed: false, reason: 'OWNER_APPROVAL_REQUIRED' };
    }
    return decision;
  };

  const reconcileUnknownTasks = async input => {
    if (typeof input.store?.getTaskStates !== 'function' ||
        typeof input.store?.reconcileTask !== 'function' ||
        typeof verifyTask.reconcile !== 'function') return;
    const identity = {
      projectId: input.projectId ?? input.compiledPlan?.projectId,
      missionId: input.missionId ?? input.compiledPlan?.missionId,
      planDigest: input.planDigest ?? input.compiledPlan?.planDigest
    };
    if (!Array.isArray(input.compiledPlan?.tasks) ||
        typeof identity.projectId !== 'string' || typeof identity.missionId !== 'string' ||
        !/^[a-f0-9]{64}$/.test(identity.planDigest ?? '')) return;
    const states = await input.store.getTaskStates(identity);
    for (const task of input.compiledPlan?.tasks ?? []) {
      const current = states?.[task.id];
      const envelope = current?.recoveryEnvelope;
      if (current?.status !== 'unknown' ||
          !verifyMissionRecoveryEnvelope(envelope, { ...identity, taskId: task.id })) continue;
      let inspection;
      try {
        inspection = await verifyTask.reconcile({
          task: structuredClone(task), missionId: identity.missionId, projectId: identity.projectId,
          planDigest: identity.planDigest, recoveryEnvelope: structuredClone(envelope),
          idempotencyKey: envelope.idempotencyKey, signal: input.signal ?? null
        });
      } catch {
        continue;
      }
      if (!isRecord(inspection) || !isRecord(inspection.evidence) || !isRecord(inspection.verifier)) continue;
      let outcome = ['completed', 'not_executed', 'unknown'].includes(inspection.outcome)
        ? inspection.outcome : 'unknown';
      let evidenceBytes;
      try { evidenceBytes = new TextEncoder().encode(canonicalJson(inspection.evidence)).byteLength; }
      catch { continue; }
      if (evidenceBytes > 8192) continue;
      const evidence = {
        source: inspection.evidence.source,
        operationKey: inspection.evidence.operationKey,
        observedStatus: inspection.evidence.observedStatus,
        authoritative: inspection.evidence.authoritative === true,
        sourceDigest: inspection.evidence.sourceDigest
      };
      if (typeof evidence.source !== 'string' || !evidence.source.trim() || evidence.source.length > 120 ||
          evidence.operationKey !== envelope.idempotencyKey ||
          !['committed', 'absent', 'indeterminate'].includes(evidence.observedStatus) ||
          !/^[a-f0-9]{64}$/.test(evidence.sourceDigest ?? '') ||
          typeof inspection.verifier.id !== 'string' || !inspection.verifier.id.trim() ||
          typeof inspection.verifier.version !== 'string' || !inspection.verifier.version.trim() ||
          !/^[a-f0-9]{64}$/.test(inspection.verifier.evaluatorDigest ?? '')) continue;
      let result, resultDigest, verification;
      if (outcome === 'completed') {
        if (evidence.observedStatus !== 'committed' || evidence.authoritative !== true || !isRecord(inspection.result)) outcome = 'unknown';
        else {
          try {
            result = structuredClone(inspection.result);
            const encodedResult = canonicalJson(result);
            if (new TextEncoder().encode(encodedResult).byteLength > 48 * 1024) outcome = 'unknown';
            else resultDigest = digest(encodedResult);
          } catch { outcome = 'unknown'; }
          if (outcome === 'completed') {
            try {
              verification = await verifyTask({
                task: structuredClone(task), result: structuredClone(result), resultDigest,
                missionId: identity.missionId, projectId: identity.projectId,
                planDigest: identity.planDigest, recoveryEnvelope: structuredClone(envelope),
                signal: input.signal ?? null
              });
            } catch { verification = null; }
            if (!isRecord(verification) || verification.status !== 'passed' ||
                verification.resultDigest !== resultDigest ||
                verification.evaluatorDigest !== inspection.verifier.evaluatorDigest ||
                !/^[a-f0-9]{64}$/.test(verification.evaluatorDigest ?? '')) {
              outcome = 'unknown';
            }
          }
        }
        if (outcome !== 'completed') {
          result = undefined; resultDigest = undefined; verification = undefined;
        }
      } else if (outcome === 'not_executed' && (evidence.observedStatus !== 'absent' || evidence.authoritative !== true)) {
        outcome = 'unknown';
      }
      let verificationDigest;
      if (outcome === 'completed') {
        try { verificationDigest = digest(canonicalJson(verification)); }
        catch { outcome = 'unknown'; result = undefined; resultDigest = undefined; verification = undefined; }
      }
      const observedAt = new Date(now ? now() : Date.now()).toISOString();
      const proofBody = {
        schema: 'nyaninja/task-reconciliation/v1', outcome,
        recoveryEnvelopeDigest: envelope.digest, idempotencyKey: envelope.idempotencyKey,
        verifier: {
          id: inspection.verifier.id.slice(0, 64),
          version: inspection.verifier.version.slice(0, 64),
          evaluatorDigest: inspection.verifier.evaluatorDigest
        },
        evidence, observedAt,
        ...(outcome === 'completed' ? { resultDigest, verificationDigest } : {})
      };
      const reconciliation = { ...proofBody, evidenceDigest: digest(canonicalJson(proofBody)) };
      try {
        const persisted = await input.store.reconcileTask({
          ...identity, taskId: task.id, recoveryEnvelopeDigest: envelope.digest,
          reconciliation, ...(outcome === 'completed' ? { result, resultDigest, verification } : {}),
          now: now ? now() : Date.now()
        });
        if (persisted?.reconciled) {
          try {
            await input.onEvent?.({
              type: outcome === 'unknown' ? 'mission.task_reconciliation_unresolved' : 'mission.task_reconciled',
              taskId: task.id, recoveryEnvelopeDigest: envelope.digest,
              idempotencyKey: envelope.idempotencyKey, reconciliationOutcome: outcome,
              reconciliationEvidenceDigest: reconciliation.evidenceDigest,
              verifier: proofBody.verifier,
              ...(outcome === 'unknown' ? { reason: 'INDEPENDENT_RECONCILIATION_INCONCLUSIVE' } : {})
            });
          } catch {}
        }
      } catch {
        // A stale or competing reconciliation never grants permission to execute.
      }
    }
  };

  return Object.freeze({
    async run(input = {}) {
      await reconcileUnknownTasks(input);
      return runMissionTaskGraph({
        ...input,
        store: input.store,
        executeTask,
        verifyTask,
        authorizeTask: authorize,
        resolveExecutionBinding: ({ task }) => {
          const runner = resolveRunner(task);
          if (runner) return {
            schema: 'nyaninja/executor-binding/v1',
            kind: 'runner-bridge',
            id: runner.binding.id,
            version: runner.binding.version,
            capability: { id: runner.binding.capabilityId, version: runner.binding.capabilityVersion },
            worker: runner.worker ? { id: runner.worker.id, version: runner.worker.version } : null,
            verifierBinding: typeof verifyTask.bindingFor === 'function' ? verifyTask.bindingFor(task) : null
          };
          const { binding, tool, worker } = resolveTool(task);
          return {
            schema: 'nyaninja/executor-binding/v1',
            kind: 'tool-registry-binding',
            id: tool.name,
            version: tool.version,
            capability: { id: binding.capabilityId, version: binding.capabilityVersion },
            worker: worker ? { id: worker.id, version: worker.version } : null,
            verifierBinding: typeof verifyTask.bindingFor === 'function' ? verifyTask.bindingFor(task) : null,
            binding: {
              permissions: [...binding.permissions].sort(),
              toolCapabilities: [...binding.toolCapabilities].sort()
            },
            toolContractDigest: digest({
              inputSchema: tool.inputSchema ?? null,
              outputSchema: tool.outputSchema ?? null,
              risk: tool.risk,
              effects: [...tool.effects].sort(),
              capabilities: [...tool.capabilities].sort()
            })
          };
        },
        ...(now ? { now } : {}),
        ownerId: input.ownerId ?? ownerId
      });
    }
  });
}
