/**
 * Ordinary-chat Laboratory dispatch through the existing Mission plan,
 * scheduler claim and independent verifier. Direct chat calls never invent
 * taskId/claimId; the scheduler allocates the claim after a committed task exists.
 */
import { canonicalJson } from '../core/journal.mjs';
import { sanitizeObservedTaskError } from '../core/mission-task-scheduler.mjs';
import { validateToolArguments } from '../core/tool-registry.mjs';
import { LABORATORY_MISSION_TOOL_BINDINGS } from './mission-laboratory-bindings.mjs';
import { authorizeLaboratoryCheckoutWrite, WRITE_POLICY_SCHEMA } from '../policy/write-scope.mjs';

const TASK_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const LABORATORY_TOOLS = new Map(LABORATORY_MISSION_TOOL_BINDINGS.map(binding => [binding.toolName, binding]));

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

export function hasCommittedLaboratoryIdentity(context = {}) {
  return typeof context?.taskId === 'string' && TASK_ID.test(context.taskId) &&
    typeof context?.claimId === 'string' && TASK_ID.test(context.claimId);
}

const SHA1 = /^[a-f0-9]{40}$/;
const SHA256 = /^[a-f0-9]{64}$/;
const TEST_FILE = /(?:^|[\s"'=])((?:test|tests)\/[A-Za-z0-9._/-]+\.test\.mjs)/g;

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

export function parsePatchWritePaths(content) {
  if (typeof content !== 'string' || !content.trim()) return [];
  const paths = [];
  for (const match of content.matchAll(/^diff --git a\/(.+?) b\/(.+)$/gm)) {
    const path = String(match[2] || match[1] || '').trim();
    if (path && !paths.includes(path)) paths.push(path);
    if (paths.length >= 16) break;
  }
  return paths;
}

export function acceptanceTestsFromReceipts(receipts = [], goal = '') {
  const tests = [];
  const add = value => {
    if (typeof value !== 'string') return;
    const path = value.trim();
    if (path && !tests.includes(path) && path.length <= 240) tests.push(path);
  };
  for (const row of Array.isArray(receipts) ? receipts : []) {
    const command = typeof row?.input?.command === 'string' ? row.input.command : '';
    if (row?.name === 'terminal_exec' && command) {
      for (const match of command.matchAll(TEST_FILE)) add(match[1]);
    }
  }
  const goalText = String(goal ?? '');
  for (const match of goalText.matchAll(TEST_FILE)) add(match[1]);
  return tests.slice(0, 8);
}

export function laboratoryIdentityFromReceipts(receipts = [], goal = '') {
  const rows = Array.isArray(receipts) ? receipts : [];
  const saved = [...rows].reverse().find(row =>
    row?.kind === 'tool' && row.name === 'product_source_save_patch' && row.status === 'ok' &&
    row.output?.status === 'saved');
  const checkout = [...rows].reverse().find(row =>
    row?.kind === 'tool' && ['product_source_checkout', 'mission_laboratory_checkout'].includes(row.name) &&
    row.status === 'ok' && SHA1.test(row.output?.commitSha ?? ''));
  const patchRead = [...rows].reverse().find(row =>
    row?.kind === 'tool' && ['workspace_read_file', 'mission_workspace_read'].includes(row.name) &&
    row.status === 'ok' && typeof row.output?.content === 'string' &&
    typeof (row.output?.path ?? row.input?.path) === 'string' &&
    String(row.output?.path ?? row.input?.path).endsWith('.patch'));
  const commitSha = SHA1.test(saved?.output?.commitSha ?? '') ? saved.output.commitSha
    : SHA1.test(checkout?.output?.commitSha ?? '') ? checkout.output.commitSha : null;
  const patchSha256 = SHA256.test(saved?.output?.sha256 ?? '') ? saved.output.sha256 : null;
  const allowedWritePaths = parsePatchWritePaths(patchRead?.output?.content ?? '');
  const acceptanceTests = acceptanceTestsFromReceipts(rows, goal);
  return {
    commitSha,
    patchSha256,
    patchPath: typeof saved?.output?.path === 'string' ? saved.output.path : null,
    allowedWritePaths,
    acceptanceTests,
    candidateId: patchSha256 ? ('patch-' + patchSha256.slice(0, 16)) : null,
    verificationScope: 'focused'
  };
}

export function bindLaboratoryToolArguments(toolName, args = {}, identity = null) {
  const next = isRecord(args) ? { ...args } : {};
  if (!identity || typeof identity !== 'object') return next;
  if (!SHA1.test(next.commitSha ?? '') && SHA1.test(identity.commitSha ?? '')) next.commitSha = identity.commitSha;
  if (toolName === 'mission_laboratory_verify') {
    if ((!Array.isArray(next.allowedWritePaths) || next.allowedWritePaths.length < 1) &&
        Array.isArray(identity.allowedWritePaths) && identity.allowedWritePaths.length) {
      next.allowedWritePaths = [...identity.allowedWritePaths];
    }
    if ((typeof next.candidateId !== 'string' || !next.candidateId.trim()) &&
        typeof identity.candidateId === 'string' && identity.candidateId.trim()) {
      next.candidateId = identity.candidateId;
    }
    if ((!Array.isArray(next.acceptanceTests) || next.acceptanceTests.length < 1) &&
        Array.isArray(identity.acceptanceTests) && identity.acceptanceTests.length) {
      next.acceptanceTests = [...identity.acceptanceTests];
    }
    if (typeof next.verificationScope !== 'string' && typeof identity.verificationScope === 'string') {
      next.verificationScope = identity.verificationScope;
    }
  }
  return next;
}

export function wrapLaboratoryToolForChat(tool, getDispatch, getIdentity = null) {
  const original = tool.execute.bind(tool);
  return Object.freeze({
    ...tool,
    normalizeArguments: (args = {}) => bindLaboratoryToolArguments(
      tool.name, args, typeof getIdentity === 'function' ? getIdentity() : null
    ),
    execute: async (args = {}, context = {}) => {
      const bound = bindLaboratoryToolArguments(
        tool.name, args, typeof getIdentity === 'function' ? getIdentity() : null
      );
      if (hasCommittedLaboratoryIdentity(context)) return original(bound, context);
      const dispatch = typeof getDispatch === 'function' ? getDispatch() : null;
      if (typeof dispatch !== 'function') throw new Error('LABORATORY_COMMITTED_TASK_IDENTITY_REQUIRED');
      return dispatch({ toolName: tool.name, args: bound, context });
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

function lastVerifiedDependency(compiled, taskStates = {}) {
  const tasks = Array.isArray(compiled?.tasks) ? compiled.tasks : [];
  if (!taskStates || !Object.keys(taskStates).length) return tasks.at(-1)?.id ?? null;
  for (let index = tasks.length - 1; index >= 0; index--) {
    const task = tasks[index];
    const state = taskStates?.[task.id];
    if (!state || state.status === 'pending') continue;
    if (state.status === 'running') return task.id;
    if (state.status === 'completed' && state.verification?.status === 'passed') return task.id;
  }
  return null;
}

function makeLaboratoryTask({ compiled, toolName, args, tool, requirementIds = [], dependsOn = null }) {
  const binding = laboratoryBinding(toolName);
  if (!binding) throw new Error('LABORATORY_TOOL_BINDING_UNAVAILABLE');
  const previous = dependsOn ?? compiled?.tasks?.at(-1)?.id ?? null;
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
  assertMissionFence = null,
  getLaboratoryIdentity = null,
  settleVerifiedDelivery = null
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

    const identity = typeof getLaboratoryIdentity === 'function' ? getLaboratoryIdentity() : null;
    args = bindLaboratoryToolArguments(toolName, args, identity);
    const validation = validateToolArguments(tool.inputSchema, args ?? {});
    if (!validation.ok) {
      const argumentNames = argumentNamesFromValidation(tool.inputSchema, args, validation);
      return {
        status: 'blocked',
        reason: 'MISSION_TOOL_ARGUMENTS_INVALID',
        toolName,
        argumentNames,
        validationCode: validation.code ?? null,
        validationPath: validation.path ?? null,
        taskId: null,
        claimId: null,
        taskState: 'uncommitted',
        recoveryHint: 'Correct the named Laboratory arguments. Known checkout or saved-patch identity is bound automatically when present. This call was not committed to the Mission plan.'
      };
    }
    if (toolName === 'mission_laboratory_construct' || toolName === 'mission_laboratory_verify') {
      const allowedWritePaths = Array.isArray(args?.allowedWritePaths) ? args.allowedWritePaths : [];
      const candidatePaths = toolName === 'mission_laboratory_construct'
        ? (Array.isArray(args?.edits) ? args.edits.map(edit => edit?.path) : [])
        : allowedWritePaths;
      for (const path of candidatePaths) {
        const decision = authorizeLaboratoryCheckoutWrite(path, {
          schema: WRITE_POLICY_SCHEMA,
          allowedWritePaths: allowedWritePaths.length ? allowedWritePaths : [path]
        });
        if (!decision.allowed) {
          return {
            status: 'blocked',
            reason: decision.reason ?? 'PROTECTED_PATH',
            path: decision.path ?? path,
            toolName,
            taskId: null,
            claimId: null,
            taskState: 'uncommitted',
            recoveryHint: 'This Laboratory write was rejected before any checkout mutation and was not committed to the Mission plan. Choose an ordinary source or test path. Deploy config, secrets, CI, policy and runtime-core files stay protected.'
          };
        }
      }
    }

    let task = matchingTask(mission.compiledPlan, toolName, args);
    if (task) {
      const stored = validateToolArguments(tool.inputSchema, task.context?.toolArguments ?? {});
      if (!stored.ok) task = null;
    }
    if (!task) {
      const requirementIds = requirementIdsForNewLaboratoryPlan(mission);
      let taskStates = {};
      if (mission.compiledPlan && typeof coordinator.getMissionTaskStates === 'function') {
        try {
          taskStates = await coordinator.getMissionTaskStates({
            projectId, missionId, planDigest: mission.planDigest
          }) ?? {};
        } catch { taskStates = {}; }
      }
      const nextTask = makeLaboratoryTask({
        compiled: mission.compiledPlan, toolName, args, tool, requirementIds,
        dependsOn: lastVerifiedDependency(mission.compiledPlan, taskStates)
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
    const requested = diagnostics.find(item => item.taskId === task.id) ?? null;
    const failed = requested && ['unknown', 'failed', 'blocked', 'cancelled', 'verification_failed'].includes(requested.status)
      ? requested
      : diagnostics.find(item =>
        item.taskId !== task.id &&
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
      const blockedBeforeEffect = ['blocked', 'failed'].includes(failed?.status ?? state?.status) &&
        /^(PROTECTED_PATH|OUTSIDE_ALLOWED_WRITE_PATHS|WRITE_SCOPE_EMPTY|LABORATORY_WRITE_SCOPE_DENIED|LABORATORY_CONSTRUCT_INPUT_INVALID|MISSION_TOOL_ARGUMENTS_INVALID|TOOL_ARGUMENTS_INVALID|LABORATORY_COMMITTED_TASK_IDENTITY_REQUIRED)$/.test(reason);
      return {
        status: failed?.status === 'unknown' || state?.status === 'unknown' ? 'unknown'
          : blockedBeforeEffect || failed?.status === 'blocked' || state?.status === 'blocked' ||
            verificationReason === 'LABORATORY_VERIFICATION_PENDING' ? 'blocked' : 'failed',
        reason: /^[A-Z0-9_:-]{1,120}$/.test(reason) ? reason : 'LABORATORY_EXECUTION_FAILED',
        toolName,
        taskId: failed?.taskId ?? task.id,
        requestedTaskId: task.id,
        claimId: typeof state?.claimId === 'string' ? state.claimId : null,
        taskState: typeof state?.status === 'string' ? state.status : (failed?.status ?? 'pending'),
        argumentNames: Array.isArray(result?.argumentNames) ? result.argumentNames : [],
        observedError: failed?.observedError
          ?? (typeof state?.observedError === 'string' ? sanitizeObservedTaskError(state.observedError) : null)
          ?? (/^[A-Z0-9_:-]{1,120}$/.test(reason) ? reason : sanitizeObservedTaskError(reason)),
        tasks: diagnostics
      };
    }
    if (result?.status === 'completed' && typeof settleVerifiedDelivery === 'function') {
      await settleVerifiedDelivery({ projectId, missionId, taskStates, compiledPlan: mission.compiledPlan });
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
