import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import {
  applyUnifiedPatch,
  authorizeGitHubWriteback,
  githubWritebackBranch,
  githubWritebackId,
  parseUnifiedPatch,
  prepareGitHubWriteback,
  publishGitHubWriteback,
  verifyGitHubWriteback
} from '../src/runner/github-writeback.mjs';
import { createGitHubWritebackStore } from '../src/runner/github-writeback-store.mjs';
import { createGitHubPublicRepositoryProvider } from '../src/runner/github-repository-provider.mjs';
import { readFile } from 'node:fs/promises';

const projectId = 'a'.repeat(32);
const missionId = 'mission-writeback';
const baseSha = 'b'.repeat(40);
const treeSha = 'c'.repeat(40);
const patch = [
  'diff --git a/src/core/execution-recovery.mjs b/src/core/execution-recovery.mjs',
  '--- a/src/core/execution-recovery.mjs',
  '+++ b/src/core/execution-recovery.mjs',
  '@@ -1,2 +1,2 @@',
  ' const ready = true;',
  '-export const mode = "old";',
  '+export const mode = "new";',
  ''
].join('\n');
const patchSha256 = createHash('sha256').update(patch).digest('hex');
const patchPath = 'self-repair/nyaninja-' + baseSha.slice(0, 12) + '.patch';

function memoryCoordinator() {
  const records = new Map();
  const permits = new Map();
  return {
    records,
    permits,
    async putGitHubWriteback(record) {
      records.set(record.writebackId, structuredClone(record));
      return structuredClone(record);
    },
    async getGitHubWriteback({ writebackId }) {
      return records.has(writebackId) ? structuredClone(records.get(writebackId)) : null;
    },
    async createOwnerPermit(input) {
      const existing = permits.get(input.permitId);
      if (existing) return structuredClone(existing);
      const permit = { ...input, status: 'pending', actionDigest: 'd'.repeat(64), expiresAt: Date.now() + 60_000 };
      permits.set(input.permitId, permit);
      return structuredClone(permit);
    },
    async getOwnerPermit({ permitId }) {
      return permits.has(permitId) ? structuredClone(permits.get(permitId)) : null;
    },
    async consumeOwnerPermit({ permitId }) {
      const permit = permits.get(permitId);
      permit.status = 'consumed';
      return structuredClone(permit);
    }
  };
}

function providerFixture({
  contentsWrite = true,
  granted = true,
  defaultSha = baseSha,
  branchSha = null,
  pulls = [],
  checks = { status: 'not_run', count: 0 },
  files = { 'src/core/execution-recovery.mjs': 'const ready = true;\nexport const mode = "old";\n' }
} = {}) {
  const state = { branchSha, pulls: [...pulls], commits: 0, branches: 0, createdPulls: 0 };
  return {
    state,
    async listAccessibleRepositories() {
      return granted ? [{ fullName: 'Neuralwiz/nyaninja' }] : [];
    },
    async readRepositoryGrant() {
      return {
        repository: 'Neuralwiz/nyaninja',
        private: false,
        defaultBranch: 'main',
        contentsWrite,
        permissions: { contents: contentsWrite ? 'write' : 'read' }
      };
    },
    async readCommit(_repository, ref) {
      if (ref === 'main') return { sha: defaultSha, treeSha };
      return { sha: ref, treeSha };
    },
    async readTextFile(_repository, path) {
      return files[path] ?? null;
    },
    async createGitBlob() { return 'd'.repeat(40); },
    async createGitTree() { return 'e'.repeat(40); },
    async createGitCommit() {
      state.commits += 1;
      return 'f'.repeat(40);
    },
    async readBranch() { return state.branchSha; },
    async createBranch(_repository, _branch, sha) {
      state.branches += 1;
      state.branchSha = sha;
      return sha;
    },
    async listOpenPullRequests() { return structuredClone(state.pulls); },
    async createPullRequest() {
      state.createdPulls += 1;
      const pull = { number: 12, url: 'https://github.com/Neuralwiz/nyaninja/pull/12', headSha: state.branchSha };
      state.pulls.push(pull);
      return pull;
    },
    async readChecks() { return checks; }
  };
}

test('unified patch applies only to the recorded base text and rejects protected paths', () => {
  const files = parseUnifiedPatch(patch);
  assert.equal(files[0].path, 'src/core/execution-recovery.mjs');
  assert.equal(
    applyUnifiedPatch('const ready = true;\nexport const mode = "old";\n', files[0]),
    'const ready = true;\nexport const mode = "new";\n'
  );
  assert.throws(
    () => applyUnifiedPatch('const ready = true;\nexport const mode = "other";\n', files[0]),
    /GITHUB_WRITEBACK_PATCH_CONFLICT/
  );
  assert.throws(() => parseUnifiedPatch([
    'diff --git a/src/runner/worker-api.mjs b/src/runner/worker-api.mjs',
    '--- a/src/runner/worker-api.mjs',
    '+++ b/src/runner/worker-api.mjs',
    '@@ -1 +1 @@',
    '-old',
    '+new',
    ''
  ].join('\n')), /GITHUB_WRITEBACK_PATH_DENIED/);
});

