import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { canonicalJson } from '../src/core/journal.mjs';
import {
  createMissionRunnerJobResolver,
  createMissionRunnerRuntimeBinding,
  parseMissionRunnerCapabilityBindings
} from '../src/runner/mission-runner-runtime-binding.mjs';
import { githubRepositoryWorkspaceImportId } from '../src/runner/github-repository-workspace-bridge.mjs';

const digest = value => createHash('sha256').update(canonicalJson(value)).digest('hex');
const projectId = 'a'.repeat(32);
const capabilityBindings = [{
  capabilityId: 'code.repair', capabilityVersion: '1',
  repository: 'Neuralwiz/nyaninja',
  taskKind: 'source-repair',
  instructions: 'Apply the requested bounded source repair. Preserve unrelated behavior.',
  allowedWritePaths: ['src/core', 'test'],
  evaluator: {
    id: 'node-test-suite-v1',
    sha256: 'b'.repeat(64),
    argv: ['node', '--test', 'test/mission-task-runner-executor.test.mjs']
  }
}];

function makeSnapshot({ repository = 'Neuralwiz/nyaninja', commit = 'c'.repeat(40), status = 'ready' } = {}) {
  const manifest = {
    schema: 'nyaninja/github-repository-manifest/v1', provider: 'github',
    repository, repositoryId: 123, requestedRef: 'main',
    resolvedCommitSha: commit, upstreamTreeSha: 'd'.repeat(40),
    defaultBranch: 'main', files: [{ path: 'src/index.mjs', sha: 'e'.repeat(40), size: 12, mode: '100644' }],
    fileCount: 1, totalBytes: status === 'ready_with_protected_exclusions' ? 20 : 12,
    excludedPaths: status === 'ready_with_protected_exclusions' ? ['.env'] : [], unsupportedPaths: [],
    complete: true, status
  };
  return {
    schema: 'nyaninja/github-repository-snapshot-record/v1',
    projectId, snapshotId: '12345678-1234-4234-8234-123456789abc',
    manifestSha256: digest(manifest), repository, resolvedCommitSha: commit,
    upstreamTreeSha: 'd'.repeat(40), status, fileCount: 1, totalBytes: manifest.totalBytes,
    createdAt: 1, manifest
  };
}

function makeCoordinator({ record = makeSnapshot(), workspace = {
  schema: 'nyaninja/project-execution-snapshot/v1',
  snapshotId: 'f'.repeat(32), revision: 7, manifestSha256: '1'.repeat(64)
} } = {}) {
  const calls = [];
  const importId = githubRepositoryWorkspaceImportId({
    projectId, snapshotId: record.snapshotId, repository: record.repository,
    commitSha: record.resolvedCommitSha, treeSha: record.upstreamTreeSha,
    manifestSha256: record.manifestSha256
  });
  const importReceipt = {
    status: 'imported', projectId, snapshotId: record.snapshotId, importId,
    repository: record.repository, commitSha: record.resolvedCommitSha,
    treeSha: record.upstreamTreeSha, manifestSha256: record.manifestSha256,
    receiptSha256: '2'.repeat(64), revision: 7
  };
  return {
    calls,
    async listGitHubRepositorySnapshots(input) {
      calls.push(['list', input]);
      return [{
        snapshotId: record.snapshotId,
        repository: record.repository,
        resolvedCommitSha: record.resolvedCommitSha
      }];
    },
    async getGitHubRepositorySnapshot(input) {
      calls.push(['get', input]);
      return record;
    },
    async getWorkspaceRepositoryImportReceipt(input) {
      calls.push(['import-receipt', input]);
      return importReceipt;
    },
    async verifyWorkspaceRepositoryImportReceipt(input) {
      calls.push(['verify-import', input]);
      return { receipt: importReceipt, verification: { status: 'verified', receiptSha256: importReceipt.receiptSha256 } };
    },
    async createWorkspaceExecutionSnapshot() {
      calls.push(['workspace']);
      return workspace;
    },
    async enqueue() { throw new Error('not used by resolver tests'); }
  };
}

