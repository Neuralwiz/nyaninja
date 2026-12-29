import { ToolRegistry } from '../core/tool-registry.mjs';
import {
  commitCommanderMissionPlan,
  createCommanderMissionBridge,
  createCommanderMissionTaskAdapters,
  createRegistryMissionVerifier,
  reopenInterruptedMissionTasks
} from '../core/mission-commander-bridge.mjs';
import { createProjectNyaNinjaRuntime } from './runtime-factory.mjs';
import {
  createGitHubPublicInspectTool
} from './github-agent-tools.mjs';
import { resolveAuthorizedGitHubRead } from './owner-connections.mjs';
import {
  createMissionRepositoryObserveTool,
  createMissionWorkspaceListTool,
  createProductionMissionVerifierTools,
  resolveProductionMissionBindings
} from './mission-production-bindings.mjs';
import { createWorkspaceApplyEditsTool } from '../tools/workspace-apply-edits.mjs';
import { authorizeStewardTool } from '../policy/steward-capability.mjs';
import { readMissionRequirementControl, evaluateMissionExecutionGate } from '../core/mission-requirement-control.mjs';
import {
  currentStewardshipPolicyFromEnv, evaluateObservationAdmissionAuthority, isStewardMissionId
} from '../core/observation-admission-authority.mjs';
import { createLazyExecutionAgent } from './lazy-execution-agent.mjs';
import {
  createLaboratoryMissionTools,
  createLaboratoryMissionVerifierTools
} from './mission-laboratory-bindings.mjs';

const PROJECT_ID = /^[a-f0-9]{32}$/;

function currentFence(lease, missionId) {
  return {
    missionId,
    runId: lease.runId,
    attemptId: lease.attemptId,
    generation: lease.generation
  };
}

function registerWorkspaceTools(registry, coordinator, fence) {
  registry.register({
    name: 'workspace_read_file',
    description: 'Read a text file from the current project workspace.',
    risk: 'read',
    version: '1.0.0',
    capabilities: ['workspace.read'],
    effects: ['workspace.read'],
    concurrency: 'parallel',
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', minLength: 1, maxLength: 240 },
        offset: { type: 'integer', minimum: 0 },
        maxChars: { type: 'integer', minimum: 1, maximum: 24000 }
      },
      required: ['path'], additionalProperties: false
    },
    execute: async ({ path, offset = 0, maxChars = 12000 }) => {
      const file = await coordinator.readWorkspaceFile({ path, offset, maxChars });
      if (!file) return file;
      let revision = null;
      try {
        revision = typeof coordinator.getWorkspaceRevision === 'function'
          ? await coordinator.getWorkspaceRevision()
          : (await coordinator.getWorkspaceSnapshot())?.revision;
      } catch {}
      return Number.isSafeInteger(revision) && revision >= 0 ? { ...file, workspaceRevision: revision } : file;
    }
  });
  registry.register({
    name: 'workspace_write_file',
    description: 'Create or replace a text file in the persistent project workspace.',
    risk: 'write',
    version: '1.0.0',
    capabilities: ['workspace.write'],
    effects: ['workspace.write'],
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', minLength: 1, maxLength: 240 },
        content: { type: 'string', maxLength: 48000 },
        mode: { type: 'string', enum: ['create', 'replace'] },
        expectedSha256: { type: ['string', 'null'] }
      },
      required: ['path', 'content', 'mode', 'expectedSha256'], additionalProperties: false
    },
    execute: async ({ path, content, mode, expectedSha256 }) =>
      coordinator.writeWorkspaceFile({ path, content, mode, expectedSha256, missionRunFence: fence() })
  });
  registry.register(createWorkspaceApplyEditsTool({
    coordinator, getMissionRunFence: fence
  }));
  const list = createMissionWorkspaceListTool({ coordinator });
  if (list) registry.register(list);
}

/**
 * Trusted continuation/admission executor. It loads the committed plan and
 * runs the existing Commander bridge. It never accepts a chat body, original
 * prompt, or model-authored capability grant.
 */
