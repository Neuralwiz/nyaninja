import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createDurableObjectMissionStore } from '../src/core/durable-object-mission-store.mjs';
import { createMemoryMissionTaskStore } from '../src/core/mission-task-scheduler.mjs';
import { createNyaNinjaRuntime } from '../src/core/runtime.mjs';
import { createRegistryMissionVerifier } from '../src/core/mission-commander-bridge.mjs';
import { ToolRegistry } from '../src/core/tool-registry.mjs';
import { classifyCausalOutcome } from '../src/core/causal-outcome.mjs';
import { classifyExecutionBlocker } from '../src/core/execution-recovery.mjs';
import { composeMissionIntelligence, formatMissionIntelligence } from '../src/core/closed-loop-decision.mjs';
import {
  LABORATORY_MISSION_CAPABILITY_PROFILES,
  LABORATORY_MISSION_TOOL_BINDINGS,
  LABORATORY_MISSION_VERIFIER_BINDINGS,
  createLaboratoryMissionTools,
  createLaboratoryMissionVerifierTools
} from '../src/runner/mission-laboratory-bindings.mjs';
import {
  createChatLaboratoryDispatch,
  wrapLaboratoryToolForChat
} from '../src/runner/chat-laboratory-dispatch.mjs';
import { createGitHubPublicInspectTool, createGitHubSourceDiagnoseTool } from '../src/runner/github-agent-tools.mjs';
import { createOpsAgentTools } from '../src/runner/ops-agent-tools.mjs';
import { resolveAuthorizedGitHubRead } from '../src/runner/owner-connections.mjs';
import { composeExecutionIdentity } from '../src/core/execution-identity.mjs';
import {
  PRODUCTION_MISSION_CAPABILITY_PROFILES,
  PRODUCTION_MISSION_TOOL_BINDINGS,
  PRODUCTION_MISSION_VERIFIER_BINDINGS,
  createProductionMissionVerifierTools
} from '../src/runner/mission-production-bindings.mjs';
import { validateRequirementContract } from '../src/core/requirement-contract.mjs';
import { readProjectAccessPolicy } from '../src/runner/project-access-policy.mjs';
import { handleRepairControlRequest } from '../src/runner/worker-api.mjs';

const PROJECT = 'a'.repeat(32);
const MISSION = 'mission-lab-chat';
const COMMIT = 'a'.repeat(40);
const sha256 = value => createHash('sha256').update(value).digest('hex');

function fakeStorage() {
  let rows = new Map();
  return {
    kv: {
      get(key) { const value = rows.get(key); return value === undefined ? undefined : structuredClone(value); },
      put(key, value) { rows.set(key, structuredClone(value)); },
      delete(key) { return rows.delete(key); },
      list({ prefix = '', startAfter = null, reverse = false, limit = null } = {}) {
        let entries = [...rows.entries()]
          .filter(([key]) => key.startsWith(prefix) && (startAfter === null || key > startAfter))
          .sort(([a], [b]) => a.localeCompare(b));
        if (reverse) entries.reverse();
        if (Number.isSafeInteger(limit)) entries = entries.slice(0, limit);
        return entries.map(([key, value]) => [key, structuredClone(value)])[Symbol.iterator]();
      }
    },
    transactionSync(callback) {
      const before = new Map([...rows.entries()].map(([key, value]) => [key, structuredClone(value)]));
      try { return callback(); } catch (error) { rows = before; throw error; }
    }
  };
}

