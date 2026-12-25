import { createHash } from 'node:crypto';
import { Buffer } from 'node:buffer';
import { lstat, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { authorizeProjectWorkspaceWrite, WRITE_POLICY_SCHEMA, normalizeProjectPath } from '../policy/write-scope.mjs';
import { materializeWorkspaceSnapshot } from './workspace-snapshot.mjs';

const sha256 = value => createHash('sha256').update(value).digest('hex');
const fail = code => { throw new Error(code); };
const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const MAX_ARTIFACT_FILES = 300;
const MAX_ARTIFACT_FILE_BYTES = 256 * 1024;
const MAX_ARTIFACT_TOTAL_BYTES = 4 * 1024 * 1024;

export async function captureRunnerCandidateFiles({ workspacePath, inputSnapshot, allowedWritePaths } = {}) {
  if (typeof workspacePath !== 'string' || !Array.isArray(inputSnapshot?.files) ||
      !Array.isArray(allowedWritePaths)) fail('RUNNER_ARTIFACT_CAPTURE_INPUT_INVALID');
  const root = await lstat(workspacePath);
  if (!root.isDirectory() || root.isSymbolicLink()) fail('RUNNER_ARTIFACT_WORKSPACE_INVALID');
  const original = new Map(inputSnapshot.files.map(file => [file.path, file.sha256]));
  const currentPaths = new Set();
  const portablePaths = new Set();
  const files = [];
  let totalBytes = 0;
  async function walk(directory, prefix = '') {
    const entries = await readdir(directory, { withFileTypes: true });
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      const relativePath = prefix ? prefix + '/' + entry.name : entry.name;
      const path = normalizeProjectPath(relativePath);
      const portablePath = path.toLocaleLowerCase('en-US');
      if (portablePaths.has(portablePath)) fail('RUNNER_ARTIFACT_PATH_COLLISION');
      portablePaths.add(portablePath);
      const absolute = join(directory, entry.name);
      const info = await lstat(absolute);
      if (info.isSymbolicLink()) fail('RUNNER_ARTIFACT_SYMLINK_DENIED');
      if (info.isDirectory()) { await walk(absolute, path); continue; }
      if (!info.isFile()) fail('RUNNER_ARTIFACT_SPECIAL_FILE_DENIED');
      if (files.length >= MAX_ARTIFACT_FILES || info.size > MAX_ARTIFACT_FILE_BYTES) fail('RUNNER_ARTIFACT_FILE_LIMIT');
      totalBytes += info.size;
      if (totalBytes > MAX_ARTIFACT_TOTAL_BYTES) fail('RUNNER_ARTIFACT_TOTAL_LIMIT');
      const bytes = new Uint8Array(await readFile(absolute));
      if (bytes.byteLength !== info.size) fail('RUNNER_ARTIFACT_FILE_CHANGED_DURING_CAPTURE');
      const fileDigest = sha256(bytes);
      currentPaths.add(path);
      if (original.get(path) !== fileDigest) {
        const decision = authorizeProjectWorkspaceWrite(path, {
          schema: WRITE_POLICY_SCHEMA, allowedWritePaths
        });
        if (!decision.allowed) fail('RUNNER_ARTIFACT_WRITE_SCOPE_DENIED');
      }
      files.push({ path, contentType: 'application/octet-stream', bytes });
    }
  }
  await walk(workspacePath);
  for (const path of original.keys()) {
    if (!currentPaths.has(path)) {
      const decision = authorizeProjectWorkspaceWrite(path, {
        schema: WRITE_POLICY_SCHEMA, allowedWritePaths
      });
      if (!decision.allowed) fail('RUNNER_ARTIFACT_DELETE_SCOPE_DENIED');
    }
  }
  if (files.length < 1) fail('RUNNER_ARTIFACT_EMPTY_WORKSPACE');
  return Object.freeze({ files, deletedPaths: [...original.keys()].filter(path => !currentPaths.has(path)).sort() });
}

