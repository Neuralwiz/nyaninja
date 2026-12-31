import { verifyCompiledMissionPlan } from './mission-task-graph.mjs';
import { createHash } from 'node:crypto';
import { canonicalJson } from './journal.mjs';

import { validateToolArguments } from './tool-registry.mjs';
import { createReobservableTaskCheck } from './mission-task-dispatcher.mjs';
import { createRemoteDurableObjectMissionTaskStore, reopenSafeMissionTasks } from './mission-task-scheduler.mjs';
import { createEvidenceLedger } from './evidence-ledger.mjs';
import { boundTaskArtifactDigest } from './requirement-coverage.mjs';
import { createProductGenomeSnapshot, appendProductGenomeSnapshot } from './product-genome.mjs';
import { inspectProjectIntelligence } from './project-intelligence.mjs';
import { inspectProductExperience } from './product-experience-intelligence.mjs';
import { validateAdaptiveExperiment, appendAdaptiveExperimentProposal } from './adaptive-experiment-contract.mjs';
import {
  COMPOSITE_DELIVERY_VERIFICATION_NAME,
  composeCompositeDeliveryManifest,
  evaluateCompositeDeliveryManifest,
  journalPhysicalArtifactDigest,
  resolveCompositeDeliveryRevision
} from './composite-delivery-manifest.mjs';

const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const fail = code => { throw new Error(code); };
/** Read current workspace-backed source profiles; never synthesize a profile from model text. */
async function inspectMissionProjectProfiles(coordinator) {
  if (typeof coordinator?.listWorkspaceFiles !== 'function' ||
      typeof coordinator?.readWorkspaceFile !== 'function') {
    return { projectProfile: null, experienceProfile: null, status: 'workspace_inventory_unavailable' };
  }
  const files = await coordinator.listWorkspaceFiles();
  if (!Array.isArray(files)) throw new Error('PRODUCT_GENOME_WORKSPACE_INVENTORY_INVALID');
  const readFile = input => coordinator.readWorkspaceFile(input);
  const [projectProfile, experienceProfile] = await Promise.all([
    inspectProjectIntelligence({ files, readFile }),
    inspectProductExperience({ files, readFile })
  ]);
  return { projectProfile, experienceProfile, status: 'inspected_from_current_workspace' };
}