function laboratoryFixture() {
  const files = new Map([
    ['src/core/example.mjs', { content: 'export const value = 1;\n', sha256: sha256('export const value = 1;\n') }]
  ]);
  const state = {
    commitSha: COMMIT, dirtyFiles: 0, changedPaths: [], patchSha256: sha256(''),
    fileCount: 12, acceptanceTestDigest: 'b'.repeat(64),
    remote: 'https://github.com/Neuralwiz/nyaninja.git'
  };
  return {
    executionAgent: {
      async executeTerminal() {
        return {
          success: true,
          stdout: `reused=true\ncommit=${COMMIT}\nshallow=true\ndirty=0\nroot=/opt/nyaninja-source\n`
        };
      },
      async observeComputer() {
        const identity = composeExecutionIdentity({
          workerRevision: 'b'.repeat(40),
          containerStartedWorkerRevision: 'b'.repeat(40),
          containerInstanceId: 'c'.repeat(64),
          toolchainIdentity: 'd'.repeat(64),
          previewScriptSha256: 'e'.repeat(64),
          blenderAvailable: true
        });
        return { digest: identity.digest, executionIdentity: identity };
      },
      async inspectProductSource() {
        return { status: 'ok', ...state, untrackedPaths: [], independent: true };
      },
      async readProductSourceFile({ path, offset = 0, maxChars = 12000 }) {
        const file = files.get(path);
        if (!file) return { status: 'failed', reason: 'PRODUCT_SOURCE_FILE_MISSING' };
        return {
          status: 'ok', path, sha256: file.sha256, content: file.content.slice(offset, offset + maxChars),
          offset, size: file.content.length
        };
      }
    },
    projectCoordinator: {
      async getWorkspaceExecutionSnapshot() { return { files: [] }; }
    }
  };
}

async function seedMission(store, missionId = MISSION) {
  await store.append({
    projectId: PROJECT, missionId, type: 'mission.accepted',
    actor: { kind: 'operator', id: 'studio-chat' }, correlationId: missionId,
    idempotencyKey: 'accepted-' + missionId, payload: { goal: 'Inspect NyaNinja in Laboratory' }
  });
  await store.append({
    projectId: PROJECT, missionId, type: 'mission.understanding_started',
    actor: { kind: 'operator', id: 'studio-chat' }, correlationId: missionId,
    idempotencyKey: 'understanding-' + missionId, payload: { workUnderstanding: { goal: 'Inspect NyaNinja in Laboratory' } }
  });
}

test('acceptance 1-2: ordinary chat Laboratory creates scheduler taskId and claimId', async () => {
  const fixture = laboratoryFixture();
  const missionStore = createDurableObjectMissionStore({
    storage: fakeStorage(),
    capabilityProfiles: LABORATORY_MISSION_CAPABILITY_PROFILES
  });
  await seedMission(missionStore);
  const taskStore = createMemoryMissionTaskStore();
  const registry = new ToolRegistry();
  let dispatch = null;
  const fence = { projectId: PROJECT, missionId: MISSION, runId: 'run-1', attemptId: 'attempt-1', generation: 1 };
  for (const tool of createLaboratoryMissionTools({
    executionAgent: fixture.executionAgent,
    projectCoordinator: fixture.projectCoordinator,
    getMissionFence: () => fence
  })) registry.register(wrapLaboratoryToolForChat(tool, () => dispatch));
  for (const tool of createLaboratoryMissionVerifierTools({
    executionAgent: fixture.executionAgent,
    projectCoordinator: fixture.projectCoordinator
  })) registry.register(tool);

  const coordinator = {
    getMission: input => missionStore.getMission(input),
    appendMissionEvent: command => missionStore.append(command),
    migrateMissionTaskPlanDigest: input => taskStore.migratePlanDigest(input)
  };
  const runtime = createNyaNinjaRuntime({
    runId: 'run-1', projectId: PROJECT, missionId: MISSION, missionTaskStore: taskStore
  });
  const verifier = createRegistryMissionVerifier({
    registry,
    executionBindings: LABORATORY_MISSION_TOOL_BINDINGS,
    verifierBindings: LABORATORY_MISSION_VERIFIER_BINDINGS
  });
  dispatch = createChatLaboratoryDispatch({
    coordinator, runtime, registry,
    bindings: LABORATORY_MISSION_TOOL_BINDINGS,
    authorizeTask: async () => ({ allowed: true, approved: true }),
    verifyTask: verifier,
    projectId: PROJECT, missionId: MISSION, runId: 'run-1', ownerId: PROJECT,
    getMissionFence: () => fence
  });

  await assert.rejects(
    () => createLaboratoryMissionTools({
      executionAgent: fixture.executionAgent,
      projectCoordinator: fixture.projectCoordinator,
      getMissionFence: () => fence
    }).find(tool => tool.name === 'mission_laboratory_checkout').execute({ commitSha: COMMIT }),
    /LABORATORY_COMMITTED_TASK_IDENTITY_REQUIRED/
  );

  const checkout = await registry.get('mission_laboratory_checkout').execute({ commitSha: COMMIT });
  assert.equal(checkout.status, 'checked_out');
  assert.equal(typeof checkout.taskId, 'string');
  assert.equal(typeof checkout.claimId, 'string');
  assert.equal(checkout.verification, 'passed');
  assert.notEqual(checkout.claimId, '');

  const inspect = await registry.get('mission_laboratory_inspect').execute({
    path: 'src/core/example.mjs', commitSha: COMMIT
  });
  assert.equal(inspect.path, 'src/core/example.mjs');
  assert.equal(typeof inspect.taskId, 'string');
  assert.equal(typeof inspect.claimId, 'string');
  assert.notEqual(inspect.taskId, checkout.taskId);
  assert.equal(inspect.verification, 'passed');

  const mission = await missionStore.getMission({ projectId: PROJECT, missionId: MISSION });
  assert.equal(['planned', 'executing'].includes(mission.state), true);
  assert.equal(mission.compiledPlan.tasks.length, 2);
});

