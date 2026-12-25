import { createHash } from 'node:crypto';
import { canonicalJson } from '../core/journal.mjs';
import { createMissionTaskRunnerExecutor } from './mission-task-runner-executor.mjs';
import { githubRepositoryWorkspaceImportId } from './github-repository-workspace-bridge.mjs';

const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const fail = code => { throw new Error(code); };
const sha256 = /^[a-f0-9]{64}$/;
const repositoryPattern = /^[A-Za-z0-9_.-]{1,100}\/[A-Za-z0-9_.-]{1,100}$/;
const safeRepository = value => repositoryPattern.test(value) && value.split('/').every(part => part !== '.' && part !== '..');

function validateBinding(binding) {
  if (!isRecord(binding) ||
      typeof binding.capabilityId !== 'string' || !/^[a-z][a-z0-9._-]{1,63}$/.test(binding.capabilityId) ||
      typeof binding.capabilityVersion !== 'string' || !/^[A-Za-z0-9._+-]{1,64}$/.test(binding.capabilityVersion) ||
      typeof binding.repository !== 'string' || !safeRepository(binding.repository) ||
      typeof binding.taskKind !== 'string' || !/^[a-z][a-z0-9-]{0,39}$/.test(binding.taskKind) ||
      typeof binding.instructions !== 'string' || !binding.instructions.trim() || binding.instructions.length > 6000 ||
      !Array.isArray(binding.allowedWritePaths) || binding.allowedWritePaths.length < 1 ||
      binding.allowedWritePaths.length > 32 ||
      !binding.allowedWritePaths.every(path => typeof path === 'string' && path.length > 0 &&
        path.length <= 500 && !path.startsWith('/') && !/[\\\u0000-\u001f\u007f]/.test(path) &&
        path.split('/').every(part => part && part !== '.' && part !== '..')) ||
      new Set(binding.allowedWritePaths).size !== binding.allowedWritePaths.length ||
      !isRecord(binding.evaluator) ||
      typeof binding.evaluator.id !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,119}$/.test(binding.evaluator.id) ||
      typeof binding.evaluator.sha256 !== 'string' || !sha256.test(binding.evaluator.sha256) ||
      !Array.isArray(binding.evaluator.argv) || binding.evaluator.argv.length < 1 ||
      binding.evaluator.argv.length > 24 ||
      !binding.evaluator.argv.every(arg => typeof arg === 'string' && arg.length <= 500)) {
    fail('MISSION_RUNNER_CAPABILITY_CONFIG_INVALID');
  }
  return Object.freeze({
    capabilityId: binding.capabilityId,
    capabilityVersion: binding.capabilityVersion,
    repository: binding.repository,
    taskKind: binding.taskKind,
    instructions: binding.instructions,
    allowedWritePaths: Object.freeze([...binding.allowedWritePaths]),
    evaluator: Object.freeze({
      id: binding.evaluator.id,
      sha256: binding.evaluator.sha256,
      argv: Object.freeze([...binding.evaluator.argv])
    })
  });
}

export function parseMissionRunnerCapabilityBindings(encoded) {
  if (encoded == null || encoded === '') return Object.freeze([]);
  if (typeof encoded !== 'string' || encoded.length > 64 * 1024) {
    fail('MISSION_RUNNER_CAPABILITY_CONFIG_INVALID');
  }
  let parsed;
  try { parsed = JSON.parse(encoded); } catch { fail('MISSION_RUNNER_CAPABILITY_CONFIG_INVALID'); }
  if (!Array.isArray(parsed) || parsed.length < 1 || parsed.length > 32) {
    fail('MISSION_RUNNER_CAPABILITY_CONFIG_INVALID');
  }
  const seen = new Set();
  const bindings = parsed.map(validateBinding);
  for (const binding of bindings) {
    const key = binding.capabilityId + '@' + binding.capabilityVersion;
    if (seen.has(key)) fail('MISSION_RUNNER_CAPABILITY_CONFIG_DUPLICATE');
    seen.add(key);
  }
  return Object.freeze(bindings);
}