function validateConfig(config) {
  for (const key of ['baseUrl', 'projectId', 'runnerId', 'credential']) {
    if (typeof config?.[key] !== 'string' || !config[key].trim()) fail('RUNNER_AGENT_CONFIG_INVALID:' + key);
  }
  if (config.credential.length < 32) fail('RUNNER_AGENT_CREDENTIAL_INVALID');
  if (!Array.isArray(config.supportedKinds) || !config.supportedKinds.length ||
      !config.supportedKinds.every(kind => typeof kind === 'string' && /^[a-z][a-z0-9-]{0,39}$/.test(kind))) {
    fail('RUNNER_AGENT_KINDS_INVALID');
  }
}

function createApi({ baseUrl, projectId, runnerId, credential, fetchImpl }) {
  const root = baseUrl.replace(/\/+$/, '') + '/v1/projects/' + encodeURIComponent(projectId);
  async function post(path, body) {
    const response = await fetchImpl(root + path, {
      method: 'POST',
      headers: {
        authorization: 'Bearer ' + credential,
        'content-type': 'application/json',
        'x-runner-id': runnerId
      },
      body: JSON.stringify(body)
    });
    let payload;
    try { payload = await response.json(); }
    catch { fail('RUNNER_AGENT_RESPONSE_INVALID'); }
    if (!response.ok || payload?.ok !== true) {
      fail(typeof payload?.error === 'string' ? payload.error : 'RUNNER_AGENT_HTTP_' + response.status);
    }
    return payload;
  }
  return {
    claim: supportedKinds => post('/runner/claim', { supportedKinds }),
    snapshot: (jobId, leaseToken) => post('/runner/jobs/' + encodeURIComponent(jobId) + '/workspace-snapshot', { leaseToken }),
    heartbeat: (jobId, leaseToken) => post('/runner/jobs/' + encodeURIComponent(jobId) + '/heartbeat', { leaseToken }),
    putArtifact: (jobId, leaseToken, files, deletedPaths) => post('/runner/jobs/' + encodeURIComponent(jobId) + '/artifact', {
      leaseToken, files: files.map(file => ({ path: file.path, contentType: file.contentType, contentBase64: Buffer.from(file.bytes).toString('base64') })), deletedPaths
    }),
    submit: (jobId, leaseToken, result) => post('/runner/jobs/' + encodeURIComponent(jobId) + '/result', { leaseToken, result })
  };
}

/**
 * Execute one snapshot-bound job. The runner credential stays in this process;
 * Bubblewrap receives only the allowlisted empty environment. The snapshot
 * digest identifies the immutable input; it is not a produced artifact. This
 * successful Mission jobs upload a full immutable candidate snapshot before
 * submitting their result. The input snapshot digest is never reused as output.
 */