test('acceptance 3-4: authorized GitHub identity is preferred and new projects inherit owner access', async () => {
  const calls = [];
  const diagnose = createGitHubSourceDiagnoseTool({
    projectId: PROJECT,
    coordinator: {
      projectConnectionVaultAvailable: async () => true,
      listProjectConnections: async () => []
    },
    providerFactory: () => ({
      probePublicRepository: async () => {
        calls.push('public');
        throw new Error('GITHUB_RATE_LIMITED');
      }
    }),
    resolveProvider: async () => ({
      confirmPublicRepository: async ({ repository }) => {
        calls.push('auth-confirm');
        return { repository, private: false };
      },
      createSnapshot: async () => {
        calls.push('auth-snapshot');
        return { manifest: { resolvedCommitSha: COMMIT } };
      }
    })
  });
  const result = await diagnose.execute({ repository: 'Neuralwiz/nyaninja' });
  assert.equal(result.visibility, 'public');
  assert.equal(result.publicRead, true);
  assert.equal(result.authenticatedRead, true);
  assert.deepEqual(calls, ['auth-confirm', 'auth-snapshot']);

  const resolved = await resolveAuthorizedGitHubRead({
    coordinator: {
      projectConnectionVaultAvailable: async () => true,
      listProjectConnections: async () => [],
      getProjectAccessPolicy: async () => ({ github: true, cloudflare: true })
    },
    projectId: PROJECT,
    env: { GITHUB_TOKEN: 'ghp_owner_fallback_token_value' },
    ownerDirectAccess: true
  });
  assert.equal(resolved.source, 'server_token');
  assert.equal(typeof resolved.provider.confirmPublicRepository, 'function');
});

