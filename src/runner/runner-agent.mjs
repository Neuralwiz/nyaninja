import { createHash } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { materializeWorkspaceSnapshot } from './workspace-snapshot.mjs';

const sha256 = value => createHash('sha256').update(value).digest('hex');
const fail = code => { throw new Error(code); };
const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);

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
    submit: (jobId, leaseToken, result) => post('/runner/jobs/' + encodeURIComponent(jobId) + '/result', { leaseToken, result })
  };
}

/**
 * Execute one snapshot-bound job. The runner credential stays in this process;
 * Bubblewrap receives only the allowlisted empty environment. The snapshot
 * digest identifies the immutable input; it is not a produced artifact. This
 * runner currently executes the pinned evaluator only, so artifactDigest stays
 * null until a separately captured output artifact exists. A separate verifier
 * is still required to mark a job done.
 */
export async function runRunnerOnce({
  config,
  fetchImpl = globalThis.fetch,
  executeCommand,
  materialize = materializeWorkspaceSnapshot,
  now = () => new Date(),
  heartbeatIntervalMs = 20_000,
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
      execution = await executeCommand({
        workspacePath: workspace.workspacePath,
        argv: job.evaluator.argv,
        timeoutMs: config.timeoutMs,
        signal: executionController.signal
      });
    } catch (error) {
      await stopHeartbeat();
      if (leaseLost || executionController.signal.aborted) return Object.freeze({
        status: 'needs_reconciliation', jobId: job.jobId,
        reason: leaseLost ? 'RUNNER_LEASE_LOST' : 'RUNNER_AGENT_ABORTED'
      });
      throw error;
    }
    await stopHeartbeat();
    if (leaseLost || executionController.signal.aborted) return Object.freeze({ status: 'needs_reconciliation', jobId: job.jobId, reason: leaseLost ? 'RUNNER_LEASE_LOST' : 'RUNNER_AGENT_ABORTED' });
    if (!execution || execution.executed !== true || !Number.isInteger(execution.exitCode)) {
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