export async function executeCommittedMissionWithoutChat({
  env, coordinator, projectId, missionId, runId, attemptId, generation,
  autonomyLevel = 1, maxRunMs = 120_000
} = {}) {
  if (!PROJECT_ID.test(projectId ?? '') || typeof missionId !== 'string' || !missionId ||
      typeof runId !== 'string' || typeof attemptId !== 'string' ||
      !Number.isSafeInteger(generation)) {
    throw new Error('MISSION_CONTINUATION_IDENTITY_INVALID');
  }
  const mission = await coordinator.getMission({ projectId, missionId });
  if (!mission?.compiledPlan || mission.planDigest !== mission.compiledPlan.planDigest) {
    throw new Error('MISSION_CONTINUATION_PLAN_NOT_CURRENT');
  }
  const lease = await coordinator.getMissionRunLease({ missionId });
  if (!lease || lease.status !== 'running' || lease.runId !== runId ||
      lease.attemptId !== attemptId || lease.generation !== generation) {
    throw new Error('MISSION_CONTINUATION_RUN_FENCE_REJECTED');
  }
  if (isStewardMissionId(missionId)) {
    const authority = evaluateObservationAdmissionAuthority({
      policy: currentStewardshipPolicyFromEnv(env),
      budgetAvailable: typeof coordinator.observationBudgetAvailable === 'function'
        ? await coordinator.observationBudgetAvailable({ projectId, missionId })
        : true
    });
    if (!authority.authorized) {
      return {
        status: 'blocked',
        reason: authority.reason,
        missionId, projectId, planDigest: mission.planDigest
      };
    }
  }

  const fence = () => currentFence(lease, missionId);
  const registry = new ToolRegistry();
  registerWorkspaceTools(registry, coordinator, fence);
  const inspect = createGitHubPublicInspectTool({
    projectId,
    resolveProvider: async () => (await resolveAuthorizedGitHubRead({
      coordinator, projectId, env, ownerDirectAccess: true
    }))?.provider ?? null
  });
  registry.register(inspect);
  const observe = createMissionRepositoryObserveTool({ inspect });
  if (observe) registry.register(observe);
  const bindings = resolveProductionMissionBindings(env);
  for (const tool of createProductionMissionVerifierTools({
    coordinator, registry, runnerCapabilityBindings: bindings.runnerCapabilityBindings ?? []
  })) registry.register(tool);
  if (typeof coordinator.getProjectExecutionNamespaceId === 'function') {
    const executionNamespaceId = await coordinator.getProjectExecutionNamespaceId({ projectId });
    const executionAgent = createLazyExecutionAgent(env?.NYANINJA_EXECUTION, executionNamespaceId);
    if (executionAgent) {
      for (const tool of createLaboratoryMissionTools({
        executionAgent,
        projectCoordinator: coordinator,
        getMissionFence: fence,
        assertMissionFence: async () => {
          if (typeof coordinator.assertMissionRunFence === 'function') {
            await coordinator.assertMissionRunFence(fence());
          }
        }
      })) registry.register(tool);
      for (const tool of createLaboratoryMissionVerifierTools({
        executionAgent,
        projectCoordinator: coordinator,
        getMissionFence: fence
      })) registry.register(tool);
    }
  }

  const runtime = await createProjectNyaNinjaRuntime({
    runId, coordinator, projectId, missionId, attemptId
  });
  await reopenInterruptedMissionTasks({
    coordinator, registry, bindings: bindings.executionBindings, projectId, missionId,
    missionFence: fence(), journal: runtime.journal
  });
  const requirementControl = await readMissionRequirementControl({ coordinator, projectId, missionId });
  const dispatchGate = evaluateMissionExecutionGate(requirementControl);
  if (!dispatchGate.allowed) {
    return {
      status: 'blocked',
      reason: dispatchGate.reason,
      missionId, projectId, planDigest: mission.planDigest
    };
  }

  const verifier = createRegistryMissionVerifier({
    registry,
    verifierBindings: bindings.verifierBindings,
    executionBindings: bindings.executionBindings
  });
  const adapters = createCommanderMissionTaskAdapters({
    coordinator, registry, bindings: bindings.executionBindings, ownerId: projectId,
    authorizeTool: async ({ tool }) => authorizeStewardTool({ tool, autonomyLevel })
  });
  const bridge = createCommanderMissionBridge({
    coordinator, runtime, registry, bindings: bindings.executionBindings,
    authorizeTask: adapters.authorizeTask,
    verifyTask: verifier,
    consumeApproval: adapters.consumeApproval,
    ownerId: projectId
  });
  return bridge.executeCommitted({
    projectId, missionId, missionFence: fence(), maxRunMs
  });
}