test('acceptance 5-6: pre-write rate limit does not lock writes; unknown writes stay fail-closed', () => {
  const rateLimited = classifyExecutionBlocker({
    code: 'GITHUB_RATE_LIMITED', toolName: 'product_source_checkout',
    outcomeStatus: 'failed', toolRisk: 'write', sideEffect: 'none'
  });
  assert.equal(rateLimited.category, 'blocked_before_side_effect');
  assert.equal(rateLimited.safeToRetry, true);
  assert.notEqual(rateLimited.category, 'outcome_unknown');

  const causalRate = classifyCausalOutcome({
    code: 'GITHUB_RATE_LIMITED', toolRisk: 'write', outcomeStatus: 'failed', sideEffect: 'none'
  });
  assert.equal(causalRate.state, 'blocked_before_side_effect');
  assert.equal(causalRate.locksWrites, false);

  const unknown = classifyExecutionBlocker({
    code: 'NETWORK_TIMEOUT', outcomeStatus: 'unknown', toolRisk: 'write'
  });
  assert.equal(unknown.category, 'outcome_unknown');
  assert.equal(unknown.safeToRetry, false);

  const causalUnknown = classifyCausalOutcome({
    code: 'TOOL_TIMEOUT_UNKNOWN', toolRisk: 'write', outcomeStatus: 'unknown'
  });
  assert.equal(causalUnknown.state, 'outcome_unknown');
  assert.equal(causalUnknown.reconcileRequired, true);

  assert.equal(classifyCausalOutcome({
    code: 'GITHUB_PERMISSION_DENIED', toolRisk: 'write', outcomeStatus: 'failed'
  }).state, 'authorization_blocked');
  assert.equal(classifyCausalOutcome({
    code: 'TOOL_ARGUMENTS_INVALID', toolRisk: 'write', outcomeStatus: 'failed'
  }).state, 'rejected');
  assert.equal(classifyCausalOutcome({
    code: 'PRODUCT_SOURCE_CHECKOUT_FAILED', toolRisk: 'write', outcomeStatus: 'failed', sideEffect: 'started'
  }).state, 'failed');
  assert.equal(classifyCausalOutcome({
    writeConfirmed: true, outcomeStatus: 'completed', toolRisk: 'write'
  }).state, 'completed');
  assert.equal(classifyCausalOutcome({
    verification: 'passed', toolRisk: 'write'
  }).state, 'verified');
});

test('acceptance 7-8: Cloudflare respects project policy and never returns secrets', async () => {
  const token = 'cf-owner-env-token-secret';
  const coordinator = {
    projectSecretVaultAvailable: async () => true,
    listProjectSecrets: async () => [],
    getProjectSecret: async () => null,
    getProjectAccessPolicy: async () => ({ github: true, cloudflare: true })
  };
  const deniedCoordinator = {
    ...coordinator,
    getProjectAccessPolicy: async () => ({ github: true, cloudflare: false })
  };
  const denied = createOpsAgentTools({
    coordinator: deniedCoordinator, projectId: PROJECT, ownerDirectAccess: true,
    env: { CF_API_TOKEN: token, CF_ACCOUNT_ID: 'acc_1234567890abcdef' },
    fetchImpl: async () => { throw new Error('should-not-fetch'); }
  }).find(tool => tool.name === 'cloudflare_ops');
  await assert.rejects(() => denied.execute({ action: 'list_workers' }), /PROJECT_ACCESS_POLICY_DENIED/);

  const allowed = createOpsAgentTools({
    coordinator, projectId: PROJECT, ownerDirectAccess: true,
    env: { CF_API_TOKEN: token, CF_ACCOUNT_ID: 'acc_1234567890abcdef' },
    projectAccessPolicy: { cloudflare: true },
    fetchImpl: async (_url, init) => {
      assert.equal(init.headers.Authorization, 'Bearer ' + token);
      return new Response(JSON.stringify({ success: true, result: [] }), {
        status: 200, headers: { 'content-type': 'application/json' }
      });
    }
  }).find(tool => tool.name === 'cloudflare_ops');
  const listed = await allowed.execute({ action: 'list_workers' });
  assert.equal(listed.ok, true);
  assert.equal(JSON.stringify(listed).includes(token), false);

  const delegated = createOpsAgentTools({
    coordinator, projectId: PROJECT, ownerDirectAccess: false,
    env: { CF_API_TOKEN: token, CF_ACCOUNT_ID: 'acc_1234567890abcdef' },
    projectAccessPolicy: { cloudflare: true },
    fetchImpl: async () => { throw new Error('should-not-fetch'); }
  }).find(tool => tool.name === 'cloudflare_ops');
  await assert.rejects(() => delegated.execute({ action: 'list_workers' }), /PROJECT_SECRET_NOT_FOUND/);
});

