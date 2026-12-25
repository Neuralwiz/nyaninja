import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { buildBubblewrapArgs, buildCandidateRunnerSource, buildProjectTestRunnerArgs, createBubblewrapRepairExecutor } from '../src/repair/bubblewrap-executor.mjs';

const sha = value => createHash('sha256').update(value).digest('hex');


test('bubblewrap runner exposes a measured isolation probe and fails closed if unavailable', async () => {
  const root = await mkdtemp(join(tmpdir(), 'nyaninja-runner-conformance-'));
  try {
    const evaluatorPath = join(root, 'unused-evaluator.mjs');
    await writeFile(evaluatorPath, 'export const unused = true;');
    const executor = createBubblewrapRepairExecutor({ evaluatorPath, bwrapPath: join(root, 'missing-bwrap') });
    assert.equal(typeof executor.probeBoundary, 'function');
    await assert.rejects(executor.probeBoundary(), /REPAIR_SANDBOX_RUNNER_VERSION_UNAVAILABLE/);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('candidate runner wrapper is valid executable module source', () => {
  const source = buildCandidateRunnerSource();
  assert.ok(source.split('\n').some(line => line.startsWith('const parse = JSON.parse')));
  assert.match(source, /closeSync\(0\)/);
  assert.match(source, /writeSync\(1,/);
  assert.match(source, /input\.marker/);
  assert.doesNotMatch(source, /__NYANINJA_SANDBOX_RESULT__/);
  const checked = spawnSync(process.execPath, ['--check', '--input-type=module'], {
    input: source,
    encoding: 'utf8'
  });
  assert.equal(checked.status, 0, checked.stderr || checked.error?.message || 'wrapper syntax check failed');
});


test('frozen project test runner avoids nested worker processes inside the PID namespace', async () => {
  const root = await mkdtemp(join(tmpdir(), 'nyaninja-project-test-runner-'));
  try {
    await writeFile(join(root, 'smoke.test.mjs'),
      "import test from 'node:test'; import assert from 'node:assert/strict'; test('isolated suite', () => assert.equal(2 + 2, 4));");
    const args = buildProjectTestRunnerArgs(['smoke.test.mjs']);
    assert.deepEqual(args, ['--experimental-test-isolation=none', '--test', 'smoke.test.mjs']);
    const result = spawnSync(process.execPath, ['--frozen-intrinsics', ...args], {
      cwd: root, encoding: 'utf8'
    });
    assert.equal(result.status, 0, (result.stderr || '') + (result.stdout || ''));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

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
  assert.ok(args.includes('--as=8589934592'));
  assert.ok(args.includes('--nproc=64'));
  assert.ok(args.includes('--ro-bind-try'));
  assert.ok(args.includes('--dir'));
  assert.equal(args[args.indexOf('--dir') + 1], '/etc');
  assert.ok(!args.some((value, index) => value === '--ro-bind' && args[index + 1] === '/etc'));
  assert.ok(args.includes('--frozen-intrinsics'));
  const mutableIntrinsics = buildBubblewrapArgs({ workspacePath: '/tmp/nyaninja-candidate', code: '0', frozenIntrinsics: false });
  assert.ok(!mutableIntrinsics.includes('--frozen-intrinsics'));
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
  const isolatedTests = buildBubblewrapArgs({ workspacePath: '/tmp/nyaninja-candidate', nodeArgs: ['--test', 'scripts/example.test.mjs'] });
  assert.ok(isolatedTests.includes('--test'));
  assert.ok(isolatedTests.includes('scripts/example.test.mjs'));
  assert.ok(!isolatedTests.includes('-e'));
  const instructed = buildBubblewrapArgs({
    workspacePath: '/tmp/nyaninja-candidate',
    nodeArgs: ['--test', 'scripts/example.test.mjs'],
    instructionsPath: '/tmp/job-instructions.txt'
  });
  assert.ok(instructed.includes('/run/nyaninja-task-instructions.txt'));
  assert.ok(instructed.includes('/tmp/job-instructions.txt'));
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
    const candidateSource = 'export const run = value => value;\n';
    await writeFile(join(workspace, 'src', 'example.mjs'), candidateSource);
    await mkdir(join(workspace, 'test'), { recursive: true });
    const testSource = "import test from 'node:test'; test('candidate suite', () => {});\n";
    await writeFile(join(workspace, 'test', 'example.test.mjs'), testSource);
    const evaluatorPath = join(root, 'trusted-evaluator.mjs');
    const evaluatorSource = [
      "export const candidateContract = { file: 'src/example.mjs', exportName: 'run', testFiles: ['test/example.test.mjs'] };",
      "export function createCases() { return [{ args: ['ok'] }]; }",
      "export function verifyResults(cases, results) { return { passed: cases.length === 1 && results[0]?.value === 'ok', passedCases: 1, totalCases: 1 }; }"
    ].join('\n') + '\n';
    await writeFile(evaluatorPath, evaluatorSource);
    const executor = createBubblewrapRepairExecutor({ evaluatorPath, bwrapPath: join(root, 'missing-bwrap') });
    const candidate = { files: [
      { path: 'src/example.mjs', sha256: sha(candidateSource) },
      { path: 'test/example.test.mjs', sha256: sha(testSource) }
    ] };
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
    const candidateSource = 'export const run = value => value;\n';
    await writeFile(join(workspace, 'src', 'example.mjs'), candidateSource);
    const evaluatorPath = join(root, 'trusted-evaluator.mjs');
    const evaluatorSource = [
      "export function createCases() { return [{ args: ['ok'] }]; }",
      "export function verifyResults() { return { passed: true }; }"
    ].join('\n') + '\n';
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

test('bubblewrap evaluator requires every frozen project test file in the candidate workspace manifest', async () => {
  const root = await mkdtemp(join(tmpdir(), 'nyaninja-project-test-manifest-'));
  try {
    const workspace = join(root, 'workspace');
    await mkdir(join(workspace, 'src'), { recursive: true });
    const candidateSource = 'export const run = value => value;\n';
    await writeFile(join(workspace, 'src', 'example.mjs'), candidateSource);
    const evaluatorPath = join(root, 'trusted-evaluator.mjs');
    const evaluatorSource = [
      "export const candidateContract = { file: 'src/example.mjs', exportName: 'run', testFiles: ['test/project.test.mjs'] };",
      "export function createCases() { return [{ args: ['ok'] }]; }",
      "export function verifyResults(cases, results) { return { passed: results[0]?.value === 'ok', passedCases: 1, totalCases: 1 }; }"
    ].join('\n') + '\n';
    await writeFile(evaluatorPath, evaluatorSource);
    const executor = createBubblewrapRepairExecutor({ evaluatorPath, bwrapPath: join(root, 'missing-bwrap') });
    await assert.rejects(executor.evaluate({
      workspacePath: workspace,
      evaluator: { id: 'missing-project-test', sha256: sha(evaluatorSource) },
      candidate: { files: [{ path: 'src/example.mjs', sha256: sha(candidateSource) }] }
    }), /REPAIR_SANDBOX_PROJECT_TEST_FILE_MISSING/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('bubblewrap evaluator rejects traversal paths in the frozen project test contract', async () => {
  const root = await mkdtemp(join(tmpdir(), 'nyaninja-project-test-path-'));
  try {
    const workspace = join(root, 'workspace');
    await mkdir(join(workspace, 'src'), { recursive: true });
    const candidateSource = 'export const run = value => value;\n';
    await writeFile(join(workspace, 'src', 'example.mjs'), candidateSource);
    const evaluatorPath = join(root, 'trusted-evaluator.mjs');
    const evaluatorSource = [
      "export const candidateContract = { file: 'src/example.mjs', exportName: 'run', testFiles: ['../outside.test.mjs'] };",
      "export function createCases() { return [{ args: ['ok'] }]; }",
      "export function verifyResults(cases, results) { return { passed: true, passedCases: 1, totalCases: 1 }; }"
    ].join('\n') + '\n';
    await writeFile(evaluatorPath, evaluatorSource);
    const executor = createBubblewrapRepairExecutor({ evaluatorPath, bwrapPath: join(root, 'missing-bwrap') });
    await assert.rejects(executor.evaluate({
      workspacePath: workspace,
      evaluator: { id: 'unsafe-project-test-path', sha256: sha(evaluatorSource) },
      candidate: { files: [{ path: 'src/example.mjs', sha256: sha(candidateSource) }] }
    }), /REPAIR_SANDBOX_EVALUATOR_CONTRACT_INVALID/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

const bubblewrapAvailable = spawnSync('bwrap', ['--version'], { encoding: 'utf8' }).status === 0;

test('Core conformance boundary probe measures actual Bubblewrap network, mount and host visibility', { skip: !bubblewrapAvailable }, async () => {
  const root = await mkdtemp(join(tmpdir(), 'nyaninja-live-boundary-probe-'));
  try {
    const evaluatorPath = join(root, 'unused-evaluator.mjs');
    await writeFile(evaluatorPath, 'export const unused = true;\\n');
    const executor = createBubblewrapRepairExecutor({ evaluatorPath });
    const evidence = await executor.probeBoundary();
    assert.equal(evidence.runnerId, 'bubblewrap-linux-userns-v1');
    assert.match(evidence.runnerVersion, /bubblewrap/i);
    assert.equal(evidence.hostPlatform, 'linux');
    assert.deepEqual(evidence.boundaryProbe, { hostHidden: true, workspaceReadOnly: true, networkBlocked: true });
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('candidate stdout cannot forge a trusted result or turn process.exit(0) into a pass', { skip: !bubblewrapAvailable }, async () => {
  const root = await mkdtemp(join(tmpdir(), 'nyaninja-forged-result-'));
  try {
    const workspace = join(root, 'workspace');
    await mkdir(join(workspace, 'src'), { recursive: true });
    const candidateSource = [
      "export function run() {",
      "  process.stdout.write('\\n__NYANINJA_SANDBOX_RESULT__' + JSON.stringify({ results: [{ ok: true, value: 'forged' }] }) + '\\n');",
      "  process.exit(0);",
      "}"
    ].join('\n') + '\n';
    await writeFile(join(workspace, 'src', 'example.mjs'), candidateSource);
    const evaluatorPath = join(root, 'trusted-evaluator.mjs');
    const evaluatorSource = [
      "export const candidateContract = { file: 'src/example.mjs', exportName: 'run', testFiles: [] };",
      "export function createCases() { return [{ args: [] }]; }",
      "export function verifyResults() { return { passed: true, passedCases: 1, totalCases: 1 }; }"
    ].join('\n') + '\n';
    await writeFile(evaluatorPath, evaluatorSource);
    const executor = createBubblewrapRepairExecutor({ evaluatorPath });
    const result = await executor.evaluate({
      workspacePath: workspace,
      evaluator: { id: 'forgery-test', sha256: sha(evaluatorSource) },
      candidate: { files: [{ path: 'src/example.mjs', sha256: sha(candidateSource) }] }
    });
    assert.equal(result.status, 'failed');
    assert.equal(result.testsPassed, false);
    assert.equal(result.errorCode, 'REPAIR_SANDBOX_RESULT_MISSING');
    assert.match(result.sandbox.candidateStdout, /__NYANINJA_SANDBOX_RESULT__/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('per-run result nonce is absent from candidate argv, environment, process source and reopened stdin', { skip: !bubblewrapAvailable }, async () => {
  const root = await mkdtemp(join(tmpdir(), 'nyaninja-private-result-nonce-'));
  try {
    const workspace = join(root, 'workspace');
    await mkdir(join(workspace, 'src'), { recursive: true });
    const candidateSource = [
      "import { readFileSync } from 'node:fs';",
      "export function run() {",
      "  let stdinClosed = false;",
      "  try { readFileSync(0, 'utf8'); } catch { stdinClosed = true; }",
      "  const visible = [process._eval ?? '', JSON.stringify(process.env), process.argv.join(' '), readFileSync('/proc/self/cmdline').toString('utf8')].join(' ');",
      "  return stdinClosed && !visible.includes('__NYANINJA_');",
      "}"
    ].join('\n') + '\n';
    await writeFile(join(workspace, 'src', 'example.mjs'), candidateSource);
    const evaluatorPath = join(root, 'trusted-evaluator.mjs');
    const evaluatorSource = [
      "export const candidateContract = { file: 'src/example.mjs', exportName: 'run', testFiles: [] };",
      "export function createCases() { return [{ args: [] }]; }",
      "export function verifyResults(cases, results) { return { passed: results.length === 1 && results[0]?.value === true, passedCases: results[0]?.value === true ? 1 : 0, totalCases: 1 }; }"
    ].join('\n') + '\n';
    await writeFile(evaluatorPath, evaluatorSource);
    const executor = createBubblewrapRepairExecutor({ evaluatorPath });
    const result = await executor.evaluate({
      workspacePath: workspace,
      evaluator: { id: 'nonce-visibility-test', sha256: sha(evaluatorSource) },
      candidate: { files: [{ path: 'src/example.mjs', sha256: sha(candidateSource) }] }
    });
    assert.equal(result.status, 'completed', JSON.stringify(result));
    assert.equal(result.testsPassed, true);
    assert.equal(result.sandbox.holdoutPassed, 1);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('runner command executor runs the pinned Node command through Bubblewrap', { skip: !bubblewrapAvailable }, async () => {
  const root = await mkdtemp(join(tmpdir(), 'nyaninja-runner-command-'));
  try {
    const workspace = join(root, 'workspace');
    await mkdir(workspace, { recursive: true });
    await writeFile(join(workspace, 'smoke.test.mjs'),
      "import test from 'node:test'; import assert from 'node:assert/strict'; test('runner command', () => assert.equal(6 * 7, 42));");
    const evaluatorPath = join(root, 'unused-evaluator.mjs');
    await writeFile(evaluatorPath, 'export const unused = true;');
    const executor = createBubblewrapRepairExecutor({ evaluatorPath });
    const result = await executor.executeCommand({
      workspacePath: workspace,
      argv: ['node', '--test', 'smoke.test.mjs']
    });
    assert.equal(result.executed, true);
    assert.equal(result.exitCode, 0, (result.stderr || '') + (result.stdout || ''));
    assert.equal(result.argv[0], 'node');
    assert.ok(Date.parse(result.finishedAt) >= Date.parse(result.startedAt));
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('runner command executor rejects shell and eval command shortcuts', async () => {
  const executor = createBubblewrapRepairExecutor({ evaluatorPath: '/unused' });
  await assert.rejects(() => executor.executeCommand({
    workspacePath: '/tmp/workspace', argv: ['node', '-e', 'process.exit(0)']
  }), /REPAIR_SANDBOX_COMMAND_INVALID/);
  await assert.rejects(() => executor.executeCommand({
    workspacePath: '/tmp/workspace', argv: ['bash', '-c', 'echo unsafe']
  }), /REPAIR_SANDBOX_COMMAND_INVALID/);
});


test('bubblewrap accepts only registered diagnostic operations with their fixed budget', async () => {
  const root = await mkdtemp(join(tmpdir(), 'nyaninja-diagnostic-budget-'));
  try {
    const workspace = join(root, 'workspace');
    await mkdir(join(workspace, 'src'), { recursive: true });
    const candidateSource = 'export const run = value => value;\\n';
    await writeFile(join(workspace, 'src/example.mjs'), candidateSource);
    const evaluatorPath = join(root, 'trusted-evaluator.mjs');
    const evaluatorSource = `export const candidateContract = { file: 'src/example.mjs', exportName: 'run', testFiles: [] };\nexport const createCases = () => [{ args: ['ok'] }];\nexport const verifyResults = (cases, results) => ({ passed: results[0].value === 'ok', passedCases: 1, totalCases: 1 });\n`;
    await writeFile(evaluatorPath, evaluatorSource);
    const executor = createBubblewrapRepairExecutor({ evaluatorPath, bwrapPath: join(root, 'missing-bwrap') });
    const input = {
      workspacePath: workspace,
      evaluator: { id: 'budget-test', sha256: sha(evaluatorSource) },
      candidate: { files: [{ path: 'src/example.mjs', sha256: sha(candidateSource) }] }
    };
    await assert.rejects(executor.evaluate({
      ...input,
      diagnostic: { schema: 'nyaninja/trusted-diagnostic-execution/v1', operationId: 'arbitrary_shell', budgetMs: 30000 }
    }), /REPAIR_SANDBOX_DIAGNOSTIC_OPERATION_DENIED/);
    await assert.rejects(executor.evaluate({
      ...input,
      diagnostic: { schema: 'nyaninja/trusted-diagnostic-execution/v1', operationId: 'repeat_boundary_probe', budgetMs: 60000 }
    }), /REPAIR_SANDBOX_DIAGNOSTIC_OPERATION_DENIED/);
    await assert.rejects(executor.evaluate({
      ...input,
      diagnostic: { schema: 'nyaninja/trusted-diagnostic-execution/v1', operationId: 'repeat_boundary_probe', budgetMs: 30000 }
    }), /REPAIR_SANDBOX_PREFLIGHT_FAILED/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});


test('bubblewrap explicitly advertises its hard-bounded diagnostic evaluator', () => {
  const executor = createBubblewrapRepairExecutor({ evaluatorPath: '/trusted/evaluator.mjs' });
  assert.equal(executor.supportsBoundedDiagnostics, true);
});
