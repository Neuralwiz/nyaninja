import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { buildBubblewrapArgs, createBubblewrapRepairExecutor } from '../src/repair/bubblewrap-executor.mjs';

const sha = value => createHash('sha256').update(value).digest('hex');

test('bubblewrap command requests network, PID and mount namespace isolation with a read-only workspace', () => {
  const args = buildBubblewrapArgs({
    workspacePath: '/tmp/nyaninja-candidate',
    code: 'process.stdout.write("ok")',
    args: ['/workspace/src/example.mjs']
  });
  assert.ok(args.includes('--unshare-user'));
  assert.ok(args.includes('--unshare-pid'));
  assert.ok(args.includes('--unshare-net'));
  assert.ok(args.includes('--unshare-ipc'));
  assert.ok(args.includes('--unshare-uts'));
  assert.ok(args.includes('--disable-userns'));
  assert.ok(args.includes('--cap-drop'));
  assert.ok(args.includes('ALL'));
  assert.ok(args.includes('--clearenv'));
  assert.ok(args.includes('--uid'));
  assert.ok(args.includes('65534'));
  assert.ok(args.includes('--size'));
  assert.ok(args.includes('67108864'));
  assert.ok(args.includes('/usr/bin/prlimit'));
  assert.ok(args.includes('--as=6442450944'));
  assert.ok(args.includes('--frozen-intrinsics'));
  assert.ok(args.includes('NODE_OPTIONS'));
  assert.ok(args.includes('--max-old-space-size=1024'));
  assert.ok(args.includes('--die-with-parent'));
  assert.ok(args.includes('--new-session'));
  assert.ok(args.includes('--ro-bind'));
  assert.ok(args.includes('/tmp/nyaninja-candidate'));
  assert.ok(args.includes('/workspace'));
  assert.ok(args.includes('--tmpfs'));
  assert.ok(args.includes('/tmp'));
  assert.ok(!args.includes('--bind'));
  assert.ok(args.includes('--setenv'));
  assert.ok(args.includes('HOME'));
});

test('bubblewrap executor describes its real trust boundary and has no host fallback', () => {
  const executor = createBubblewrapRepairExecutor({ evaluatorPath: '/trusted/evaluator.mjs' });
  assert.equal(executor.id, 'bubblewrap-linux-userns-v1');
  assert.match(executor.environment.network, /unshared network namespace/);
  assert.match(executor.environment.filesystem, /read-only candidate workspace/);
  assert.match(executor.environment.credentials, /no model, GitHub, or Cloudflare secrets/);
  assert.equal(typeof executor.evaluate, 'function');
});


test('bubblewrap executor loads a digest-pinned evaluator contract instead of hardcoding one candidate module', async () => {
  const root = await mkdtemp(join(tmpdir(), 'nyaninja-generic-evaluator-'));
  try {
    const workspace = join(root, 'workspace');
    await mkdir(join(workspace, 'src'), { recursive: true });
    const candidateSource = 'export const run = value => value;\\n';
    await writeFile(join(workspace, 'src', 'example.mjs'), candidateSource);
    const evaluatorPath = join(root, 'trusted-evaluator.mjs');
    const evaluatorSource = [
      "export const candidateContract = { file: 'src/example.mjs', exportName: 'run' };",
      "export function createCases() { return [{ args: ['ok'] }]; }",
      "export function verifyResults(cases, results) { return { passed: cases.length === 1 && results[0]?.value === 'ok', passedCases: 1, totalCases: 1 }; }"
    ].join('\\n') + '\\n';
    await writeFile(evaluatorPath, evaluatorSource);
    const executor = createBubblewrapRepairExecutor({ evaluatorPath, bwrapPath: join(root, 'missing-bwrap') });
    const candidate = { files: [{ path: 'src/example.mjs', sha256: sha(candidateSource) }] };
    await assert.rejects(executor.evaluate({
      workspacePath: workspace,
      evaluator: { id: 'generic-contract', sha256: sha(evaluatorSource) },
      candidate
    }), /REPAIR_SANDBOX_PREFLIGHT_FAILED/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('bubblewrap executor rejects a digest-pinned evaluator without a valid candidate contract', async () => {
  const root = await mkdtemp(join(tmpdir(), 'nyaninja-invalid-evaluator-'));
  try {
    const workspace = join(root, 'workspace');
    await mkdir(join(workspace, 'src'), { recursive: true });
    const candidateSource = 'export const run = value => value;\\n';
    await writeFile(join(workspace, 'src', 'example.mjs'), candidateSource);
    const evaluatorPath = join(root, 'trusted-evaluator.mjs');
    const evaluatorSource = [
      "export function createCases() { return [{ args: ['ok'] }]; }",
      "export function verifyResults() { return { passed: true }; }"
    ].join('\\n') + '\\n';
    await writeFile(evaluatorPath, evaluatorSource);
    const executor = createBubblewrapRepairExecutor({ evaluatorPath, bwrapPath: join(root, 'missing-bwrap') });
    await assert.rejects(executor.evaluate({
      workspacePath: workspace,
      evaluator: { id: 'missing-contract', sha256: sha(evaluatorSource) },
      candidate: { files: [{ path: 'src/example.mjs', sha256: sha(candidateSource) }] }
    }), /REPAIR_SANDBOX_EVALUATOR_CONTRACT_INVALID/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