async function registerChatLaboratoryHarness({ missionId = MISSION, profiles, bindings, verifiers } = {}) {
  const fixture = laboratoryFixture();
  const workspaceFile = { path: 'src/core/example.mjs', content: 'export const value = 1;\n', sha256: sha256('export const value = 1;\n'), offset: 0 };
  fixture.projectCoordinator.readWorkspaceFile = async ({ path }) => path === workspaceFile.path ? { ...workspaceFile } : null;
  const missionStore = createDurableObjectMissionStore({
    storage: fakeStorage(),
    capabilityProfiles: profiles ?? [...PRODUCTION_MISSION_CAPABILITY_PROFILES, ...LABORATORY_MISSION_CAPABILITY_PROFILES]
  });
  await seedMission(missionStore, missionId);
  const taskStore = createMemoryMissionTaskStore();
  const registry = new ToolRegistry();
  let dispatch = null;
  const fence = { projectId: PROJECT, missionId, runId: 'run-1', attemptId: 'attempt-1', generation: 1 };
  registry.register({
    name: 'workspace_read_file',
    description: 'Read a workspace file',
    risk: 'read',
    version: '1.0.0',
    capabilities: ['workspace.read'],
    effects: ['workspace.read'],
    inputSchema: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'], additionalProperties: false },
    execute: async ({ path }) => fixture.projectCoordinator.readWorkspaceFile({ path })
  });
  for (const tool of createLaboratoryMissionTools({
    executionAgent: fixture.executionAgent,
    projectCoordinator: fixture.projectCoordinator,
    getMissionFence: () => fence
  })) registry.register(wrapLaboratoryToolForChat(tool, () => dispatch));
  for (const tool of createLaboratoryMissionVerifierTools({
    executionAgent: fixture.executionAgent,
    projectCoordinator: fixture.projectCoordinator
  })) registry.register(tool);
  for (const tool of createProductionMissionVerifierTools({ coordinator: fixture.projectCoordinator, registry })) {
    registry.register(tool);
  }
  const coordinator = {
    getMission: input => missionStore.getMission(input),
    appendMissionEvent: command => missionStore.append(command),
    migrateMissionTaskPlanDigest: input => taskStore.migratePlanDigest(input),
    readWorkspaceFile: input => fixture.projectCoordinator.readWorkspaceFile(input)
  };
  const runtime = createNyaNinjaRuntime({
    runId: 'run-1', projectId: PROJECT, missionId, missionTaskStore: taskStore
  });
  const executionBindings = bindings ?? [...PRODUCTION_MISSION_TOOL_BINDINGS, ...LABORATORY_MISSION_TOOL_BINDINGS];
  const verifierBindings = verifiers ?? [...PRODUCTION_MISSION_VERIFIER_BINDINGS, ...LABORATORY_MISSION_VERIFIER_BINDINGS];
  dispatch = createChatLaboratoryDispatch({
    coordinator, runtime, registry,
    bindings: executionBindings,
    authorizeTask: async () => ({ allowed: true, approved: true }),
    verifyTask: createRegistryMissionVerifier({ registry, executionBindings, verifierBindings }),
    projectId: PROJECT, missionId, runId: 'run-1', ownerId: PROJECT,
    getMissionFence: () => fence
  });
  return { missionStore, registry, coordinator, missionId };
}

test('ordinary chat Laboratory extends an existing non-Laboratory engineering plan', async () => {
  const missionId = 'mission-lab-existing-plan';
  const { missionStore, registry } = await registerChatLaboratoryHarness({ missionId });
  await missionStore.append({
    projectId: PROJECT, missionId, type: 'mission.plan_committed',
    actor: { kind: 'operator', id: 'studio-chat' }, correlationId: missionId,
    idempotencyKey: 'plan-workspace',
    payload: {
      plan: {
        schema: 'nyaninja/mission-plan/v1',
        projectId: PROJECT, missionId, maxParallelism: 1,
        tasks: [{
          id: 'read-example',
          goal: 'Read the example source file.',
          capability: { id: 'workspace.read', version: '1.0.0' },
          risk: 'read', permissions: ['workspace.read'], dependsOn: [],
          context: { toolArguments: { path: 'src/core/example.mjs' } },
          resultSchema: 'nyaninja/mission-task-result/v1'
        }]
      }
    }
  });
  const checkout = await registry.get('mission_laboratory_checkout').execute({ commitSha: COMMIT });
  assert.equal(checkout.status, 'checked_out');
  assert.equal(typeof checkout.taskId, 'string');
  assert.equal(typeof checkout.claimId, 'string');
  assert.equal(checkout.verification, 'passed');
  const mission = await missionStore.getMission({ projectId: PROJECT, missionId });
  assert.equal(mission.compiledPlan.tasks.some(task => task.capability.id === 'workspace.read'), true);
  assert.equal(mission.compiledPlan.tasks.some(task => task.capability.id === 'laboratory.checkout'), true);
});