/** Reopen interrupted tasks that cannot have committed a side effect, before the dispatch gate reads them. */
export async function reopenInterruptedMissionTasks({
  coordinator, registry, bindings, projectId, missionId, missionFence = null, journal = null
} = {}) {
  if (typeof coordinator?.reopenMissionTask !== 'function' || typeof coordinator?.getMission !== 'function') return [];
  const mission = await coordinator.getMission({ projectId, missionId });
  if (!['planned', 'executing'].includes(mission?.state) ||
      !verifyCompiledMissionPlan(mission.compiledPlan, { projectId, missionId }) ||
      mission.planDigest !== mission.compiledPlan.planDigest) return [];
  const planDigest = mission.planDigest;
  return reopenSafeMissionTasks({
    compiledPlan: mission.compiledPlan,
    store: createRemoteDurableObjectMissionTaskStore({ coordinator }),
    isReobservableTask: createReobservableTaskCheck({ registry, bindings }),
    missionFence,
    onReopened: async event => {
      await journal?.append?.({
        kind: 'mission', name: event.type, status: 'running',
        input: { missionId, projectId, planDigest, taskId: event.taskId, ...(event.claimId ? { claimId: event.claimId } : {}) },
        output: { reason: event.reason }
      });
    }
  });
}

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
  const alreadyCommittedHint = current => ({
    created: false,
    status: 'already_committed',
    reason: 'MISSION_PLAN_ALREADY_COMMITTED',
    missionId, projectId,
    planDigest: current.planDigest,
    taskCount: current.compiledPlan.tasks.length,
    state: current.state,
    next: ['mission_execute_committed', 'mission_laboratory_checkout', 'mission_laboratory_inspect', 'mission_laboratory_verify'],
    hint: 'A plan is already committed for this mission. Call mission_execute_committed or a committed mission_laboratory_* tool, or extend the committed plan. Do not retry mission_commit_plan for the same run.'
  });
  if (typeof coordinator.getMission === 'function') {
    const current = await coordinator.getMission({ projectId, missionId });
    if (isRecord(current?.compiledPlan) && typeof current.planDigest === 'string' &&
        current.compiledPlan.planDigest === current.planDigest &&
        ['planned', 'executing', 'verifying'].includes(current.state)) {
      return alreadyCommittedHint(current);
    }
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
  let committed;
  try {
    committed = await coordinator.appendMissionEvent({
      projectId, missionId, type: 'mission.plan_committed',
      actor: { kind: 'operator', id: actorId },
      correlationId: missionId, causationId: runId,
      idempotencyKey: 'chat-plan:' + runId,
      payload: { plan }
    });
  } catch (error) {
    if (String(error?.message ?? '') === 'MISSION_IDEMPOTENCY_CONFLICT' &&
        typeof coordinator.getMission === 'function') {
      const current = await coordinator.getMission({ projectId, missionId });
      if (isRecord(current?.compiledPlan) && typeof current.planDigest === 'string' &&
          current.compiledPlan.planDigest === current.planDigest) {
        return alreadyCommittedHint(current);
      }
    }
    throw error;
  }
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

  return async ({ task, result, resultDigest, missionId, projectId, planDigest, claimId, signal }) => {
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
      idempotencyKey: 'verify_' + createHash('sha256').update(canonicalJson({
        projectId, missionId, planDigest, taskId: task.id, resultDigest
      })).digest('hex').slice(0, 40),
      missionId, projectId, planDigest,
      taskId: task.id,
      ...(typeof claimId === 'string' && claimId.trim() ? { claimId } : {}),
      capability: structuredClone(task.capability)
    });
    if (!isRecord(output) || !['passed', 'failed', 'not_run'].includes(output.status) ||
        output.resultDigest !== resultDigest) return notRun('MISSION_VERIFIER_OUTPUT_INVALID');
    if (tool.outputSchema) {
      const outputValidation = validateToolArguments(tool.outputSchema, output);
      if (!outputValidation.ok) return notRun('MISSION_VERIFIER_OUTPUT_CONTRACT_INVALID');
    }
    const evaluatorDigest = createHash('sha256').update(canonicalJson({
      toolName: binding.toolName,
      toolVersion: binding.toolVersion,
      toolCapabilities: [...binding.toolCapabilities].sort()
    })).digest('hex');
    return { ...output, evaluatorDigest };
  };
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
    if (!tool || tool.availability !== true) return { tool: null, reason: 'MISSION_TOOL_BINDING_UNAVAILABLE' };
    const riskRank = { read: 0, write: 1, external: 2 };
    if (!Object.hasOwn(riskRank, task?.risk) || !Object.hasOwn(riskRank, tool.risk) ||
        riskRank[tool.risk] > riskRank[task.risk]) {
      return { tool: null, reason: 'MISSION_TOOL_RISK_EXCEEDS_TASK' };
    }
    if (typeof binding.toolVersion === 'string' && binding.toolVersion.trim() &&
        tool.version !== binding.toolVersion) {
      return { tool: null, reason: 'MISSION_TOOL_VERSION_MISMATCH' };
    }
    const toolCapabilities = Array.isArray(tool.capabilities) ? tool.capabilities : [];
    if (Array.isArray(binding.toolCapabilities) &&
        (toolCapabilities.length !== binding.toolCapabilities.length ||
         toolCapabilities.some(capability => !binding.toolCapabilities.includes(capability)))) {
      return { tool: null, reason: 'MISSION_TOOL_CAPABILITY_BINDING_MISMATCH' };
    }
    return { tool, binding };
  };

  const authorizeTask = async ({ task, missionId, projectId, planDigest } = {}) => {
    const resolved = resolve(task);
    const tool = resolved.tool;
    if (!tool) return { allowed: false, approved: false, reason: resolved.reason };
    const args = task.context?.toolArguments ?? {};
    const decision = await authorizeTool({
      tool, arguments: structuredClone(args), task: structuredClone(task),
      missionId, projectId, planDigest
    });
    if (!decision?.allowed) return decision ?? { allowed: false, approved: false, reason: 'TASK_POLICY_DENIED' };
    const requiresOwnerApproval = task.requiresApproval === true ||
      tool.approvalPolicy === 'always' || tool.risk === 'external' ||
      tool.effects?.includes('network.write') || tool.effects?.includes('workspace.delete') ||
      tool.effects?.includes('project.asset.delete');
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
    const resolved = resolve(task);
    if (!resolved.tool || resolved.tool.name !== toolName || resolved.tool.version !== toolVersion) {
      fail(resolved.reason === 'MISSION_TOOL_BINDING_UNAVAILABLE'
        ? 'COMMANDER_APPROVAL_TOOL_BINDING_UNAVAILABLE' : 'COMMANDER_APPROVAL_TOOL_BINDING_CHANGED');
    }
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
export function createCommanderMissionBridge({ coordinator, runtime, registry, bindings,
  authorizeTask, verifyTask, consumeApproval = null, ownerId = 'commander',
  adaptiveExperimentBindings = [], adaptiveExperimentMaxSteps = 32,
  adaptiveExperimentMaxDurationMs = 180_000 } = {}) {
  if (typeof coordinator?.getMission !== 'function' ||
      typeof coordinator?.appendMissionEvent !== 'function') fail('COMMANDER_COORDINATOR_REQUIRED');
  if (typeof runtime?.runMissionTaskGraph !== 'function') fail('COMMANDER_RUNTIME_REQUIRED');
  if (typeof registry?.get !== 'function') fail('COMMANDER_TOOL_REGISTRY_REQUIRED');
  if (!Array.isArray(bindings) || bindings.length === 0) fail('COMMANDER_TOOL_BINDINGS_REQUIRED');
  if (typeof authorizeTask !== 'function' || typeof verifyTask !== 'function') fail('COMMANDER_TASK_ADAPTERS_REQUIRED');
  if (!Array.isArray(adaptiveExperimentBindings) || adaptiveExperimentBindings.length > 64 ||
      !Number.isSafeInteger(adaptiveExperimentMaxSteps) || adaptiveExperimentMaxSteps < 1 || adaptiveExperimentMaxSteps > 64 ||
      !Number.isSafeInteger(adaptiveExperimentMaxDurationMs) || adaptiveExperimentMaxDurationMs < 1 ||
      adaptiveExperimentMaxDurationMs > 900_000) fail('COMMANDER_ADAPTIVE_EXPERIMENT_CONFIG_INVALID');
  const adaptiveBindingsByCapability = new Map();
  const ambiguousAdaptiveCapabilities = new Set();
  for (const binding of adaptiveExperimentBindings) {
    if (!isRecord(binding) || !/^[a-z][a-z0-9._:-]{1,95}$/.test(binding.capabilityId ?? '') ||
        typeof binding.capabilityVersion !== 'string' || !binding.capabilityVersion.trim() ||
        typeof binding.toolName !== 'string' || !binding.toolName.trim() ||
        typeof binding.toolVersion !== 'string' || !binding.toolVersion.trim() ||
        typeof binding.verifierToolName !== 'string' || !binding.verifierToolName.trim() ||
        typeof binding.verifierToolVersion !== 'string' || !binding.verifierToolVersion.trim()) {
      fail('COMMANDER_ADAPTIVE_EXPERIMENT_BINDING_INVALID');
    }
    const tool = registry.get(binding.toolName);
    const verifierTool = registry.get(binding.verifierToolName);
    if (!tool || tool.availability !== true || tool.version !== binding.toolVersion ||
        !tool.inputSchema || typeof tool.inputSchema !== 'object' ||
        !verifierTool || verifierTool.availability !== true || verifierTool.name === tool.name ||
        verifierTool.risk !== 'read' || verifierTool.approvalPolicy === 'always' ||
        verifierTool.version !== binding.verifierToolVersion) {
      fail('COMMANDER_ADAPTIVE_EXPERIMENT_BINDING_UNAVAILABLE');
    }
    if (ambiguousAdaptiveCapabilities.has(binding.capabilityId)) continue;
    if (adaptiveBindingsByCapability.has(binding.capabilityId)) {
      adaptiveBindingsByCapability.delete(binding.capabilityId);
      ambiguousAdaptiveCapabilities.add(binding.capabilityId);
      continue;
    }
    adaptiveBindingsByCapability.set(binding.capabilityId, Object.freeze({
      capabilityId: binding.capabilityId,
      capabilityVersion: binding.capabilityVersion,
      toolName: tool.name,
      toolVersion: tool.version,
      verifierToolName: verifierTool.name,
      verifierToolVersion: verifierTool.version
    }));
  }
  const append = ({ projectId, missionId, type, payload, idempotencyKey, causationId }) =>
    coordinator.appendMissionEvent({
      projectId, missionId, type,
      actor: { kind: 'operator', id: ownerId },
      correlationId: missionId,
      causationId: causationId ?? missionId,
      idempotencyKey,
      payload
    });

  const toolNameForTask = task => {
    const binding = bindings.find(item =>
      item?.capabilityId === task?.capability?.id &&
      item?.capabilityVersion === task?.capability?.version);
    return typeof binding?.toolName === 'string' ? binding.toolName : null;
  };

  const taskRevisionOf = state => {
    const value = state?.result?.commitSha ?? state?.revision ?? state?.result?.revision ?? state?.result?.workspaceRevision;
    if (Number.isSafeInteger(value) && value >= 0) return String(value);
    return typeof value === 'string' && value.trim() ? value.trim().slice(0, 64) : null;
  };

  async function recordVerifiedTaskStageEvidence({ compiledPlan, taskStates, projectId, missionId }) {
    if (!runtime.journal || typeof runtime.journal.append !== 'function') return;
    for (const task of compiledPlan.tasks) {
      const state = taskStates?.[task.id];
      const artifactDigest = boundTaskArtifactDigest(state?.result);
      const revision = taskRevisionOf(state);
      const toolName = toolNameForTask(task);
      if (state?.status !== 'completed' || state.verification?.status !== 'passed' ||
          !/^[a-f0-9]{64}$/.test(artifactDigest ?? '') || !revision || !toolName) {
        continue;
      }
      const alreadyTool = runtime.journal.entries.some(entry =>
        entry?.kind === 'tool' && entry.name === toolName &&
        (entry.output?.artifactDigest === artifactDigest || entry.output?.sha256 === artifactDigest) &&
        taskRevisionOf({ result: entry.output, revision: entry.output?.revision }) === revision);
      if (!alreadyTool) {
        await runtime.journal.append({
          kind: 'tool',
          name: toolName,
          status: 'ok',
          input: {
            taskId: task.id, planDigest: compiledPlan.planDigest, projectId, missionId,
            ...(typeof state.result?.path === 'string' ? { path: state.result.path } : {})
          },
          output: {
            ...state.result,
            artifactDigest,
            sha256: state.result?.sha256 ?? artifactDigest,
            revision,
            workspaceRevision: state.result?.workspaceRevision ?? revision
          }
        });
      }
      const alreadyRuntime = runtime.journal.entries.some(entry =>
        entry?.kind === 'evidence' && entry.input?.evidence?.kind === 'runtime' &&
        entry.input?.evidence?.digests?.artifact === artifactDigest &&
        String(entry.output?.revision ?? entry.input?.evidence?.revision ?? '') === revision);
      if (!alreadyRuntime) {
        await runtime.journal.append({
          kind: 'evidence',
          name: 'runnable',
          status: 'passed',
          input: {
            evidence: {
              schema: 'nyaninja/evidence/v1',
              evidenceId: 'ev_runtime_' + createHash('sha256').update(canonicalJson({
                projectId, missionId, planDigest: compiledPlan.planDigest, taskId: task.id, artifactDigest, revision
              })).digest('hex').slice(0, 40),
              runId: runtime.runId, projectId, missionId, status: 'passed', kind: 'runtime',
              subject: { type: 'artifact', id: artifactDigest },
              revision,
              digests: {
                artifact: artifactDigest,
                evaluator: state.verification?.evaluatorDigest ?? artifactDigest
              }
            }
          },
          output: { status: 'passed', artifactDigest, revision, verifier: state.verification?.verifier ?? null }
        });
      }
      const alreadyVerified = runtime.journal.entries.some(entry =>
        entry?.kind === 'verification' && entry.name === 'independent.artifact' &&
        entry.output?.artifactDigest === artifactDigest &&
        String(entry.output?.revision ?? '') === revision);
      if (!alreadyVerified) {
        await runtime.journal.append({
          kind: 'verification',
          name: 'independent.artifact',
          status: 'passed',
          input: {
            artifactDigest, revision, planDigest: compiledPlan.planDigest,
            taskId: task.id, projectId, missionId
          },
          output: {
            status: 'passed',
            resultDigest: artifactDigest,
            artifactDigest,
            revision,
            verifier: state.verification?.verifier ?? 'mission-task-verifier',
            evaluatorDigest: state.verification?.evaluatorDigest ?? null
          }
        });
      }
    }
  }

  async function settleCompositeDelivery({
    compiledPlan, taskStates, requirementContract, projectId, missionId, completeMission = false
  }) {
    if (!isRecord(taskStates) || !runtime.journal || typeof runtime.journal.append !== 'function') {
      return { ok: false, reason: 'COMPOSITE_DELIVERY_CONTEXT_UNAVAILABLE' };
    }
    await recordVerifiedTaskStageEvidence({ compiledPlan, taskStates, projectId, missionId });
    const revisionContract = resolveCompositeDeliveryRevision({
      revisionApplicability: compiledPlan?.revisionApplicability ?? requirementContract?.revisionApplicability ?? 'required',
      taskStates, compiledPlan
    });
    const composed = composeCompositeDeliveryManifest({
      compiledPlan, taskStates, requirementContract: requirementContract ?? null,
      finalArtifactDigest: journalPhysicalArtifactDigest(runtime.journal.entries)
    });
    const evaluated = composed.ok && revisionContract.status === 'ok'
      ? evaluateCompositeDeliveryManifest(composed.manifest, {
        compiledPlan, taskStates,
        requirementContract: requirementContract ?? null,
        journalEntries: runtime.journal.entries,
        projectId, missionId, planDigest: compiledPlan.planDigest,
        revision: revisionContract.revision,
        revisionApplicability: revisionContract.applicability
      })
      : { status: revisionContract.status !== 'ok' ? revisionContract.status : 'not_run',
        reason: composed.ok ? revisionContract.reason : composed.reason };
    if (evaluated.status !== 'passed') {
      return { ok: false, reason: evaluated.reason ?? 'COMPOSITE_DELIVERY_NOT_PASSED', evaluated };
    }
    const already = runtime.journal.entries.some(entry =>
      entry?.kind === 'verification' && entry.name === COMPOSITE_DELIVERY_VERIFICATION_NAME &&
      entry.output?.resultDigest === composed.manifest.digest);
    if (!already) {
      await runtime.journal.append({
        kind: 'verification',
        name: COMPOSITE_DELIVERY_VERIFICATION_NAME,
        status: 'passed',
        input: {
          planDigest: compiledPlan.planDigest,
          requirementDigest: composed.manifest.requirementDigest,
          requiredTaskIds: composed.manifest.requiredTaskIds
        },
        output: {
          status: 'passed',
          resultDigest: composed.manifest.digest,
          deliveryDigest: composed.manifest.finalArtifactDigest,
          finalArtifactDigest: composed.manifest.finalArtifactDigest,
          evaluator: evaluated.evaluator,
          manifest: composed.manifest
        }
      });
    }
    if (completeMission) {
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
    return { ok: true, deliveryDigest: composed.manifest.finalArtifactDigest, evaluated };
  }

  return Object.freeze({

    async proposeAdaptiveExperiment({ projectId, missionId, missionFence, candidate } = {}) {
      if (typeof projectId !== 'string' || !projectId.trim() ||
          typeof missionId !== 'string' || !missionId.trim() ||
          !isRecord(missionFence) || !isRecord(candidate)) {
        fail('COMMANDER_ADAPTIVE_EXPERIMENT_INPUT_INVALID');
      }
      if (typeof coordinator.assertMissionRunFence !== 'function') {
        return { status: 'blocked', reason: 'COMMANDER_MISSION_FENCE_UNAVAILABLE', missionId, projectId };
      }
      const journal = runtime.journal;
      if (!journal || typeof journal.append !== 'function' ||
          typeof journal.verify !== 'function' || !Array.isArray(journal.entries) ||
          typeof runtime.runId !== 'string' || runtime.runId !== missionFence.runId ||
          journal.runId !== runtime.runId || journal.missionId !== missionId ||
          journal.attemptId !== missionFence.attemptId ||
          missionFence.projectId !== projectId || missionFence.missionId !== missionId) {
        return { status: 'blocked', reason: 'COMMANDER_EXPERIMENT_JOURNAL_OR_FENCE_UNAVAILABLE', missionId, projectId };
      }
      await coordinator.assertMissionRunFence(missionFence);
      const mission = await coordinator.getMission({ projectId, missionId });
      if (!isRecord(mission) || mission.projectId !== projectId || mission.missionId !== missionId) {
        fail('COMMANDER_MISSION_NOT_FOUND');
      }
      if (!verifyCompiledMissionPlan(mission.compiledPlan, { projectId, missionId }) ||
          mission.planDigest !== mission.compiledPlan.planDigest ||
          missionFence.missionId !== missionId) {
        return { status: 'blocked', reason: 'COMMANDER_EXPERIMENT_COMMITTED_PLAN_UNAVAILABLE', missionId, projectId };
      }
      if (!mission.requirementContract) {
        return { status: 'blocked', reason: 'COMMANDER_EXPERIMENT_REQUIREMENT_CONTRACT_UNAVAILABLE', missionId, projectId };
      }
      if (!await journal.verify()) fail('COMMANDER_EXPERIMENT_JOURNAL_INTEGRITY_FAILED');

      const profiles = await inspectMissionProjectProfiles(coordinator);
      const snapshot = await createProductGenomeSnapshot({
        missionId, planDigest: mission.planDigest,
        requirementContract: mission.requirementContract,
        projectProfile: profiles.projectProfile,
        experienceProfile: profiles.experienceProfile,
        journals: [journal]
      });
      const { productGenomeDigest: suppliedGenomeDigest, ...candidateBody } = candidate;
      if (suppliedGenomeDigest !== undefined && suppliedGenomeDigest !== snapshot.genomeDigest) {
        return { status: 'blocked', reason: 'COMMANDER_EXPERIMENT_PRODUCT_GENOME_STALE', missionId, projectId };
      }
      const fence = {
        missionId, runId: missionFence.runId, attemptId: missionFence.attemptId,
        generation: missionFence.generation, planDigest: mission.planDigest,
        productGenomeDigest: snapshot.genomeDigest
      };
      const validated = validateAdaptiveExperiment({
        ...candidateBody, productGenomeDigest: snapshot.genomeDigest
      }, {
        expectedFence: fence,
        allowedCapabilities: [...adaptiveBindingsByCapability.keys()],
        maxSteps: adaptiveExperimentMaxSteps,
        maxDurationMs: adaptiveExperimentMaxDurationMs
      });

      const usedBindings = new Map();
      for (const step of validated.steps) {
        const binding = adaptiveBindingsByCapability.get(step.capability);
        const tool = binding ? registry.get(binding.toolName) : null;
        if (!binding || !tool || tool.availability !== true || tool.version !== binding.toolVersion) {
          fail('COMMANDER_ADAPTIVE_EXPERIMENT_BINDING_STALE');
        }
        const checked = validateToolArguments(tool.inputSchema, step.input);
        if (!checked.ok) fail('COMMANDER_ADAPTIVE_EXPERIMENT_TOOL_INPUT_INVALID');
        usedBindings.set(binding.capabilityId, binding);
      }
      const adapterBindings = [...usedBindings.values()].sort((a, b) => a.capabilityId.localeCompare(b.capabilityId));
      const proposalKey = createHash('sha256').update(canonicalJson({
        projectId, missionId, runId: missionFence.runId, attemptId: missionFence.attemptId,
        generation: missionFence.generation, planDigest: mission.planDigest,
        productGenomeDigest: snapshot.genomeDigest, adapterBindings, candidate: candidateBody
      })).digest('hex');
      const priorProposal = journal.entries.find(entry =>
        entry?.name === 'adaptive_experiment.proposed' &&
        entry.input?.proposalKey === proposalKey);
      const appendProposalMissionEvent = async ({ proposalReceiptHash, contractDigest, stepCount }) =>
        append({
          projectId, missionId, type: 'mission.experiment_proposed',
          idempotencyKey: 'adaptive-experiment:' + proposalKey,
          causationId: proposalReceiptHash,
          payload: {
            proposalReceiptHash, contractDigest,
            productGenomeDigest: snapshot.genomeDigest,
            planDigest: mission.planDigest,
            runId: missionFence.runId, attemptId: missionFence.attemptId,
            generation: missionFence.generation, stepCount,
            executionStatus: 'not_run'
          }
        });
      if (priorProposal) {
        const priorGenome = journal.entries.find(entry =>
          entry?.name === 'product.genome_snapshot' &&
          entry.input?.genomeDigest === snapshot.genomeDigest);
        await appendProposalMissionEvent({
          proposalReceiptHash: priorProposal.hash,
          contractDigest: priorProposal.input.contractDigest,
          stepCount: priorProposal.input.stepCount
        });
        return {
          status: 'proposed', duplicate: true, missionId, projectId,
          planDigest: mission.planDigest, productGenomeDigest: snapshot.genomeDigest,
          contractDigest: priorProposal.input.contractDigest,
          genomeReceipt: priorGenome?.hash ?? null,
          proposalReceipt: priorProposal.hash,
          stepCount: priorProposal.input.stepCount,
          executionStatus: 'not_run'
        };
      }

      await coordinator.assertMissionRunFence(missionFence);
      const existingSnapshot = journal.entries.find(entry =>
        entry?.name === 'product.genome_snapshot' &&
        entry.input?.genomeDigest === snapshot.genomeDigest);
      const genomeReceipt = existingSnapshot ?? await appendProductGenomeSnapshot(journal, snapshot, {
        missionId, planDigest: mission.planDigest, runId: runtime.runId
      });
      const proposalReceipt = await appendAdaptiveExperimentProposal(
        journal, validated, fence, { proposalKey, adapterBindings }
      );
      await appendProposalMissionEvent({
        proposalReceiptHash: proposalReceipt.hash,
        contractDigest: validated.digest,
        stepCount: validated.stepCount
      });
      return {
        status: 'proposed', missionId, projectId, planDigest: mission.planDigest,
        productGenomeDigest: snapshot.genomeDigest, contractDigest: validated.digest,
        genomeReceipt: genomeReceipt.hash, proposalReceipt: proposalReceipt.hash,
        stepCount: validated.stepCount, executionStatus: 'not_run',
        profileStatus: profiles.status
      };
    },

    async executeCommitted({ projectId, missionId, signal = null, onEvent = null, missionFence = null,
      maxRunMs, taskTimeoutMs } = {}) {
      if (typeof projectId !== 'string' || !projectId.trim() ||
          typeof missionId !== 'string' || !missionId.trim()) fail('COMMANDER_MISSION_IDENTITY_REQUIRED');
      if (typeof coordinator.assertMissionRunFence === 'function') {
        if (!missionFence || missionFence.missionId !== missionId ||
            typeof missionFence.runId !== 'string' || typeof missionFence.attemptId !== 'string' ||
            !Number.isSafeInteger(missionFence.generation)) fail('COMMANDER_MISSION_RUN_FENCE_REQUIRED');
        await coordinator.assertMissionRunFence(missionFence);
      }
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
        const decision = await authorizeTask(input);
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
        ['mission.task_claim_unavailable', 'task_claim_unavailable']
      ]);
      const forwardTaskEvent = async event => {
        const activity = taskActivityTypes.get(event?.type);
        if (activity) {
          let claimId = typeof event.claimId === 'string' && event.claimId.trim() ? event.claimId : null;
          if (!claimId && activity === 'task_completed' && typeof coordinator.getMissionTaskStates === 'function') {
            const states = await coordinator.getMissionTaskStates({
              projectId, missionId, planDigest: compiledPlan.planDigest
            });
            claimId = typeof states?.[event.taskId]?.claimId === 'string' ? states[event.taskId].claimId : null;
          }
          const payload = {
            taskId: event.taskId,
            activity,
            planDigest: compiledPlan.planDigest,
            ...(claimId ? { claimId } : {}),
            ...(event.runnerJobId ? { runnerJobId: event.runnerJobId } : {}),
            ...(event.resultDigest ? { resultDigest: event.resultDigest } : {}),
            ...(event.verification ? { verificationStatus: event.verification } : {}),
            ...(event.reason ? { reason: String(event.reason).slice(0, 240) } : {}),
            ...(typeof event.observedError === 'string' && event.observedError.trim()
              ? { observedError: event.observedError.trim().slice(0, 120) } : {}),
            ...(Array.isArray(event.argumentNames) ? { argumentNames: event.argumentNames.filter(name => typeof name === 'string').slice(0, 16) } : {}),
            ...(typeof event.validationCode === 'string' ? { validationCode: event.validationCode.slice(0, 64) } : {}),
            ...(typeof event.validationPath === 'string' ? { validationPath: event.validationPath.slice(0, 120) } : {}),
            ...(typeof event.taskState === 'string' ? { taskState: event.taskState.slice(0, 48) } : {})
          };
          const claimKey = payload.claimId ?? 'unclaimed';
          const detailKey = payload.reason ?? payload.runnerJobId ?? payload.resultDigest ?? 'state';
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
        goal: typeof mission.goal === 'string' ? mission.goal : '',
        planDigest: compiledPlan.planDigest,
        toolRegistry: registry,
        missionToolBindings: bindings,
        authorizeTask: authorizeAndCaptureApproval,
        verifyTask,
        consumeApproval,
        ownerId,
        missionFence,
        ...(typeof coordinator.assertMissionRunFence === 'function' ? {
          assertMissionRunFence: () => coordinator.assertMissionRunFence(missionFence)
        } : {}),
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
            const artifactDigest = boundTaskArtifactDigest(state?.result);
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

      let deliveryDigest = null;
      if (result?.status === 'completed') {
        const settled = await settleCompositeDelivery({
          compiledPlan, taskStates: result.taskStates,
          requirementContract: mission.requirementContract ?? null,
          projectId, missionId, completeMission: false
        });
        if (!settled.ok) {
          return {
            ...result, status: 'blocked', reason: settled.reason ?? 'COMPOSITE_DELIVERY_NOT_PASSED',
            missionId, projectId, planDigest: compiledPlan.planDigest, requirementEvidenceRecorded
          };
        }
        deliveryDigest = settled.deliveryDigest;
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
        ...(requirementEvidenceRecorded ? { requirementEvidenceRecorded } : {}),
        ...(deliveryDigest ? { deliveryDigest } : {}) };
    },

    async settleVerifiedDelivery({ projectId, missionId, taskStates = null, compiledPlan = null } = {}) {
      const mission = await coordinator.getMission({ projectId, missionId });
      const plan = compiledPlan ?? mission?.compiledPlan;
      if (!mission || !verifyCompiledMissionPlan(plan, { projectId, missionId })) {
        return { ok: false, reason: 'COMMANDER_COMMITTED_PLAN_INVALID' };
      }
      const states = taskStates ?? (typeof coordinator.getMissionTaskStates === 'function'
        ? await coordinator.getMissionTaskStates({ projectId, missionId, planDigest: plan.planDigest })
        : null);
      if (!isRecord(states) || !plan.tasks.every(task =>
        states[task.id]?.status === 'completed' && states[task.id]?.verification?.status === 'passed')) {
        return { ok: false, reason: 'COMPOSITE_DELIVERY_REQUIRED_TASK_INCOMPLETE' };
      }
      if (mission.requirementContract != null) {
        const contract = mission.requirementContract;
        const ledger = createEvidenceLedger({ journal: runtime.journal });
        for (const task of plan.tasks) {
          const requirementIds = task.requirementIds ?? [];
          if (!requirementIds.length) continue;
          const state = states[task.id];
          const artifactDigest = boundTaskArtifactDigest(state?.result);
          const evaluatorDigest = state?.verification?.evaluatorDigest;
          if (!/^[a-f0-9]{64}$/.test(artifactDigest ?? '') || !/^[a-f0-9]{64}$/.test(evaluatorDigest ?? '')) {
            return { ok: false, reason: 'MISSION_REQUIREMENT_TASK_EVIDENCE_INCOMPLETE' };
          }
          for (const requirementId of requirementIds) {
            const evidenceId = 'ev_' + createHash('sha256').update(canonicalJson({
              projectId, missionId, planDigest: plan.planDigest, taskId: task.id,
              requirementId, sourceDigest: contract.sourceDigest, resultDigest: state.resultDigest,
              artifactDigest, evaluatorDigest
            })).digest('hex').slice(0, 48);
            const exists = runtime.journal.entries.some(candidate =>
              candidate?.kind === 'evidence' && candidate.input?.evidence?.evidenceId === evidenceId);
            if (!exists) {
              await ledger.append({
                evidenceId, runId: runtime.runId, projectId, missionId,
                kind: 'test', status: 'passed',
                subjectType: 'requirement', subjectId: requirementId,
                sourceDigest: contract.sourceDigest, artifactDigest, evaluatorDigest,
                references: [
                  { kind: 'mission_plan', id: plan.planDigest, digest: plan.planDigest },
                  { kind: 'mission_task', id: task.id, digest: state.resultDigest }
                ]
              });
            }
          }
        }
      }
      return settleCompositeDelivery({
        compiledPlan: plan, taskStates: states,
        requirementContract: mission.requirementContract ?? null,
        projectId, missionId, completeMission: true
      });
    }
  });
}

/**
 * Re-run the independent verifier against stored task results. A later workspace
 * change invalidates a previous pass without replaying the original side effect.
 */
export async function revalidateCommittedMissionEvidence({
  coordinator, verifyTask, journal, projectId, missionId, signal = null
} = {}) {
  if (typeof coordinator?.getMission !== 'function' ||
      typeof coordinator?.getMissionTaskStates !== 'function') {
    fail('COMMANDER_COORDINATOR_REQUIRED');
  }
  if (typeof verifyTask !== 'function') fail('COMMANDER_TASK_ADAPTERS_REQUIRED');
  if (typeof journal?.append !== 'function') fail('COMMANDER_JOURNAL_REQUIRED');
  if (typeof projectId !== 'string' || !projectId.trim() ||
      typeof missionId !== 'string' || !missionId.trim()) fail('COMMANDER_MISSION_IDENTITY_REQUIRED');

  const mission = await coordinator.getMission({ projectId, missionId });
  const compiledPlan = mission?.compiledPlan;
  if (!isRecord(mission) || !verifyCompiledMissionPlan(compiledPlan, { projectId, missionId }) ||
      mission.planDigest !== compiledPlan.planDigest) {
    return [];
  }
  const states = await coordinator.getMissionTaskStates({
    projectId, missionId, planDigest: compiledPlan.planDigest
  });
  if (!isRecord(states)) fail('MISSION_TASK_STORE_STATE_INVALID');

  const receipts = [];
  for (const task of compiledPlan.tasks) {
    const state = states[task.id];
    if (state?.status !== 'completed' || !isRecord(state.result) ||
        typeof state.resultDigest !== 'string' || !/^[a-f0-9]{64}$/.test(state.resultDigest)) {
      continue;
    }
    const verification = await verifyTask({
      task: structuredClone(task),
      result: structuredClone(state.result),
      resultDigest: state.resultDigest,
      missionId, projectId, planDigest: compiledPlan.planDigest, signal,
      ...(typeof state.claimId === 'string' ? { claimId: state.claimId } : {})
    });
    const nextStatus = ['passed', 'failed', 'not_run'].includes(verification?.status)
      ? verification.status : 'not_run';
    if (state.verification?.status === nextStatus && nextStatus === 'passed') continue;
    if (state.verification?.status === nextStatus && nextStatus !== 'passed' &&
        state.verification?.resultDigest === state.resultDigest) continue;
    receipts.push(await journal.append({
      kind: 'mission',
      name: 'mission.task_reverified',
      status: nextStatus === 'failed' ? 'failed' : nextStatus === 'passed' ? 'completed' : 'not_run',
      input: {
        taskId: task.id, planDigest: compiledPlan.planDigest, projectId, missionId
      },
      output: {
        verification: nextStatus,
        resultDigest: state.resultDigest,
        reason: typeof verification?.reason === 'string' ? verification.reason.slice(0, 120) : 'WORKSPACE_EVIDENCE_REVALIDATED'
      }
    }));
  }
  return receipts;
}
