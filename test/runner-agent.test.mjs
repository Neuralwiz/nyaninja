import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, mkdir, writeFile, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runRunnerOnce, runRunnerLoop, captureRunnerCandidateFiles } from '../src/runner/runner-agent.mjs';

const digest = value => createHash('sha256').update(value).digest('hex');
const snapshot = {
  schema: 'nyaninja/project-execution-snapshot/v1',
  revision: 3,
  files: [{ path: 'index.js', content: 'export const ok = true;', sha256: digest('export const ok = true;'), size: 23, version: 1 }],
  totalBytes: 23,
  manifestSha256: digest('manifest'),
  snapshotId: 'a'.repeat(32)
};
const job = {
  jobId: 'job-1',
  attempt: 1,
  source: { commitSha: 'a'.repeat(40) },
  task: { allowedWritePaths: ['index.js', 'src'] },
  evaluator: { sha256: digest('evaluator'), argv: ['node', '--test', 'test/smoke.test.mjs'] },
  workspaceSnapshot: { snapshotId: snapshot.snapshotId, revision: snapshot.revision, manifestSha256: snapshot.manifestSha256 }
};
const capability = { jobId: 'job-1', runnerId: 'runner-a', token: 't'.repeat(48) };

function setup({ execution = {}, missionTask = false, workspacePath = '/tmp/workspace' } = {}) {
  const calls = [];
  const fetchImpl = async (url, init) => {
    const path = new URL(url).pathname;
    const body = JSON.parse(init.body);
    calls.push({ path, headers: init.headers, body });
    let payload;
    const activeJob = missionTask ? { ...job, missionTask: { taskId: 'task-01', planDigest: digest('plan'), claimId: 'claim_0123456789abcdef' } } : job;
    if (path.endsWith('/runner/claim')) payload = { ok: true, job: activeJob, capability };
    else if (path.endsWith('/workspace-snapshot')) payload = { ok: true, snapshot };
    else if (path.endsWith('/heartbeat')) payload = { ok: true, job };
    else if (path.endsWith('/artifact')) payload = { ok: true, artifact: { artifactDigest: digest('candidate-output'), fileCount: 1, size: 12 } };
    else if (path.endsWith('/result')) payload = { ok: true, job: { ...activeJob, state: 'result_submitted', runnerResult: body.result, runnerReceipt: { signature: 'sig' } } };
    else throw new Error('unexpected path ' + path);
    return new Response(JSON.stringify(payload), { status: 200, headers: { 'content-type': 'application/json' } });
  };
  const cleaned = [];
  const materialize = async received => {
    assert.equal(received.manifestSha256, snapshot.manifestSha256);
    return { workspacePath, cleanup: async () => { cleaned.push(true); } };
  };
  const executeCommand = async input => {
    assert.equal(input.workspacePath, workspacePath);
    assert.deepEqual(input.argv, job.evaluator.argv);
    return { executed: true, exitCode: 0, stdout: 'ok', stderr: '', startedAt: '2026-12-03T10:00:00.000Z', ...execution };
  };
  return {
    calls, cleaned, fetchImpl, materialize, executeCommand,
    config: { baseUrl: 'https://runner.example', projectId: 'project-1', runnerId: 'runner-a', credential: 'c'.repeat(48), supportedKinds: ['source-repair'] }
  };
}

test('runner claims, fetches exact lease-bound snapshot, executes and submits a digest-bound result', async () => {
  const state = setup();
  const outcome = await runRunnerOnce({ ...state, now: () => new Date('2026-12-03T10:00:05.000Z') });
  assert.equal(outcome.status, 'result_submitted');
  assert.equal(state.calls.length, 5);
  assert.equal(state.calls[0].path.endsWith('/runner/claim'), true);
  assert.equal(state.calls[1].path.endsWith('/heartbeat'), true);
  assert.equal(state.calls[2].body.leaseToken, capability.token);
  assert.equal(state.calls[3].path.endsWith('/heartbeat'), true);
  const submitted = state.calls.find(call => call.path.endsWith('/result')).body.result;
  assert.equal(submitted.executed, true);
  assert.equal(submitted.artifactDigest, null, 'input snapshot must never masquerade as a produced artifact');
  assert.equal(submitted.workspaceSnapshotDigest, snapshot.manifestSha256);
  assert.match(submitted.logsDigest, /^[a-f0-9]{64}$/);
  assert.equal(submitted.status, 'completed');
  assert.deepEqual(state.cleaned, [true]);
  for (const call of state.calls) {
    assert.equal(call.headers.authorization, 'Bearer ' + state.config.credential);
    assert.equal(call.headers['x-runner-id'], 'runner-a');
  }
});