test('ordinary chat Laboratory maps a registered requirement contract', async () => {
  const missionId = 'mission-lab-requirements';
  const { missionStore, registry } = await registerChatLaboratoryHarness({ missionId });
  await missionStore.append({
    projectId: PROJECT, missionId, type: 'mission.agent_run_started',
    actor: { kind: 'operator', id: 'studio-chat' }, correlationId: missionId,
    idempotencyKey: 'run-start', payload: { runId: 'run-1', attemptId: 'attempt-1' }
  });
  const contract = validateRequirementContract({
    objectives: [{
      id: 'inspect-source',
      sourceText: 'Inspect NyaNinja',
      outcome: 'Laboratory checkout is independently verified',
      importance: 0.9
    }]
  }, 'Inspect NyaNinja in Laboratory');
  await missionStore.append({
    projectId: PROJECT, missionId, type: 'mission.agent_activity',
    actor: { kind: 'operator', id: 'studio-chat' }, correlationId: missionId,
    idempotencyKey: 'requirements',
    payload: {
      runId: 'run-1', attemptId: 'attempt-1',
      firstActivityIndex: 1, lastActivityIndex: 1,
      items: [{
        index: 1, activityType: 'project.requirements_contract_registered',
        label: 'Kraven är registrerade', tone: 'success',
        details: { requirementContract: contract }
      }]
    }
  });
  const checkout = await registry.get('mission_laboratory_checkout').execute({ commitSha: COMMIT });
  assert.equal(checkout.verification, 'passed');
  assert.equal(typeof checkout.claimId, 'string');
  const mission = await missionStore.getMission({ projectId: PROJECT, missionId });
  assert.deepEqual(mission.compiledPlan.tasks[0].requirementIds, ['inspect-source']);
});

test('extending an existing plan with Laboratory does not map unrelated registered objectives', async () => {
  const missionId = 'mission-lab-extend-unrelated-requirements';
  const { missionStore, registry } = await registerChatLaboratoryHarness({ missionId });
  await missionStore.append({
    projectId: PROJECT, missionId, type: 'mission.plan_committed',
    actor: { kind: 'operator', id: 'studio-chat' }, correlationId: missionId,
    idempotencyKey: 'plan-workspace',
    payload: {
      plan: {
        schema: 'nyaninja/mission-plan/v1',
        projectId: PROJECT, missionId, maxParallelism: 1,
        tasks: [{
          id: 'read-example',
          goal: 'Read the example source file.',
          capability: { id: 'workspace.read', version: '1.0.0' },
          risk: 'read', permissions: ['workspace.read'], dependsOn: [],
          context: { toolArguments: { path: 'src/core/example.mjs' } },
          resultSchema: 'nyaninja/mission-task-result/v1'
        }]
      }
    }
  });
  await missionStore.append({
    projectId: PROJECT, missionId, type: 'mission.agent_run_started',
    actor: { kind: 'operator', id: 'studio-chat' }, correlationId: missionId,
    idempotencyKey: 'run-start', payload: { runId: 'run-1', attemptId: 'attempt-1' }
  });
  const contract = validateRequirementContract({
    objectives: [{
      id: 'inspect-source',
      sourceText: 'Inspect NyaNinja',
      outcome: 'Source inspection is independently verified',
      importance: 0.9
    }]
  }, 'Inspect NyaNinja');
  await missionStore.append({
    projectId: PROJECT, missionId, type: 'mission.agent_activity',
    actor: { kind: 'operator', id: 'studio-chat' }, correlationId: missionId,
    idempotencyKey: 'requirements',
    payload: {
      runId: 'run-1', attemptId: 'attempt-1',
      firstActivityIndex: 1, lastActivityIndex: 1,
      items: [{
        index: 1, activityType: 'project.requirements_contract_registered',
        label: 'Kraven är registrerade', tone: 'success',
        details: { requirementContract: contract }
      }]
    }
  });
  const checkout = await registry.get('mission_laboratory_checkout').execute({ commitSha: COMMIT });
  assert.equal(checkout.verification, 'passed');
  const mission = await missionStore.getMission({ projectId: PROJECT, missionId });
  const readTask = mission.compiledPlan.tasks.find(task => task.id === 'read-example');
  const checkoutTask = mission.compiledPlan.tasks.find(task => task.capability.id === 'laboratory.checkout');
  assert.deepEqual(readTask.requirementIds ?? [], []);
  assert.deepEqual(checkoutTask.requirementIds ?? [], []);
  assert.equal(
    mission.compiledPlan.tasks.some(task =>
      task.capability.id === 'laboratory.checkout' && (task.requirementIds ?? []).includes('inspect-source')
    ),
    false
  );
});