test('prepare denies a repository outside the grant and reports missing contents write', async () => {
  const coordinator = memoryCoordinator();
  await assert.rejects(() => prepareGitHubWriteback({
    provider: providerFixture({ granted: false }),
    coordinator, projectId, missionId,
    repository: 'Neuralwiz/nyaninja', patchPath, readPatch: async () => patch
  }), /GITHUB_REPOSITORY_NOT_GRANTED/);

  const prepared = await prepareGitHubWriteback({
    provider: providerFixture({ contentsWrite: false }),
    coordinator, projectId, missionId,
    repository: 'Neuralwiz/nyaninja', patchPath, readPatch: async () => patch
  });
  assert.equal(prepared.status, 'write_unavailable');
  assert.equal(prepared.contentsWrite, false);
  assert.equal(prepared.baseSha, baseSha);
  assert.equal(prepared.workspaceImport, 'unchanged_empty_workspace_required');
});

test('publish fails closed on a stale base and on missing contents write', async () => {
  const coordinator = memoryCoordinator();
  await assert.rejects(() => publishGitHubWriteback({
    provider: providerFixture({ contentsWrite: false }),
    coordinator, projectId, missionId, repository: 'Neuralwiz/nyaninja',
    baseSha, patchPath, patchSha256, title: 'Repair recovery', body: 'Bounded fix.',
    readPatch: async () => patch
  }), /GITHUB_CONTENTS_WRITE_UNAVAILABLE/);

  await assert.rejects(() => publishGitHubWriteback({
    provider: providerFixture({ defaultSha: '9'.repeat(40) }),
    coordinator, projectId, missionId, repository: 'Neuralwiz/nyaninja',
    baseSha, patchPath, patchSha256, title: 'Repair recovery', body: 'Bounded fix.',
    readPatch: async () => patch
  }), /GITHUB_BASE_STALE/);
});

test('publish opens one pull request and a resumed publish reuses it', async () => {
  const coordinator = memoryCoordinator();
  const provider = providerFixture();
  const first = await publishGitHubWriteback({
    provider, coordinator, projectId, missionId, repository: 'Neuralwiz/nyaninja',
    baseSha, patchPath, patchSha256, title: 'Repair recovery', body: 'Bounded fix.',
    readPatch: async () => patch
  });
  assert.equal(first.status, 'published');
  assert.equal(first.replayed, false);
  assert.equal(first.commitSha, 'f'.repeat(40));
  assert.equal(first.pullRequestNumber, 12);
  assert.equal(first.defaultBranchUpdated, false);
  assert.equal(first.checks.status, 'not_run');
  assert.equal(provider.state.commits, 1);
  assert.equal(provider.state.createdPulls, 1);

  const second = await publishGitHubWriteback({
    provider, coordinator, projectId, missionId, repository: 'Neuralwiz/nyaninja',
    baseSha, patchPath, patchSha256, title: 'Repair recovery', body: 'Bounded fix.',
    readPatch: async () => patch
  });
  assert.equal(second.replayed, true);
  assert.equal(second.pullRequestNumber, 12);
  assert.equal(provider.state.commits, 1);
  assert.equal(provider.state.createdPulls, 1);
});

test('interrupted publish finishes the existing branch without a second pull request', async () => {
  const coordinator = memoryCoordinator();
  const writebackId = githubWritebackId({
    projectId, missionId, repository: 'Neuralwiz/nyaninja', baseSha, patchSha256
  });
  const headBranch = githubWritebackBranch(writebackId);
  await coordinator.putGitHubWriteback({
    projectId, writebackId, missionId, repository: 'Neuralwiz/nyaninja', baseSha,
    defaultBranch: 'main', headBranch, patchPath, patchSha256, status: 'publishing',
    commitSha: 'f'.repeat(40)
  });
  const provider = providerFixture({
    branchSha: 'f'.repeat(40),
    pulls: [{ number: 12, url: 'https://github.com/Neuralwiz/nyaninja/pull/12', headSha: 'f'.repeat(40) }]
  });
  const resumed = await publishGitHubWriteback({
    provider, coordinator, projectId, missionId, repository: 'Neuralwiz/nyaninja',
    baseSha, patchPath, patchSha256, title: 'Repair recovery', body: 'Bounded fix.',
    readPatch: async () => patch
  });
  assert.equal(resumed.replayed, true);
  assert.equal(resumed.pullRequestNumber, 12);
  assert.equal(provider.state.commits, 0);
  assert.equal(provider.state.createdPulls, 0);

  const verified = await verifyGitHubWriteback({ provider, coordinator, projectId, writebackId });
  assert.equal(verified.branchMatches, true);
  assert.equal(verified.checks.status, 'not_run');
  assert.equal(verified.verified, false);
});