test('runner delivers committed task instructions as a read-only sidecar outside the captured workspace', async () => {
  const workspacePath = await mkdtemp(join(tmpdir(), 'nyaninja-runner-instructions-'));
  try {
    await writeFile(join(workspacePath, 'index.js'), 'export const ok = true;');
    const instructions = 'Repair the confirmed verifier defect.';
    const state = setup({
      missionTask: true,
      workspacePath,
      execution: {}
    });
    const originalFetch = state.fetchImpl;
    state.fetchImpl = async (url, init) => {
      const response = await originalFetch(url, init);
      if (!new URL(url).pathname.endsWith('/runner/claim')) return response;
      const payload = await response.json();
      payload.job.task = { ...payload.job.task, instructions };
      return new Response(JSON.stringify(payload), { status: 200, headers: { 'content-type': 'application/json' } });
    };
    let seenInstructionsPath = null;
    state.executeCommand = async input => {
      seenInstructionsPath = input.instructionsPath;
      assert.equal(typeof input.instructionsPath, 'string');
      assert.equal(input.instructionsPath.startsWith(workspacePath), false);
      return { executed: true, exitCode: 0, stdout: 'ok', stderr: '', startedAt: '2026-12-03T10:00:00.000Z' };
    };
    const outcome = await runRunnerOnce({ ...state, now: () => new Date('2026-12-03T10:00:05.000Z') });
    assert.equal(outcome.status, 'result_submitted');
    assert.equal(typeof seenInstructionsPath, 'string');
  } finally {
    await rm(workspacePath, { recursive: true, force: true });
  }
});

test('Mission Runner captures the full output snapshot and uploads it before submitting its digest', async () => {
  const workspacePath = await mkdtemp(join(tmpdir(), 'nyaninja-runner-output-'));
  try {
    await writeFile(join(workspacePath, 'index.js'), 'export const ok = false;');
    const state = setup({ missionTask: true, workspacePath });
    const outcome = await runRunnerOnce({ ...state, now: () => new Date('2026-12-03T10:00:05.000Z') });
    assert.equal(outcome.status, 'result_submitted');
    const upload = state.calls.find(call => call.path.endsWith('/artifact'));
    const submitted = state.calls.find(call => call.path.endsWith('/result')).body.result;
    assert.ok(upload, 'candidate artifact upload occurs');
    assert.equal(upload.body.leaseToken, capability.token);
    assert.equal(Buffer.from(upload.body.files[0].contentBase64, 'base64').toString(), 'export const ok = false;');
    assert.equal(submitted.artifactDigest, digest('candidate-output'));
    assert.ok(state.calls.findIndex(call => call.path.endsWith('/artifact')) <
      state.calls.findIndex(call => call.path.endsWith('/result')));
  } finally { await rm(workspacePath, { recursive: true, force: true }); }
});

test('failed but confirmed Mission execution still uploads its exact candidate for independent diagnosis', async () => {
  const workspacePath = await mkdtemp(join(tmpdir(), 'nyaninja-runner-failed-'));
  try {
    await writeFile(join(workspacePath, 'index.js'), 'export const ok = false;');
    const state = setup({ missionTask: true, workspacePath, execution: { exitCode: 1 } });
    const outcome = await runRunnerOnce(state);
    const upload = state.calls.find(call => call.path.endsWith('/artifact'));
    const submitted = state.calls.find(call => call.path.endsWith('/result')).body.result;
    assert.equal(outcome.status, 'result_submitted');
    assert.ok(upload);
    assert.equal(submitted.status, 'failed');
    assert.equal(submitted.artifactDigest, digest('candidate-output'));
  } finally { await rm(workspacePath, { recursive: true, force: true }); }
});

test('candidate capture rejects symlinks and changes outside the task write scope', async () => {
  const workspacePath = await mkdtemp(join(tmpdir(), 'nyaninja-runner-capture-'));
  try {
    await writeFile(join(workspacePath, 'index.js'), 'changed');
    const original = { files: [{ path: 'index.js', sha256: digest('original') }] };
    await assert.rejects(() => captureRunnerCandidateFiles({
      workspacePath, inputSnapshot: original, allowedWritePaths: ['src']
    }), /RUNNER_ARTIFACT_WRITE_SCOPE_DENIED/);
    await rm(join(workspacePath, 'index.js'));
    await symlink('/etc/passwd', join(workspacePath, 'link'));
    await assert.rejects(() => captureRunnerCandidateFiles({
      workspacePath, inputSnapshot: { files: [] }, allowedWritePaths: ['*']
    }), /RUNNER_ARTIFACT_SYMLINK_DENIED/);
    await rm(join(workspacePath, 'link'));
    await writeFile(join(workspacePath, 'App.js'), 'one');
    await writeFile(join(workspacePath, 'app.js'), 'two');
    await assert.rejects(() => captureRunnerCandidateFiles({
      workspacePath, inputSnapshot: { files: [] }, allowedWritePaths: ['*']
    }), /RUNNER_ARTIFACT_PATH_COLLISION/);
  } finally { await rm(workspacePath, { recursive: true, force: true }); }
});