test('project access policy read errors fail closed', async () => {
  const policy = await readProjectAccessPolicy({
    getProjectAccessPolicy: async () => { throw new Error('STORAGE_UNAVAILABLE'); }
  }, PROJECT);
  assert.equal(policy.github, false);
  assert.equal(policy.cloudflare, false);
});

test('corrupted non-object stored access policy fails closed', async () => {
  for (const stored of ['corrupt', 1, ['github'], true]) {
    const policy = await readProjectAccessPolicy({
      getProjectAccessPolicy: async () => stored
    }, PROJECT);
    assert.equal(policy.github, false);
    assert.equal(policy.cloudflare, false);
  }
});

test('github:false denies diagnose and inspect with zero GitHub requests', async () => {
  const githubCalls = [];
  const coordinator = {
    getProjectAccessPolicy: async () => ({ schema: 'nyaninja/project-access-policy/v1', github: false, cloudflare: true }),
    projectConnectionVaultAvailable: async () => true,
    listProjectConnections: async () => [{ provider: 'github', accountId: '42' }],
    getProjectConnectionCredential: async () => ({
      credentials: { accessToken: 'gh-project-token-value' },
      metadata: { scopes: [], subject: 'owner' }
    })
  };
  const resolveProvider = async () => {
    const resolved = await resolveAuthorizedGitHubRead({
      coordinator, projectId: PROJECT, env: {}, ownerDirectAccess: true
    });
    return resolved?.provider ?? null;
  };
  const providerFactory = () => ({
    probePublicRepository: async () => {
      githubCalls.push('probe');
      return { repository: 'Neuralwiz/nyaninja', commitSha: COMMIT };
    },
    confirmPublicRepository: async ({ repository }) => {
      githubCalls.push('confirm');
      return { repository, private: false };
    },
    createSnapshot: async () => {
      githubCalls.push('snapshot');
      return { manifest: { resolvedCommitSha: COMMIT, files: [], repository: 'Neuralwiz/nyaninja' } };
    }
  });
  const diagnose = createGitHubSourceDiagnoseTool({
    coordinator, projectId: PROJECT, providerFactory, resolveProvider
  });
  const diagnosed = await diagnose.execute({ repository: 'Neuralwiz/nyaninja' });
  assert.equal(diagnosed.publicRead, false);
  assert.equal(diagnosed.publicError, 'PROJECT_ACCESS_POLICY_DENIED');
  assert.equal(diagnosed.failureCode, 'PROJECT_ACCESS_POLICY_DENIED');
  assert.equal(diagnosed.connection, 'policy_denied');

  const inspect = createGitHubPublicInspectTool({
    projectId: PROJECT, providerFactory, resolveProvider
  });
  await assert.rejects(
    () => inspect.execute({ repository: 'Neuralwiz/nyaninja', path: 'README.md' }),
    /PROJECT_ACCESS_POLICY_DENIED/
  );
  assert.deepEqual(githubCalls, []);
});

