import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { RunJournal, canonicalJson, memoryJournalStore } from '../src/core/journal.mjs';
import { compileMissionPlan } from '../src/core/mission-task-graph.mjs';
import { composeSourceKnowledgeState } from '../src/core/investigation-target.mjs';
import { engineeringFeedback } from '../src/runner/engineering-proof-integration.mjs';
import { projectMutation } from '../src/runner/project-outcome.mjs';
import { createGitHubRepositoryProvider } from '../src/runner/github-repository-provider.mjs';
import { authorizeGitHubWriteback } from '../src/runner/github-writeback.mjs';
import {
  LABORATORY_MISSION_CAPABILITY_PROFILES,
  createLaboratoryMissionVerifierTools,
  findVerifiedLaboratoryPatch,
  revisionEvaluationPassed
} from '../src/runner/mission-laboratory-bindings.mjs';

const PROJECT = 'a'.repeat(32);
const MISSION = 'mission-evidence';
const COMMIT = 'b'.repeat(40);
const PATCH = 'c'.repeat(64);
const CONTRACT = 'd'.repeat(64);
const digest = value => createHash('sha256').update(canonicalJson(value)).digest('hex');
const identity = { projectId: PROJECT, missionId: MISSION, repository: 'Neuralwiz/nyaninja', commitSha: COMMIT, patchSha256: PATCH };

function taskFixture(mutate = () => {}) {
  const compiledPlan = compileMissionPlan({
    plan: {
      schema: 'nyaninja/mission-plan/v1', projectId: PROJECT, missionId: MISSION, maxParallelism: 1,
      tasks: [{
        id: 'verify', goal: 'Verify the patch.', capability: { id: 'laboratory.verify', version: '1.0.0' },
        risk: 'write', permissions: ['process.execute', 'workspace.read'], dependsOn: [],
        context: { toolArguments: { commitSha: COMMIT, allowedWritePaths: ['src/a.mjs'], candidateId: 'c1', acceptanceTests: ['test/a.test.mjs'], verificationScope: 'focused' } },
        resultSchema: 'nyaninja/mission-task-result/v1'
      }]
    },
    capabilityProfiles: LABORATORY_MISSION_CAPABILITY_PROFILES
  });
  const result = { status: 'inspected', repository: 'Neuralwiz/nyaninja', commitSha: COMMIT, patchSha256: PATCH, evaluationStatus: 'passed' };
  const resultDigest = digest(result);
  const state = {
    status: 'completed', result, resultDigest, completedAt: '2026-12-29T10:00:00.000Z',
    verification: { status: 'passed', resultDigest, verifier: 'mission_verify_laboratory_verify@1.0.0' }
  };
  const mission = { projectId: PROJECT, missionId: MISSION, compiledPlan, planDigest: compiledPlan.planDigest };
  mutate({ state, mission });
  return {
    async getMission() { return mission; },
    async getMissionTaskStates() { return { verify: state }; },
    async listMissionEvents() { return []; },
    async listJournalEntries() { return []; }
  };
}

test('writeback evidence accepts only a bound, passed Laboratory task for the exact patch', async () => {
  const accepted = await findVerifiedLaboratoryPatch({ coordinator: taskFixture(), ...identity });
  assert.equal(accepted.status, 'passed');
  assert.equal(accepted.taskId, 'verify');

  const rejected = [
    ['other patch', taskFixture(), { patchSha256: 'e'.repeat(64) }],
    ['other base', taskFixture(), { commitSha: 'f'.repeat(40) }],
    ['other repository', taskFixture(), { repository: 'someone/else' }],
    ['tampered result', taskFixture(({ state }) => { state.result.extra = true; })],
    ['unbound verdict', taskFixture(({ state }) => { state.verification.resultDigest = 'e'.repeat(64); })],
    ['wrong verifier', taskFixture(({ state }) => { state.verification.verifier = 'mission_verify_laboratory_export@1.0.0'; })],
    ['evaluator not run', taskFixture(({ state }) => {
      state.result.evaluationStatus = 'not_run';
      state.resultDigest = digest(state.result);
      state.verification.resultDigest = state.resultDigest;
    })],
    ['failed verdict', taskFixture(({ state }) => { state.verification.status = 'failed'; })],
    ['stale plan', taskFixture(({ mission }) => { mission.planDigest = 'e'.repeat(64); })],
    ['unreadable history', { ...taskFixture(), async listMissionEvents() { throw new Error('down'); } }]
  ];
  for (const [label, coordinator, override] of rejected) {
    const verdict = await findVerifiedLaboratoryPatch({ coordinator, ...identity, ...override });
    assert.notEqual(verdict.status, 'passed', label);
  }
});