test('trusted resolver selects only the configured repository snapshot and pins exact commit and evaluator', async () => {
  const coordinator = makeCoordinator();
  const resolver = createMissionRunnerJobResolver({ coordinator, capabilityBindings });
  const result = await resolver({
    projectId,
    task: {
      id: 'repair-1', goal: 'Fix the failing parser test.',
      capability: { id: 'code.repair', version: '1' }
    }
  });
  assert.equal(result.source.repository, 'Neuralwiz/nyaninja');
  assert.equal(result.source.commitSha, 'c'.repeat(40));
  assert.deepEqual(result.task.allowedWritePaths, ['src/core', 'test']);
  assert.match(result.task.instructions, /Fix the failing parser test/);
  assert.deepEqual(result.evaluator, capabilityBindings[0].evaluator);
  assert.deepEqual(result.workspaceSnapshot, {
    snapshotId: 'f'.repeat(32), revision: 7, manifestSha256: '1'.repeat(64)
  });
  assert.deepEqual(coordinator.calls.map(item => item[0]), ['list', 'get', 'import-receipt', 'verify-import', 'workspace']);
});

test('resolver binds snapshot selection to the committed task revision', async () => {
  const older = makeSnapshot({ commit: '1'.repeat(40) });
  older.snapshotId = 'aaaaaaaa-1234-4234-8234-123456789abc';
  const current = makeSnapshot({ commit: 'c'.repeat(40) });
  const coordinator = makeCoordinator({ record: current });
  coordinator.listGitHubRepositorySnapshots = async () => [
    { snapshotId: older.snapshotId, repository: older.repository, resolvedCommitSha: older.resolvedCommitSha },
    { snapshotId: current.snapshotId, repository: current.repository, resolvedCommitSha: current.resolvedCommitSha }
  ];
  coordinator.getGitHubRepositorySnapshot = async ({ snapshotId }) =>
    snapshotId === current.snapshotId ? current : older;
  const resolver = createMissionRunnerJobResolver({ coordinator, capabilityBindings });
  const result = await resolver({
    projectId,
    task: {
      id: 'repair-1', goal: 'Fix the failing parser test.',
      capability: { id: 'code.repair', version: '1' },
      context: { commitSha: 'c'.repeat(40) }
    }
  });
  assert.equal(result.source.commitSha, 'c'.repeat(40));
  await assert.rejects(() => resolver({
    projectId,
    task: {
      id: 'repair-1', goal: 'Fix the failing parser test.',
      capability: { id: 'code.repair', version: '1' }
    }
  }), /MISSION_RUNNER_REPOSITORY_SNAPSHOT_AMBIGUOUS/);
});

test('resolver rejects a repository snapshot whose manifest digest was altered', async () => {
  const record = makeSnapshot();
  record.manifestSha256 = '9'.repeat(64);
  const coordinator = makeCoordinator({ record });
  const resolver = createMissionRunnerJobResolver({ coordinator, capabilityBindings });
  await assert.rejects(() => resolver({
    projectId, task: { id: 'repair-1', goal: 'Fix test', capability: { id: 'code.repair', version: '1' } }
  }), /MISSION_RUNNER_REPOSITORY_SNAPSHOT_DIGEST_MISMATCH/);
  assert.equal(coordinator.calls.some(item => item[0] === 'workspace'), false);
});

test('resolver rejects incomplete or mismatched repository snapshots', async () => {
  for (const record of [
    makeSnapshot({ status: 'incomplete_unsupported_entries' }),
    makeSnapshot({ repository: 'someone/else' })
  ]) {
    const coordinator = makeCoordinator({ record });
    const resolver = createMissionRunnerJobResolver({ coordinator, capabilityBindings });
    await assert.rejects(() => resolver({
      projectId, task: { id: 'repair-1', goal: 'Fix test', capability: { id: 'code.repair', version: '1' } }
    }));
    assert.equal(coordinator.calls.some(item => item[0] === 'workspace'), false);
  }
});

