import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { compileMissionPlan } from '../src/core/mission-task-graph.mjs';
import { createMemoryMissionTaskStore } from '../src/core/mission-task-scheduler.mjs';
import { executeCommittedMissionWithoutChat } from '../src/runner/mission-continuation-adapter.mjs';
import { PRODUCTION_MISSION_CAPABILITY_PROFILES } from '../src/runner/mission-production-bindings.mjs';
import { OWNER_CONNECTION_COORDINATOR, OWNER_CONNECTION_PROJECT_ID } from '../src/runner/owner-connections.mjs';

const PROJECT = 'a'.repeat(32);
const MISSION = 'mission-alarm-github';
const RUN = 'run-alarm-1';
const ATTEMPT = 'attempt-alarm-1';
const COMMIT = 'b'.repeat(40);
const TREE = 'c'.repeat(40);
const OWNER_TOKEN = 'ghp_owner_connection_token';
const sha = value => createHash('sha256').update(value).digest('hex');
const intent = 'Inspect Neuralwiz/nyaninja README at the pinned commit.';
const contractBody = {
  schema: 'nyaninja/requirement-contract/v1',
  intent,
  objectives: [{
    id: 'inspect-readme',
    sourceText: 'Inspect Neuralwiz/nyaninja README',
    outcome: 'The README is observed at the pinned commit',
    importance: 1
  }],
  sourceDigest: sha(intent)
};
const contract = { ...contractBody, digest: sha(JSON.stringify(contractBody)) };

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' }
  });
}

function continuationFixture({ github = true } = {}) {
  const compiledPlan = compileMissionPlan({
    plan: {
      schema: 'nyaninja/mission-plan/v1',
      projectId: PROJECT,
      missionId: MISSION,
      maxParallelism: 1,
      tasks: [{
        id: 'observe-readme',
        goal: 'Observe the repository README',
        requirementIds: ['inspect-readme'],
        capability: { id: 'repository.observe', version: '1.0.0' },
        risk: 'read',
        permissions: ['github.repositories.read'],
        dependsOn: [],
        context: {
          toolArguments: {
            repository: 'Neuralwiz/nyaninja',
            ref: COMMIT,
            path: 'README.md'
          }
        },
        resultSchema: 'nyaninja/mission-task-result/v1'
      }]
    },
    capabilityProfiles: PRODUCTION_MISSION_CAPABILITY_PROFILES
  });
  const mission = {
    projectId: PROJECT,
    missionId: MISSION,
    state: 'planned',
    goal: intent,
    requirementContract: contract,
    compiledPlan,
    planDigest: compiledPlan.planDigest
  };
  const events = [];
  const journal = [];
  const tasks = createMemoryMissionTaskStore();
  const owner = {
    projectConnectionVaultAvailable: async () => true,
    listProjectConnections: async ({ projectId }) => {
      assert.equal(projectId, OWNER_CONNECTION_PROJECT_ID);
      return [{ provider: 'github', accountId: '42', subject: 'Neuralwiz' }];
    },
    getProjectConnectionCredential: async ({ projectId, accountId }) => {
      assert.equal(projectId, OWNER_CONNECTION_PROJECT_ID);
      assert.equal(accountId, '42');
      return { credentials: { accessToken: OWNER_TOKEN }, metadata: { scopes: [], subject: 'Neuralwiz' } };
    }
  };
  const coordinator = {
    async getMission() { return structuredClone(mission); },
    async getMissionRunLease() {
      return {
        missionId: MISSION, runId: RUN, attemptId: ATTEMPT, generation: 1,
        status: 'running', planDigest: compiledPlan.planDigest
      };
    },
    async getMissionTaskStates(input) { return tasks.getTaskStates(input); },
    async claimMissionTask(input) { return tasks.claimTask(input); },
    async settleMissionTask(input) { return tasks.settleTask(input); },
    async renewMissionTaskLease(input) { return tasks.renewTaskLease(input); },
    async listMissionEvents() { return structuredClone(events); },
    async appendMissionEvent(event) {
      events.push(structuredClone(event));
      if (event.type === 'mission.execution_started') mission.state = 'executing';
      if (event.type === 'mission.verification_started') mission.state = 'verifying';
      if (event.type === 'mission.completed') mission.state = 'completed';
      return { created: true };
    },
    async listJournalEntries({ prefix } = {}) {
      return journal
        .filter(entry => typeof prefix !== 'string' || String(entry.key ?? '').startsWith(prefix))
        .map(entry => structuredClone(entry.value));
    },
    async appendJournalEntry({ key, value }) {
      journal.push({ key, value: structuredClone(value) });
      return { appended: true };
    },
    async getAgentIdempotency() { return null; },
    async createAgentIdempotency({ value }) { return value; },
    async updateAgentIdempotency({ value }) { return value; },
    async getProjectAccessPolicy() {
      return { schema: 'nyaninja/project-access-policy/v1', github, cloudflare: true };
    },
    async projectConnectionVaultAvailable() { return true; },
    async listProjectConnections() { return []; },
    async getProjectConnectionCredential() { return null; },
    async readWorkspaceFile() { return null; },
    async getWorkspaceSnapshot() { return { revision: 0, files: [] }; },
    async getWorkspaceRevision() { return 0; },
    async createOwnerPermit() { throw new Error('OWNER_PERMIT_NOT_REQUIRED'); },
    async consumeOwnerPermit() { throw new Error('OWNER_PERMIT_NOT_REQUIRED'); }
  };
  const env = {
    REPAIR_COORDINATOR: {
      getByName(name) {
        assert.equal(name, OWNER_CONNECTION_COORDINATOR);
        return owner;
      }
    }
  };
  return { coordinator, env, compiledPlan, events };
}