export async function runRunnerOnce({
  config,
  fetchImpl = globalThis.fetch,
  executeCommand,
  materialize = materializeWorkspaceSnapshot,
  now = () => new Date(),
  heartbeatIntervalMs = 5_000,
  signal = null
} = {}) {
  validateConfig(config);
  if (typeof fetchImpl !== 'function' || typeof executeCommand !== 'function' ||
      typeof materialize !== 'function' || !Number.isSafeInteger(heartbeatIntervalMs) ||
      heartbeatIntervalMs < 1_000 || heartbeatIntervalMs > 30_000) {
    fail('RUNNER_AGENT_DEPENDENCY_INVALID');
  }
  const api = createApi({ ...config, fetchImpl });
  const claimed = await api.claim(config.supportedKinds);
  if (claimed.claim === null && claimed.job == null) return Object.freeze({ status: 'idle' });
  if (!claimed.job) fail('RUNNER_AGENT_CLAIM_INVALID');
  const { job, capability } = claimed;
  if (!isRecord(job) || !isRecord(capability) || capability.jobId !== job.jobId ||
      capability.runnerId !== config.runnerId || typeof capability.token !== 'string' ||
      !job.workspaceSnapshot || typeof job.workspaceSnapshot.manifestSha256 !== 'string') {
    fail('RUNNER_AGENT_CLAIM_INVALID');
  }

  let workspace;
  let instructionsPath = null;
  const executionController = new AbortController();
  const abortFromParent = () => executionController.abort(signal?.reason ?? new Error('RUNNER_AGENT_ABORTED'));
  if (signal?.aborted) abortFromParent();
  else signal?.addEventListener('abort', abortFromParent, { once: true });
  let heartbeatBusy = false;
  let heartbeatPromise = null;
  let leaseLost = null;
  let heartbeatTimer;
  const stopHeartbeat = async () => {
    if (heartbeatTimer) clearInterval(heartbeatTimer);
    heartbeatTimer = null;
    // Do not race a lease renewal against result submission. A failed in-flight
    // heartbeat means ownership is uncertain and the result must not be submitted.
    if (heartbeatPromise) { try { await heartbeatPromise; } catch {} }
  };
  const heartbeatNow = () => {
    if (leaseLost) return Promise.reject(leaseLost);
    if (heartbeatBusy) return heartbeatPromise;
    heartbeatBusy = true;
    heartbeatPromise = api.heartbeat(job.jobId, capability.token)
      .catch(error => {
        leaseLost = error;
        if (!executionController.signal.aborted) executionController.abort(error);
        throw error;
      })
      .finally(() => { heartbeatBusy = false; });
    heartbeatPromise.catch(() => {});
    return heartbeatPromise;
  };
  try {
    // Prove the Mission fence immediately after claim, before snapshot materialization.
    try { await heartbeatNow(); } catch {
      return Object.freeze({ status: 'needs_reconciliation', jobId: job.jobId, reason: 'RUNNER_LEASE_LOST' });
    }
    heartbeatTimer = setInterval(() => {
      if (!heartbeatBusy && !leaseLost) heartbeatNow().catch(() => {});
    }, heartbeatIntervalMs);
    const snapshotResponse = await api.snapshot(job.jobId, capability.token);
    if (!snapshotResponse.snapshot ||
        snapshotResponse.snapshot.snapshotId !== job.workspaceSnapshot.snapshotId ||
        snapshotResponse.snapshot.revision !== job.workspaceSnapshot.revision ||
        snapshotResponse.snapshot.manifestSha256 !== job.workspaceSnapshot.manifestSha256) {
      fail('RUNNER_AGENT_SNAPSHOT_BINDING_MISMATCH');
    }
    workspace = await materialize(snapshotResponse.snapshot, {
      parentDirectory: config.parentDirectory
    });
    // Revalidate after materialization, directly before starting the sandbox process.
    try { await heartbeatNow(); } catch {
      await stopHeartbeat();
      return Object.freeze({ status: 'needs_reconciliation', jobId: job.jobId, reason: 'RUNNER_LEASE_LOST' });
    }
    if (executionController.signal.aborted) {
      await stopHeartbeat();
      return Object.freeze({ status: 'needs_reconciliation', jobId: job.jobId, reason: 'RUNNER_AGENT_ABORTED' });
    }

    let execution;
    try {
      const instructions = typeof job.task?.instructions === 'string' ? job.task.instructions : '';
      if (instructions.trim()) {
        if (instructions.length > 8000) fail('RUNNER_AGENT_INSTRUCTIONS_TOO_LARGE');
        instructionsPath = join(dirname(workspace.workspacePath), job.jobId + '-instructions.txt');
        await writeFile(instructionsPath, instructions, { encoding: 'utf8', mode: 0o444, flag: 'wx' });
      }
      execution = await executeCommand({
        workspacePath: workspace.workspacePath,
        argv: job.evaluator.argv,
        timeoutMs: config.timeoutMs,
        signal: executionController.signal,
        ...(instructionsPath ? { instructionsPath } : {})
      });
    } catch (error) {
      await stopHeartbeat();
      if (leaseLost || executionController.signal.aborted) return Object.freeze({
        status: 'needs_reconciliation', jobId: job.jobId,
        reason: leaseLost ? 'RUNNER_LEASE_LOST' : 'RUNNER_AGENT_ABORTED'
      });
      throw error;
    }
    if (leaseLost || executionController.signal.aborted) return Object.freeze({ status: 'needs_reconciliation', jobId: job.jobId, reason: leaseLost ? 'RUNNER_LEASE_LOST' : 'RUNNER_AGENT_ABORTED' });
    if (!execution || execution.executed !== true || !Number.isInteger(execution.exitCode)) {
      await stopHeartbeat();
      return Object.freeze({ status: 'needs_reconciliation', jobId: job.jobId, reason: execution?.errorCode ?? 'RUNNER_EXECUTION_NOT_CONFIRMED' });
    }

    const finishedAt = now().toISOString();
    const uncertainExecution = execution.timedOut === true || execution.overflow === true;
    const result = {
      // A timeout/output cap is not a trustworthy ordinary failure, even if the
      // process happened to expose exit code zero before the limit was enforced.
      status: uncertainExecution ? 'unknown' : execution.exitCode === 0 ? 'completed' : 'failed',
      executed: true,
      sourceCommitSha: job.source.commitSha,
      evaluatorSha256: job.evaluator.sha256,
      workspaceSnapshotDigest: job.workspaceSnapshot.manifestSha256,
      argv: [...job.evaluator.argv],
      exitCode: execution.exitCode,
      startedAt: execution.startedAt ?? finishedAt,
      finishedAt,
      artifactDigest: null,
      logsDigest: sha256(String(execution.stdout ?? '') + '\n' + String(execution.stderr ?? ''))
    };
    if (!uncertainExecution && job.missionTask) {
      const candidate = await captureRunnerCandidateFiles({
        workspacePath: workspace.workspacePath,
        inputSnapshot: snapshotResponse.snapshot,
        allowedWritePaths: job.task?.allowedWritePaths
      });
      const uploaded = await api.putArtifact(job.jobId, capability.token, candidate.files, candidate.deletedPaths);
      if (!/^[a-f0-9]{64}$/.test(uploaded.artifact?.artifactDigest ?? '')) fail('RUNNER_AGENT_ARTIFACT_RECEIPT_INVALID');
      result.artifactDigest = uploaded.artifact.artifactDigest;
    }
    await stopHeartbeat();
    if (leaseLost || executionController.signal.aborted) return Object.freeze({ status: 'needs_reconciliation', jobId: job.jobId, reason: leaseLost ? 'RUNNER_LEASE_LOST' : 'RUNNER_AGENT_ABORTED' });
    const submitted = await api.submit(job.jobId, capability.token, result);
    return Object.freeze({
      status: submitted.job?.state === 'result_submitted' ? 'result_submitted' : 'submitted',
      jobId: job.jobId,
      attempt: job.attempt,
      result: submitted.job?.runnerResult ?? result,
      receipt: submitted.job?.runnerReceipt ?? null
    });
  } finally {
    await stopHeartbeat();
    if (instructionsPath) await rm(instructionsPath, { force: true });
    await workspace?.cleanup();
    signal?.removeEventListener('abort', abortFromParent);
  }
}

export async function runRunnerLoop(options = {}) {
  const pollIntervalMs = options.config?.pollIntervalMs ?? 2_000;
  if (!Number.isSafeInteger(pollIntervalMs) || pollIntervalMs < 250 || pollIntervalMs > 60_000) {
    fail('RUNNER_AGENT_POLL_INTERVAL_INVALID');
  }
  const signal = options.signal;
  let processed = 0;
  let lastOutcome = null;
  let hadError = false;
  while (!signal?.aborted) {
    let outcome;
    try {
      outcome = await runRunnerOnce(options);
    } catch (error) {
      outcome = Object.freeze({ status: 'error', error: String(error?.message ?? error) });
    }
    processed++;
    lastOutcome = outcome;
    if (outcome.status === 'error') hadError = true;
    if (typeof options.onOutcome === 'function') await options.onOutcome(outcome);
    if (options.once === true) break;
    try { await delay(pollIntervalMs, undefined, { signal }); }
    catch (error) { if (error?.name !== 'AbortError') throw error; }
  }
  return Object.freeze({ processed, lastOutcome, hadError });
}