const UNFINISHED_TASK_STATUSES = new Set(['planned', 'executing', 'running', 'ready', 'pending']);

export async function decideCommittedMissionAlarmWake({
  coordinator, projectId, missionId
} = {}) {
  const skip = reason => ({ armed: false, reason });
  if (!coordinator || typeof coordinator.getMission !== 'function') {
    return skip('MISSION_CONTINUATION_COORDINATOR_UNAVAILABLE');
  }
  const mission = await coordinator.getMission({ projectId, missionId });
  if (!mission?.compiledPlan || mission.planDigest !== mission.compiledPlan.planDigest) {
    return skip('MISSION_PLAN_NOT_COMMITTED');
  }
  if (!['planned', 'executing'].includes(mission.state)) {
    return skip('MISSION_STATE_NOT_RECOVERABLE');
  }
  const states = typeof coordinator.getMissionTaskStates === 'function'
    ? await coordinator.getMissionTaskStates({
      projectId, missionId, planDigest: mission.planDigest
    })
    : {};
  const tasks = Array.isArray(mission.compiledPlan.tasks) ? mission.compiledPlan.tasks : [];
  if (tasks.some(task => states?.[task.id]?.status === 'unknown')) {
    return skip('MISSION_TASK_OUTCOME_UNKNOWN');
  }
  const unfinished = tasks.some(task => {
    const state = states?.[task.id];
    if (!state) return true;
    if (UNFINISHED_TASK_STATUSES.has(state.status)) return true;
    return state.status !== 'completed' || state.verification?.status !== 'passed';
  });
  if (!unfinished) return skip('MISSION_TASKS_ALREADY_SETTLED');
  if (typeof coordinator.getMissionModelCostBudget !== 'function') {
    return skip('MISSION_CONTINUATION_BUDGET_EXHAUSTED');
  }
  const budget = await coordinator.getMissionModelCostBudget({ missionId });
  const remainingMicroUsd = Number.isSafeInteger(budget?.remainingMicroUsd) ? budget.remainingMicroUsd : 0;
  if (remainingMicroUsd <= 0) return skip('MISSION_CONTINUATION_BUDGET_EXHAUSTED');
  return {
    armed: true,
    reason: 'COMMITTED_MISSION_ALARM_WAKE_ARMED',
    planDigest: mission.planDigest,
    remainingMicroUsd
  };
}

export async function recordMissionAlarmWakeDecision(coordinator, {
  projectId, missionId, runId = null, decision
} = {}) {
  if (typeof coordinator?.appendJournalEntry !== 'function' || !decision) return;
  const key = 'mission-alarm-wake:' + missionId + ':' + (runId || 'none') + ':' + (decision.armed ? 'armed' : 'skipped');
  try {
    await coordinator.appendJournalEntry({
      key,
      value: {
        schema: 'nyaninja/mission-alarm-wake/v1',
        projectId, missionId, runId,
        armed: decision.armed === true,
        reason: decision.reason ?? null,
        planDigest: decision.planDigest ?? null,
        remainingMicroUsd: decision.remainingMicroUsd ?? null,
        recordedAt: new Date().toISOString()
      }
    });
  } catch {}
}

export async function settleContinuationLease(coordinator, { missionId, runId, attemptId, generation, status }) {
  try {
    await coordinator.settleMissionRun({
      missionId, runId, attemptId, generation,
      status: ['completed', 'failed', 'cancelled', 'unknown'].includes(status) ? status : 'unknown',
      now: Date.now()
    });
  } catch {}
}

export { commitCommanderMissionPlan };