function labReceipt(overrides = {}) {
  return {
    kind: 'tool', name: 'laboratory_verify', status: 'ok',
    input: { candidateId: 'c1', artifactDigest: PATCH },
    output: {
      status: 'ok', contractDigest: CONTRACT,
      verification: { status: 'accepted', independent: true, revisionBound: true, contractDigest: CONTRACT, commitSha: COMMIT, patchSha256: PATCH, ...overrides }
    }
  };
}

async function journalFixture(receipts, { owner = MISSION } = {}) {
  const store = memoryJournalStore();
  const journal = new RunJournal({ runId: 'chat-prior', store, projectId: PROJECT, missionId: owner });
  for (const receipt of receipts) await journal.append(receipt);
  const entries = await store.list('run:chat-prior:');
  return {
    entries,
    coordinator: {
      async getMission() { return { projectId: PROJECT, missionId: MISSION }; },
      async listMissionEvents() { return [{ type: 'mission.agent_run_started', payload: { runId: 'chat-prior' } }]; },
      async listJournalEntries() { return entries; }
    }
  };
}

test('writeback evidence from an earlier run requires an intact journal and the newest verdict', async () => {
  const good = await journalFixture([labReceipt()]);
  const accepted = await findVerifiedLaboratoryPatch({ coordinator: good.coordinator, ...identity });
  assert.equal(accepted.status, 'passed');
  assert.equal(accepted.runId, 'chat-prior');

  const tampered = await journalFixture([labReceipt()]);
  tampered.entries[0] = { ...tampered.entries[0], status: 'ok', output: { ...tampered.entries[0].output, forged: true } };
  assert.equal((await findVerifiedLaboratoryPatch({ coordinator: tampered.coordinator, ...identity })).reason, 'LABORATORY_EVIDENCE_UNAVAILABLE');

  const foreign = await journalFixture([labReceipt()], { owner: 'mission-other' });
  assert.notEqual((await findVerifiedLaboratoryPatch({ coordinator: foreign.coordinator, ...identity })).status, 'passed');

  const unbound = await journalFixture([labReceipt({ revisionBound: false })]);
  assert.equal((await findVerifiedLaboratoryPatch({ coordinator: unbound.coordinator, ...identity })).status, 'not_run');

  const later = await journalFixture([labReceipt(), labReceipt({ status: 'failed', revisionBound: false })]);
  assert.equal((await findVerifiedLaboratoryPatch({ coordinator: later.coordinator, ...identity })).status, 'failed');
});

test('a revision evaluation passes only when the sandbox accepted this exact patch', () => {
  const evaluation = { status: 'passed', testPassed: true, independent: true, evaluatorId: 'NyaNinjaRepairSandbox', contractDigest: CONTRACT, commitSha: COMMIT, patchSha256: PATCH, verification: { status: 'accepted' } };
  const expected = { commitSha: COMMIT, patchSha256: PATCH };
  assert.equal(revisionEvaluationPassed(evaluation, expected), true);
  for (const change of [{ status: 'failed' }, { independent: false }, { evaluatorId: 'constructor' }, { patchSha256: 'e'.repeat(64) },
    { commitSha: 'e'.repeat(40) }, { verification: { status: 'rejected' } }, { contractDigest: null }]) {
    assert.equal(revisionEvaluationPassed({ ...evaluation, ...change }, expected), false, JSON.stringify(change));
  }
});

test('writeback authorization refuses mismatched verification before creating a permit', async () => {
  const patch = 'diff --git a/src/core/execution-recovery.mjs b/src/core/execution-recovery.mjs\n--- a/src/core/execution-recovery.mjs\n+++ b/src/core/execution-recovery.mjs\n@@ -1 +1 @@\n-a\n+b\n';
  const patchSha256 = createHash('sha256').update(patch).digest('hex');
  const coordinator = {
    async getGitHubWriteback() { return null; },
    async createOwnerPermit() { throw new Error('permit must not be created'); }
  };
  const gate = await authorizeGitHubWriteback({
    coordinator, projectId: PROJECT, missionId: MISSION, readPatch: async () => patch,
    arguments: { repository: 'Neuralwiz/nyaninja', baseSha: COMMIT, patchPath: 'self-repair/x.patch', patchSha256, title: 't', body: 'b' },
    verifyPatch: async () => ({ status: 'passed', commitSha: COMMIT, patchSha256: PATCH })
  });
  assert.equal(gate.decision.allowed, false);
  assert.equal(gate.decision.reason, 'GITHUB_WRITEBACK_VERIFICATION_REQUIRED');
});