test('alarm-resume GitHub inspect uses an authorized owner connection', async () => {
  const fixture = continuationFixture({ github: true });
  const fetches = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url, init = {}) => {
    const href = String(url);
    fetches.push({ href, authorization: init.headers?.authorization ?? init.headers?.Authorization ?? null });
    if (href.includes('/repos/Neuralwiz/nyaninja') && !href.includes('/commits/') && !href.includes('/git/')) {
      return jsonResponse({
        id: 1, full_name: 'Neuralwiz/nyaninja', private: false, visibility: 'public', default_branch: 'main'
      });
    }
    if (href.includes('/user/installations')) {
      return jsonResponse({ installations: [{ id: 9 }] });
    }
    if (href.includes('/user/installations/9/repositories')) {
      return jsonResponse({
        repositories: [{
          id: 1, full_name: 'Neuralwiz/nyaninja', name: 'nyaninja',
          owner: { login: 'Neuralwiz' }, default_branch: 'main', private: false,
          permissions: { contents: 'read', metadata: 'read' }
        }]
      });
    }
    if (href.includes('/commits/')) {
      return jsonResponse({ sha: COMMIT, commit: { tree: { sha: TREE } } });
    }
    if (href.includes('/git/trees/')) {
      return jsonResponse({
        truncated: false,
        tree: [{ path: 'README.md', type: 'blob', mode: '100644', sha: 'd'.repeat(40), size: 6 }]
      });
    }
    return jsonResponse({ message: 'not mocked' }, 404);
  };
  try {
    await executeCommittedMissionWithoutChat({
      env: fixture.env,
      coordinator: fixture.coordinator,
      projectId: PROJECT,
      missionId: MISSION,
      runId: RUN,
      attemptId: ATTEMPT,
      generation: 1,
      autonomyLevel: 2,
      maxRunMs: 15_000
    });
  } finally {
    globalThis.fetch = originalFetch;
  }
  assert.equal(fetches.length > 0, true);
  assert.equal(fetches.some(item => item.authorization === 'Bearer ' + OWNER_TOKEN), true);
});

test('alarm-resume GitHub inspect fails closed when project policy sets github:false', async () => {
  const fixture = continuationFixture({ github: false });
  const fetches = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url, init = {}) => {
    fetches.push({ href: String(url), authorization: init.headers?.authorization ?? null });
    throw new Error('GITHUB_FETCH_SHOULD_NOT_RUN');
  };
  try {
    await executeCommittedMissionWithoutChat({
      env: fixture.env,
      coordinator: fixture.coordinator,
      projectId: PROJECT,
      missionId: MISSION,
      runId: RUN,
      attemptId: ATTEMPT,
      generation: 1,
      autonomyLevel: 2,
      maxRunMs: 15_000
    });
  } finally {
    globalThis.fetch = originalFetch;
  }
  assert.deepEqual(fetches, []);
});
