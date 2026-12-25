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
import { createGitHubSourceDiagnoseTool } from '../src/runner/github-agent-tools.mjs';
import { createOpsAgentTools } from '../src/runner/ops-agent-tools.mjs';
import { resolveAuthorizedGitHubRead } from '../src/runner/owner-connections.mjs';
import { composeExecutionIdentity } from '../src/core/execution-identity.mjs';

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

async function seedMission(store) {
  await store.append({
    projectId: PROJECT, missionId: MISSION, type: 'mission.accepted',
    actor: { kind: 'operator', id: 'studio-chat' }, correlationId: MISSION,
    idempotencyKey: 'accepted', payload: { goal: 'Inspect NyaNinja in Laboratory' }
  });
  await store.append({
    projectId: PROJECT, missionId: MISSION, type: 'mission.understanding_started',
    actor: { kind: 'operator', id: 'studio-chat' }, correlationId: MISSION,
    idempotencyKey: 'understanding', payload: { workUnderstanding: { goal: 'Inspect NyaNinja in Laboratory' } }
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
    getProjectSecret: async () => null
  };
  const denied = createOpsAgentTools({
    coordinator, projectId: PROJECT, ownerDirectAccess: true,
    env: { CF_API_TOKEN: token, CF_ACCOUNT_ID: 'acc_1234567890abcdef' },
    projectAccessPolicy: { cloudflare: false },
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