test('repository grant reads GitHub App installation permissions and the user push right', async () => {
  const grantFor = async ({ app, push = true, listed = true }) => {
    const routes = {
      '/repos/Neuralwiz/nyaninja': { full_name: 'Neuralwiz/nyaninja', default_branch: 'main', private: false, permissions: { admin: false, push, pull: true } },
      '/user/installations': { installations: [{ id: 7, account: { login: 'Neuralwiz' }, permissions: app }] },
      '/user/installations/7/repositories': { repositories: listed ? [{ full_name: 'Neuralwiz/nyaninja' }] : [] }
    };
    const provider = createGitHubRepositoryProvider({
      accessToken: 'ghu_test_token_123456',
      fetchImpl: async url => Response.json(routes[new URL(url).pathname])
    });
    return provider.readRepositoryGrant('Neuralwiz/nyaninja');
  };
  const write = { contents: 'write', pull_requests: 'write', metadata: 'read' };
  assert.equal((await grantFor({ app: write })).contentsWrite, true);
  assert.equal((await grantFor({ app: write })).pullRequestWrite, true);
  assert.equal((await grantFor({ app: { contents: 'read' } })).contentsWrite, false);
  assert.equal((await grantFor({ app: write, push: false })).contentsWrite, false);
  assert.equal((await grantFor({ app: write, listed: false })).contentsWrite, false);
  assert.equal((await grantFor({ app: { contents: 'write' } })).pullRequestWrite, false);
});

test('Laboratory verifiers refuse a fence that belongs to another Mission', async () => {
  const [verifier] = createLaboratoryMissionVerifierTools({
    executionAgent: { async inspectProductSource() { throw new Error('must not inspect'); } },
    projectCoordinator: {},
    getMissionFence: () => ({ missionId: 'mission-other' })
  });
  const verdict = await verifier.execute({ missionId: MISSION, resultDigest: PATCH });
  assert.equal(verdict.status, 'failed');
});

test('source knowledge counts Laboratory reads and leading reads in a successful chain', () => {
  const checkout = { kind: 'tool', name: 'product_source_checkout', status: 'ok', output: { commitSha: COMMIT } };
  const terminal = command => ({ kind: 'tool', name: 'terminal_exec', status: 'ok', input: { command, cwd: '/opt/nyaninja-source' }, output: { success: true, exitCode: 0, stdout: 'x' } });
  assert.equal(composeSourceKnowledgeState([checkout, terminal('cat src/a.mjs && node --test test/a.test.mjs')]).sourceRead, true);
  for (const command of ['node --test && cat src/a.mjs', 'cat src/a.mjs && true || echo x', 'cat src/a.mjs && x > y', 'cat src/a.mjs &&']) {
    assert.equal(composeSourceKnowledgeState([checkout, terminal(command)]).sourceRead, false, command);
  }
  const inspect = content => ({ kind: 'tool', name: 'mission_laboratory_inspect', status: 'ok', input: { path: 'src/a.mjs', commitSha: COMMIT },
    output: { path: 'src/a.mjs', commitSha: COMMIT, sha256: PATCH, content, verification: 'passed', resultDigest: CONTRACT } });
  assert.equal(composeSourceKnowledgeState([inspect('before'), inspect('after')]).sourceRead, true);
  const unverified = inspect('x');
  unverified.output.verification = 'failed';
  assert.equal(composeSourceKnowledgeState([unverified]).sourceRead, false);
});

test('saving the tested patch keeps its check, and a later construction invalidates it', () => {
  const cwd = '/opt/nyaninja-missions/m1/source';
  const check = { id: 'r1', kind: 'tool', name: 'terminal_exec', status: 'ok', input: { command: 'node --test test/a.test.mjs', cwd },
    output: { success: true, exitCode: 0, stdout: 'ok', session: { cwd }, workspaceRevision: 1, patchSha256: PATCH, checkInputsDigest: CONTRACT,
      workspaceSync: { complete: true, exportComplete: true, rejected: [], saved: [], deleted: [], revision: 1 } } };
  const save = sha => ({ id: 'r2', kind: 'tool', name: 'product_source_save_patch', status: 'ok', output: { status: 'saved', sha256: sha, commitSha: COMMIT } });
  assert.equal(engineeringFeedback([check, save(PATCH)], 2).checks[0].stale, false);
  assert.equal(engineeringFeedback([check, save('e'.repeat(64))], 2).checks[0].stale, true);
  const construct = { id: 'r3', kind: 'tool', name: 'mission_laboratory_construct', status: 'ok', output: { status: 'applied' } };
  assert.equal(engineeringFeedback([check, save(PATCH), construct], 2).next, 'verify');
  assert.equal(projectMutation({ kind: 'tool', name: 'terminal_exec', status: 'ok', input: { command: 'sed -i s/a/b/ x', cwd }, output: { session: { cwd } } }), true);
});
