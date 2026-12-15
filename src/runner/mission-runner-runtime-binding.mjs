import { createHash } from 'node:crypto';
import { canonicalJson } from '../core/journal.mjs';
import { createMissionTaskRunnerExecutor } from './mission-task-runner-executor.mjs';

const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const fail = code => { throw new Error(code); };
const sha256 = /^[a-f0-9]{64}$/;
const repositoryPattern = /^[A-Za-z0-9_.-]{1,100}\/[A-Za-z0-9_.-]{1,100}$/;

function validateBinding(binding) {
  if (!isRecord(binding) ||
      typeof binding.capabilityId !== 'string' || !/^[a-z][a-z0-9._-]{1,63}$/.test(binding.capabilityId) ||
      typeof binding.capabilityVersion !== 'string' || !/^[A-Za-z0-9._+-]{1,64}$/.test(binding.capabilityVersion) ||
      typeof binding.repository !== 'string' || !repositoryPattern.test(binding.repository) ||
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
      typeof record.snapshotId !== 'string' || !/^[a-f0-9-]{36}$/.test(record.snapshotId) ||
      record.repository?.toLowerCase() !== binding.repository.toLowerCase() ||
      typeof record.resolvedCommitSha !== 'string' || !/^[a-f0-9]{40}$/.test(record.resolvedCommitSha) ||
      typeof record.manifestSha256 !== 'string' || !sha256.test(record.manifestSha256) ||
      !isRecord(manifest) || manifest.schema !== 'nyaninja/github-repository-manifest/v1' ||
      manifest.provider !== 'github' || manifest.repository !== record.repository ||
      manifest.resolvedCommitSha !== record.resolvedCommitSha ||
      manifest.status !== record.status || manifest.complete !== true ||
      !['ready', 'ready_with_protected_exclusions'].includes(manifest.status) ||
      !Array.isArray(manifest.files) || !Number.isSafeInteger(manifest.fileCount) ||
      manifest.fileCount !== manifest.files.length || !Number.isSafeInteger(manifest.totalBytes) || manifest.totalBytes < 0) fail('MISSION_RUNNER_REPOSITORY_SNAPSHOT_INVALID');
  // The provider computes this digest over canonical JSON. Recompute it here so
  // a stale/corrupt DO record cannot silently become the trusted source revision.
  const digest = globalDigest(manifest);
  if (digest !== record.manifestSha256) fail('MISSION_RUNNER_REPOSITORY_SNAPSHOT_DIGEST_MISMATCH');
}

function globalDigest(value) {
  // Keep the hash implementation local to avoid accepting a digest supplied by a caller.
  return createHash('sha256').update(canonicalJson(value)).digest('hex');
}