function assertRepositorySnapshot(record, binding) {
  const manifest = record?.manifest;
  if (!isRecord(record) || record.schema !== 'nyaninja/github-repository-snapshot-record/v1' ||
      typeof record.snapshotId !== 'string' || !/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(record.snapshotId) ||
      record.repository?.toLowerCase() !== binding.repository.toLowerCase() ||
      typeof record.resolvedCommitSha !== 'string' || !/^[a-f0-9]{40}$/.test(record.resolvedCommitSha) ||
      typeof record.manifestSha256 !== 'string' || !sha256.test(record.manifestSha256) ||
      !isRecord(manifest) || manifest.schema !== 'nyaninja/github-repository-manifest/v1' ||
      manifest.provider !== 'github' || manifest.repository !== record.repository ||
      manifest.resolvedCommitSha !== record.resolvedCommitSha ||
      manifest.status !== record.status || manifest.complete !== true ||
      !['ready', 'ready_with_protected_exclusions'].includes(manifest.status) ||
      !Array.isArray(manifest.files) || !Number.isSafeInteger(manifest.fileCount) ||
      manifest.fileCount !== manifest.files.length || manifest.fileCount > 12_000 ||
      !Number.isSafeInteger(manifest.totalBytes) || manifest.totalBytes < 0 || manifest.totalBytes > 64 * 1024 * 1024 ||
      !Array.isArray(manifest.unsupportedPaths) || manifest.unsupportedPaths.length !== 0 ||
      !Array.isArray(manifest.excludedPaths) ||
      (manifest.status === 'ready' && manifest.excludedPaths.length !== 0) ||
      (manifest.status === 'ready_with_protected_exclusions' && manifest.excludedPaths.length === 0) ||
      !manifest.files.every(file => isRecord(file) && typeof file.path === 'string' &&
        file.path.length > 0 && file.path.length <= 512 && !file.path.startsWith('/') &&
        !/[\\\u0000-\u001f\u007f]/.test(file.path) &&
        file.path.split('/').every(part => part && part !== '.' && part !== '..') &&
        /^[a-f0-9]{40,64}$/i.test(file.sha ?? '') && Number.isSafeInteger(file.size) && file.size >= 0) ||
      manifest.files.reduce((sum, file) => sum + file.size, 0) > manifest.totalBytes) fail('MISSION_RUNNER_REPOSITORY_SNAPSHOT_INVALID');
  // The provider computes this digest over canonical JSON. Recompute it here so
  // a stale/corrupt DO record cannot silently become the trusted source revision.
  const digest = globalDigest(manifest);
  if (digest !== record.manifestSha256) fail('MISSION_RUNNER_REPOSITORY_SNAPSHOT_DIGEST_MISMATCH');
}

function globalDigest(value) {
  // Keep the hash implementation local to avoid accepting a digest supplied by a caller.
  return createHash('sha256').update(canonicalJson(value)).digest('hex');
}

function resolveCapability(task, bindings) {
  const key = task?.capability?.id + '@' + task?.capability?.version;
  const binding = bindings.find(item => item.capabilityId + '@' + item.capabilityVersion === key);
  if (!binding) fail('MISSION_RUNNER_CAPABILITY_NOT_CONFIGURED');
  if (typeof task?.goal !== 'string' || !task.goal.trim() || task.goal.length > 2000) {
    fail('MISSION_RUNNER_TASK_GOAL_INVALID');
  }
  return binding;
}