test('owner access-policy API immediately blocks GitHub and Cloudflare', async () => {
  const token = 'cf-owner-env-token-secret';
  let stored = { schema: 'nyaninja/project-access-policy/v1', github: true, cloudflare: true };
  const projectKey = 'b'.repeat(64);
  const stub = {
    authorizeProjectAccess: async ({ projectKey: key }) => ({ authorized: key === projectKey, projectId: PROJECT }),
    getProjectAccessPolicy: async () => stored,
    putProjectAccessPolicy: async ({ github, cloudflare }) => {
      stored = { schema: 'nyaninja/project-access-policy/v1', github, cloudflare };
      return stored;
    },
    projectConnectionVaultAvailable: async () => true,
    listProjectConnections: async () => [{ provider: 'github', accountId: '42' }],
    getProjectConnectionCredential: async () => ({
      credentials: { accessToken: 'gh-project-token-value' },
      metadata: { scopes: [], subject: 'owner' }
    }),
    projectSecretVaultAvailable: async () => true,
    listProjectSecrets: async () => [],
    getProjectSecret: async () => null
  };
  const env = { REPAIR_COORDINATOR: { getByName: () => stub } };
  const headers = { 'x-nyaninja-project-key': projectKey, 'content-type': 'application/json' };
  const putRes = await handleRepairControlRequest(
    new Request('https://nyaninja.cryptchat.chat/v1/projects/' + PROJECT + '/access-policy', {
      method: 'PUT', headers, body: JSON.stringify({ github: false, cloudflare: false })
    }),
    env
  );
  assert.equal(putRes.status, 200);
  assert.deepEqual((await putRes.json()).policy, { schema: 'nyaninja/project-access-policy/v1', github: false, cloudflare: false });

  await assert.rejects(() => resolveAuthorizedGitHubRead({
    coordinator: stub, projectId: PROJECT, env: {}, ownerDirectAccess: true
  }), /PROJECT_ACCESS_POLICY_DENIED/);

  const cfOps = createOpsAgentTools({
    coordinator: stub, projectId: PROJECT, ownerDirectAccess: true,
    env: { CF_API_TOKEN: token, CF_ACCOUNT_ID: 'acc_1234567890abcdef' },
    fetchImpl: async () => { throw new Error('should-not-fetch'); }
  }).find(tool => tool.name === 'cloudflare_ops');
  await assert.rejects(() => cfOps.execute({ action: 'list_workers' }), /PROJECT_ACCESS_POLICY_DENIED/);
});

test('revoking Cloudflare access blocks a later call in the same registered session', async () => {
  const token = 'cf-owner-env-token-secret';
  let cloudflare = true;
  const coordinator = {
    projectSecretVaultAvailable: async () => true,
    listProjectSecrets: async () => [],
    getProjectSecret: async () => null,
    getProjectAccessPolicy: async () => ({ github: true, cloudflare })
  };
  const cfOps = createOpsAgentTools({
    coordinator, projectId: PROJECT, ownerDirectAccess: true,
    env: { CF_API_TOKEN: token, CF_ACCOUNT_ID: 'acc_1234567890abcdef' },
    fetchImpl: async () => new Response(JSON.stringify({ success: true, result: [] }), {
      status: 200, headers: { 'content-type': 'application/json' }
    })
  }).find(tool => tool.name === 'cloudflare_ops');
  const first = await cfOps.execute({ action: 'list_workers' });
  assert.equal(first.ok, true);
  cloudflare = false;
  await assert.rejects(() => cfOps.execute({ action: 'list_workers' }), /PROJECT_ACCESS_POLICY_DENIED/);
});

test('mission summaries surface the exact tool failure code', () => {
  const snapshot = composeMissionIntelligence({
    receipts: [{
      id: 't1', kind: 'tool', name: 'mission_laboratory_checkout', status: 'failed',
      output: { failureCode: 'LABORATORY_COMMITTED_TASK_IDENTITY_REQUIRED', error: 'LABORATORY_COMMITTED_TASK_IDENTITY_REQUIRED' }
    }],
    goal: 'Inspect source'
  });
  const formatted = formatMissionIntelligence(snapshot);
  assert.match(formatted, /LABORATORY_COMMITTED_TASK_IDENTITY_REQUIRED/);
});
