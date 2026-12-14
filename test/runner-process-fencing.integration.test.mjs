import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, writeFile, chmod, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { runRunnerOnce } from '../src/runner/runner-agent.mjs';
import { createBubblewrapRepairExecutor } from '../src/repair/bubblewrap-executor.mjs';

const digest = value => createHash('sha256').update(value).digest('hex');
const hasBubblewrap = process.platform === 'linux' && (() => {
  try { execFileSync('bwrap', ['--version'], { stdio: 'ignore' }); return true; }
  catch { return false; }
})();

test('Mission generation loss kills the real Bubblewrap process group and suppresses late result submission',
  { skip: !hasBubblewrap && 'requires Linux Bubblewrap; CI installs it before running integration tests', timeout: 30_000 },
  async () => {
    const workspacePath = await mkdtemp(join(tmpdir(), 'nyaninja-runner-fence-'));
    const source = "process.stdout.write('RUNNER_CHILD_STARTED\\n'); setInterval(() => {}, 1000);";
    await writeFile(join(workspacePath, 'long-running.mjs'), source, { mode: 0o444 });
    await chmod(workspacePath, 0o755);

    const snapshot = {
      schema: 'nyaninja/project-execution-snapshot/v1',
      revision: 1,
      snapshotId: 'b'.repeat(32),
      manifestSha256: digest('process-fence-snapshot'),
      files: [{ path: 'long-running.mjs', content: source, sha256: digest(source), size: Buffer.byteLength(source), version: 1 }],
      totalBytes: Buffer.byteLength(source)
    };
    const job = {
      jobId: 'job-process-fence',
      attempt: 1,
      source: { commitSha: 'c'.repeat(40) },
      evaluator: { sha256: digest('pinned-evaluator'), argv: ['node', 'long-running.mjs'] },
      workspaceSnapshot: { snapshotId: snapshot.snapshotId, revision: snapshot.revision, manifestSha256: snapshot.manifestSha256 }
    };
    const capability = { jobId: job.jobId, runnerId: 'runner-process-fence', token: 't'.repeat(48) };
    const calls = [];
    let heartbeatCount = 0;
    let actualExecution = null;
    const fetchImpl = async (url, init) => {
      const path = new URL(url).pathname;
      calls.push(path);
      if (path.endsWith('/runner/claim')) {
        return new Response(JSON.stringify({ ok: true, job, capability }), { status: 200 });
      }
      if (path.endsWith('/workspace-snapshot')) {
        return new Response(JSON.stringify({ ok: true, snapshot }), { status: 200 });
      }
      if (path.endsWith('/heartbeat')) {
        heartbeatCount++;
        if (heartbeatCount <= 2) return new Response(JSON.stringify({ ok: true, job }), { status: 200 });
        // Hold the failing fence response long enough for the actual sandboxed
        // Node process to start and become a live child of the Bubblewrap group.
        await new Promise(resolve => setTimeout(resolve, 1_500));
        return new Response(JSON.stringify({ ok: false, error: 'RUNNER_MISSION_FENCE_REJECTED' }), { status: 409 });
      }
      if (path.endsWith('/result')) throw new Error('stale Mission generation must never submit a result');
      throw new Error('unexpected Runner API path: ' + path);
    };

    const sandbox = createBubblewrapRepairExecutor({
      evaluatorPath: process.execPath,
      timeoutMs: 20_000,
      maxOutputBytes: 16 * 1024
    });
    try {
      const outcome = await runRunnerOnce({
        config: {
          baseUrl: 'https://runner.integration.invalid',
          projectId: 'project-process-fence',
          runnerId: capability.runnerId,
          credential: 'c'.repeat(48),
          supportedKinds: ['source-repair'],
          timeoutMs: 20_000
        },
        fetchImpl,
        materialize: async received => {
          assert.equal(received.manifestSha256, snapshot.manifestSha256);
          return { workspacePath, cleanup: async () => {} };
        },
        heartbeatIntervalMs: 1_000,
        executeCommand: async input => {
          actualExecution = await sandbox.executeCommand(input);
          return actualExecution;
        }
      });

      assert.equal(outcome.status, 'needs_reconciliation');
      assert.equal(outcome.reason, 'RUNNER_LEASE_LOST');
      assert.equal(actualExecution?.aborted, true, 'the real Bubblewrap process group must be killed by AbortSignal');
      assert.equal(actualExecution?.exitCode, null, 'the killed process must not report a successful exit');
      assert.match(actualExecution?.stdout ?? '', /RUNNER_CHILD_STARTED/, 'prove the child actually started before takeover');
      assert.equal(calls.some(path => path.endsWith('/result')), false, 'a stale runner must never submit a late result');
      assert.equal(heartbeatCount, 3, 'two ownership checks plus the forced post-start Mission fence failure');
    } finally {
      await rm(workspacePath, { recursive: true, force: true });
    }
  });