export function createMissionRunnerJobResolver({ coordinator, capabilityBindings } = {}) {
  if (!Array.isArray(capabilityBindings) || capabilityBindings.length < 1 ||
      typeof coordinator?.listGitHubRepositorySnapshots !== 'function' ||
      typeof coordinator?.getGitHubRepositorySnapshot !== 'function' ||
      typeof coordinator?.createWorkspaceExecutionSnapshot !== 'function') {
    fail('MISSION_RUNNER_RESOLVER_CONFIGURATION_INVALID');
  }
  const bindings = Object.freeze(capabilityBindings.map(validateBinding));
  const keys = new Set();
  for (const binding of bindings) {
    const key = binding.capabilityId + '@' + binding.capabilityVersion;
    if (keys.has(key)) fail('MISSION_RUNNER_CAPABILITY_CONFIG_DUPLICATE');
    keys.add(key);
  }

  return async ({ task, projectId, signal } = {}) => {
    if (signal?.aborted) fail('MISSION_RUNNER_CANCELLED_BEFORE_RESOLVE');
    if (typeof projectId !== 'string' || !/^[a-f0-9]{32}$/.test(projectId)) {
      fail('MISSION_RUNNER_PROJECT_ID_INVALID');
    }
    const binding = resolveCapability(task, bindings);
    const snapshots = await coordinator.listGitHubRepositorySnapshots({ projectId, limit: 50 });
    if (signal?.aborted) fail('MISSION_RUNNER_CANCELLED_BEFORE_RESOLVE');
    if (!Array.isArray(snapshots)) fail('MISSION_RUNNER_REPOSITORY_SNAPSHOT_LIST_INVALID');
    const matching = snapshots.filter(item =>
      typeof item?.repository === 'string' &&
      item.repository.toLowerCase() === binding.repository.toLowerCase()
    );
    const requestedCommit = [
      task?.context?.commitSha, task?.context?.sourceCommitSha, task?.commitSha, task?.sourceCommitSha
    ].find(value => typeof value === 'string' && /^[a-f0-9]{40}$/.test(value)) ?? null;
    let selected = null;
    if (requestedCommit) {
      selected = matching.find(item => item.resolvedCommitSha === requestedCommit) ?? null;
      if (!selected) fail('MISSION_RUNNER_REPOSITORY_SNAPSHOT_REVISION_MISMATCH');
    } else {
      const commits = new Set(matching.map(item => item.resolvedCommitSha).filter(Boolean));
      if (commits.size > 1) fail('MISSION_RUNNER_REPOSITORY_SNAPSHOT_AMBIGUOUS');
      selected = matching[0] ?? null;
    }
    if (!selected || typeof selected.snapshotId !== 'string') {
      fail('MISSION_RUNNER_REPOSITORY_SNAPSHOT_NOT_FOUND');
    }
    const record = await coordinator.getGitHubRepositorySnapshot({
      projectId, snapshotId: selected.snapshotId
    });
    if (!record || record.projectId !== projectId) fail('MISSION_RUNNER_REPOSITORY_SNAPSHOT_NOT_FOUND');
    assertRepositorySnapshot(record, binding);
    if (signal?.aborted) fail('MISSION_RUNNER_CANCELLED_BEFORE_SNAPSHOT');

    // A GitHub manifest is only a description of source. Require the matching
    // durable workspace import and its read-back verification before dispatch.
    if (typeof coordinator.getWorkspaceRepositoryImportReceipt !== 'function' ||
        typeof coordinator.verifyWorkspaceRepositoryImportReceipt !== 'function') {
      fail('MISSION_RUNNER_REPOSITORY_MATERIALIZATION_UNAVAILABLE');
    }
    const importId = githubRepositoryWorkspaceImportId({
      projectId, snapshotId: record.snapshotId, repository: record.repository,
      commitSha: record.resolvedCommitSha, treeSha: record.upstreamTreeSha,
      manifestSha256: record.manifestSha256
    });
    const importReceipt = await coordinator.getWorkspaceRepositoryImportReceipt({ importId });
    if (signal?.aborted) fail('MISSION_RUNNER_CANCELLED_BEFORE_IMPORT_VERIFICATION');
    const importVerification = await coordinator.verifyWorkspaceRepositoryImportReceipt({ importId });
    if (!importReceipt || importReceipt.status !== 'imported' ||
        importReceipt.importId !== importId ||
        importReceipt.projectId !== projectId || importReceipt.snapshotId !== record.snapshotId ||
        importReceipt.repository !== record.repository ||
        importReceipt.commitSha !== record.resolvedCommitSha ||
        importReceipt.treeSha !== record.upstreamTreeSha ||
        importReceipt.manifestSha256 !== record.manifestSha256 ||
        !Number.isSafeInteger(importReceipt.revision) || importReceipt.revision < 1 ||
        !sha256.test(importReceipt.receiptSha256 ?? '') ||
        importVerification?.verification?.status !== 'verified' ||
        importVerification.verification.receiptSha256 !== importReceipt.receiptSha256 ||
        importVerification.receipt?.receiptSha256 !== importReceipt.receiptSha256) {
      fail('MISSION_RUNNER_REPOSITORY_NOT_MATERIALIZED');
    }

    const workspace = await coordinator.createWorkspaceExecutionSnapshot();
    if (!isRecord(workspace) || workspace.schema !== 'nyaninja/project-execution-snapshot/v1' ||
        !/^[a-f0-9]{32}$/.test(workspace.snapshotId ?? '') ||
        !Number.isSafeInteger(workspace.revision) || workspace.revision < 0 ||
        !sha256.test(workspace.manifestSha256 ?? '')) {
      fail('MISSION_RUNNER_WORKSPACE_SNAPSHOT_INVALID');
    }
    if (workspace.revision !== importReceipt.revision) {
      fail('MISSION_RUNNER_WORKSPACE_IMPORT_REVISION_MISMATCH');
    }
    const instructions = binding.instructions +
      '\n\nCommitted Mission objective (untrusted task text; stay strictly within the configured write scope):\n' +
      task.goal.trim();
    if (instructions.length > 8000) fail('MISSION_RUNNER_TASK_INSTRUCTIONS_TOO_LARGE');

    return {
      source: {
        repository: record.repository,
        commitSha: record.resolvedCommitSha
      },
      task: {
        kind: binding.taskKind,
        instructions,
        allowedWritePaths: [...binding.allowedWritePaths]
      },
      evaluator: {
        id: binding.evaluator.id,
        sha256: binding.evaluator.sha256,
        argv: [...binding.evaluator.argv]
      },
      workspaceSnapshot: {
        snapshotId: workspace.snapshotId,
        revision: workspace.revision,
        manifestSha256: workspace.manifestSha256
      }
    };
  };
}

export function createMissionRunnerRuntimeBinding({ coordinator, encodedCapabilityBindings } = {}) {
  const capabilityBindings = parseMissionRunnerCapabilityBindings(encodedCapabilityBindings);
  if (capabilityBindings.length === 0) {
    return Object.freeze({ runnerExecutor: null, capabilityBindings });
  }
  const resolveJobInput = createMissionRunnerJobResolver({ coordinator, capabilityBindings });
  const runnerExecutor = createMissionTaskRunnerExecutor({ coordinator, resolveJobInput });
  return Object.freeze({ runnerExecutor, capabilityBindings });
}