test('runner refuses to submit when the sandbox did not confirm process execution', async () => {
  const state = setup({ execution: { executed: false, exitCode: null, errorCode: 'SANDBOX_INFRA_RUNTIME_UNAVAILABLE' } });
  const outcome = await runRunnerOnce(state);
  assert.equal(outcome.status, 'needs_reconciliation');
  assert.equal(state.calls.some(call => call.path.endsWith('/result')), false);
  assert.deepEqual(state.cleaned, [true]);
});

test('runner refuses mismatched snapshot identity before execution', async () => {
  const state = setup();
  state.fetchImpl = async (url, init) => {
    const path = new URL(url).pathname;
    if (path.endsWith('/runner/claim')) return new Response(JSON.stringify({ ok: true, job, capability }), { status: 200 });
    return new Response(JSON.stringify({ ok: true, snapshot: { ...snapshot, manifestSha256: digest('other') } }), { status: 200 });
  };
  await assert.rejects(() => runRunnerOnce(state), /RUNNER_AGENT_SNAPSHOT_BINDING_MISMATCH/);
  assert.deepEqual(state.cleaned, []);
});

test('runner reports idle without materializing a workspace when no job is queued', async () => {
  const state = setup();
  state.fetchImpl = async (url, init) => {
    state.calls.push({ path: new URL(url).pathname, headers: init.headers, body: JSON.parse(init.body) });
    return new Response(JSON.stringify({ ok: true, claim: null }), { status: 200 });
  };
  const outcome = await runRunnerOnce(state);
  assert.equal(outcome.status, 'idle');
  assert.equal(state.calls.length, 1);
  assert.deepEqual(state.cleaned, []);
});

test('long-running poll loop returns bounded summary instead of retaining every outcome', async () => {
  const state = setup();
  state.fetchImpl = async (url, init) => {
    state.calls.push({ path: new URL(url).pathname, headers: init.headers, body: JSON.parse(init.body) });
    return new Response(JSON.stringify({ ok: true, claim: null }), { status: 200 });
  };
  const seen = [];
  const summary = await runRunnerLoop({
    config: state.config,
    fetchImpl: state.fetchImpl,
    executeCommand: state.executeCommand,
    materialize: state.materialize,
    once: true,
    onOutcome: outcome => seen.push(outcome.status)
  });
  assert.deepEqual(summary, { processed: 1, lastOutcome: { status: 'idle' }, hadError: false });
  assert.deepEqual(seen, ['idle']);
});


for (const limit of ['timedOut', 'overflow']) {
  test('runner classifies a zero-exit ' + limit + ' as unknown rather than a false pass/failure', async () => {
    const state = setup({ execution: { [limit]: true } });
    const outcome = await runRunnerOnce({ ...state, now: () => new Date('2026-12-03T10:00:05.000Z') });
    assert.equal(outcome.status, 'result_submitted');
    const submitted = state.calls.find(call => call.path.endsWith('/result')).body.result;
    assert.equal(submitted.status, 'unknown');
    assert.equal(submitted.exitCode, 0);
    assert.equal(submitted.executed, true);
  });
}


test('Runner aborts the sandbox and never submits when Mission fencing heartbeat is rejected', async () => {
  const state = setup();
  const calls = [];
  let heartbeatCount = 0;
  state.fetchImpl = async (url, init) => {
    const path = new URL(url).pathname;
    calls.push(path);
    if (path.endsWith('/runner/claim')) return new Response(JSON.stringify({ ok: true, job, capability }), { status: 200 });
    if (path.endsWith('/workspace-snapshot')) return new Response(JSON.stringify({ ok: true, snapshot }), { status: 200 });
    if (path.endsWith('/heartbeat')) {
      heartbeatCount++;
      if (heartbeatCount <= 2) return new Response(JSON.stringify({ ok: true, job }), { status: 200 });
      return new Response(JSON.stringify({ ok: false, error: 'RUNNER_MISSION_FENCE_REJECTED' }), { status: 409 });
    }
    if (path.endsWith('/result')) throw new Error('stale runner must never submit');
    throw new Error('unexpected path ' + path);
  };
  let sandboxAborted = false;
  const outcome = await runRunnerOnce({
    ...state,
    heartbeatIntervalMs: 1_000,
    executeCommand: ({ signal }) => new Promise(resolve => {
      signal.addEventListener('abort', () => {
        sandboxAborted = true;
        resolve({ executed: false, exitCode: null, errorCode: 'SANDBOX_ABORTED' });
      }, { once: true });
    })
  });
  assert.equal(sandboxAborted, true);
  assert.equal(outcome.status, 'needs_reconciliation');
  assert.equal(outcome.reason, 'RUNNER_LEASE_LOST');
  assert.equal(calls.some(path => path.endsWith('/result')), false);
  assert.deepEqual(state.cleaned, [true]);
});