test('resolver rejects missing snapshots and unknown capabilities without creating a workspace snapshot', async () => {
  const coordinator = makeCoordinator();
  coordinator.listGitHubRepositorySnapshots = async () => [];
  const resolver = createMissionRunnerJobResolver({ coordinator, capabilityBindings });
  await assert.rejects(() => resolver({
    projectId, task: { id: 'repair-1', goal: 'Fix test', capability: { id: 'code.repair', version: '1' } }
  }), /MISSION_RUNNER_REPOSITORY_SNAPSHOT_NOT_FOUND/);
  await assert.rejects(() => resolver({
    projectId, task: { id: 'repair-1', goal: 'Fix test', capability: { id: 'other', version: '1' } }
  }), /MISSION_RUNNER_CAPABILITY_NOT_CONFIGURED/);
  assert.equal(coordinator.calls.some(item => item[0] === 'workspace'), false);
});

test('resolver rejects workspace changes made after the GitHub import receipt', async () => {
  const coordinator = makeCoordinator({ workspace: {
    schema: 'nyaninja/project-execution-snapshot/v1',
    snapshotId: 'f'.repeat(32), revision: 8, manifestSha256: '1'.repeat(64)
  } });
  const resolver = createMissionRunnerJobResolver({ coordinator, capabilityBindings });
  await assert.rejects(() => resolver({
    projectId, task: { id: 'repair-1', goal: 'Fix test', capability: { id: 'code.repair', version: '1' } }
  }), /MISSION_RUNNER_WORKSPACE_IMPORT_REVISION_MISMATCH/);
});

test('resolver rejects invalid workspace snapshot metadata', async () => {
  const coordinator = makeCoordinator({ workspace: {
    schema: 'nyaninja/project-execution-snapshot/v1',
    snapshotId: 'not-a-snapshot', revision: -1, manifestSha256: 'bad'
  } });
  const resolver = createMissionRunnerJobResolver({ coordinator, capabilityBindings });
  await assert.rejects(() => resolver({
    projectId, task: { id: 'repair-1', goal: 'Fix test', capability: { id: 'code.repair', version: '1' } }
  }), /MISSION_RUNNER_WORKSPACE_SNAPSHOT_INVALID/);
});

test('runtime binding remains disabled without operator configuration and parses strict config', () => {
  const disabled = createMissionRunnerRuntimeBinding({ coordinator: {}, encodedCapabilityBindings: null });
  assert.equal(disabled.runnerExecutor, null);
  assert.deepEqual(disabled.capabilityBindings, []);
  assert.equal(parseMissionRunnerCapabilityBindings(JSON.stringify(capabilityBindings)).length, 1);
  assert.throws(() => parseMissionRunnerCapabilityBindings(JSON.stringify([
    capabilityBindings[0], capabilityBindings[0]
  ])), /MISSION_RUNNER_CAPABILITY_CONFIG_DUPLICATE/);
  assert.throws(() => parseMissionRunnerCapabilityBindings(JSON.stringify([{
    ...capabilityBindings[0], allowedWritePaths: ['../outside']
  }])), /MISSION_RUNNER_CAPABILITY_CONFIG_INVALID/);
});

test('resolver accepts complete snapshots with protected files excluded from materialization', async () => {
  const record = makeSnapshot({ status: 'ready_with_protected_exclusions' });
  const coordinator = makeCoordinator({ record });
  const resolver = createMissionRunnerJobResolver({ coordinator, capabilityBindings });
  const result = await resolver({
    projectId, task: { id: 'repair-1', goal: 'Fix test', capability: { id: 'code.repair', version: '1' } }
  });
  assert.equal(result.source.commitSha, 'c'.repeat(40));
});