test('interrupted publication never adopts an unrelated pull request', async () => {
  const coordinator = memoryCoordinator();
  const writebackId = githubWritebackId({
    projectId, missionId, repository: 'Neuralwiz/nyaninja', baseSha, patchSha256
  });
  const headBranch = githubWritebackBranch(writebackId);
  await coordinator.putGitHubWriteback({
    projectId, writebackId, missionId, repository: 'Neuralwiz/nyaninja', baseSha,
    defaultBranch: 'main', headBranch, patchPath, patchSha256, status: 'publishing',
    commitSha: 'f'.repeat(40)
  });
  const provider = providerFixture({
    branchSha: 'f'.repeat(40),
    pulls: [{ number: 99, url: 'https://github.com/Neuralwiz/nyaninja/pull/99', headSha: '1'.repeat(40) }]
  });
  await assert.rejects(() => publishGitHubWriteback({
    provider, coordinator, projectId, missionId, repository: 'Neuralwiz/nyaninja',
    baseSha, patchPath, patchSha256, title: 'Repair recovery', body: 'Bounded fix.',
    readPatch: async () => patch
  }), /GITHUB_BRANCH_DIVERGED|GITHUB_WRITEBACK_PULL_MISMATCH/);
  assert.equal(provider.state.createdPulls, 0);
});

test('a diverged mission branch fails closed', async () => {
  const coordinator = memoryCoordinator();
  await assert.rejects(() => publishGitHubWriteback({
    provider: providerFixture({ branchSha: '1'.repeat(40) }),
    coordinator, projectId, missionId, repository: 'Neuralwiz/nyaninja',
    baseSha, patchPath, patchSha256, title: 'Repair recovery', body: 'Bounded fix.',
    readPatch: async () => patch
  }), /GITHUB_BRANCH_DIVERGED/);
});

test('writeback publish stays pending until the owner approves the exact patch', async () => {
  const coordinator = memoryCoordinator();
  const gate = await authorizeGitHubWriteback({
    coordinator, projectId, missionId,
    arguments: {
      repository: 'Neuralwiz/nyaninja', baseSha, patchPath, patchSha256,
      title: 'Repair recovery', body: 'Bounded fix.'
    },
    readPatch: async () => patch
  });
  assert.equal(gate.decision.requiresApproval, true);
  assert.equal(gate.approvalRequest.toolName, 'github_writeback_publish');
});

test('writeback store keeps one receipt per project and writeback id', () => {
  const values = new Map();
  const store = createGitHubWritebackStore({
    storage: {
      transactionSync(callback) { return callback(); },
      kv: {
        get(key) { return values.has(key) ? structuredClone(values.get(key)) : undefined; },
        put(key, value) { values.set(key, structuredClone(value)); }
      }
    },
    now: () => 1000
  });
  const writebackId = '1'.repeat(32);
  store.put({
    projectId, writebackId, missionId, repository: 'Neuralwiz/nyaninja',
    baseSha, patchSha256, status: 'prepared'
  });
  assert.equal(store.get({ projectId, writebackId }).status, 'prepared');
  assert.equal(store.get({ projectId: 'f'.repeat(32), writebackId }), null);
});

test('public GitHub provider exposes no write methods', () => {
  const provider = createGitHubPublicRepositoryProvider({ fetchImpl: async () => { throw new Error('unused'); } });
  assert.equal(typeof provider.createGitCommit, 'undefined');
  assert.equal(typeof provider.createPullRequest, 'undefined');
});

test('owner chat can expose writeback while delegated grants stay read-only', async () => {
  const source = await readFile(new URL('../src/runner/worker-api.mjs', import.meta.url), 'utf8');
  const preflight = await readFile(new URL('../src/runner/chat-route-and-preflight.mjs', import.meta.url), 'utf8');
  assert.match(source, /composeChatToolCapabilities\(/);
  assert.match(preflight, /!agentGrant && missionId && missionRunStarted \? \['github.writeback'\]/);
  assert.match(source, /delegatedGrantChatCapabilities\(agentGrant\)/);
  assert.match(source, /DELEGATED_AGENT_SCOPE_DENIED/);
  assert.match(source, /OPS_CLOUDFLARE_WRITE_CAPABILITIES/);
});
